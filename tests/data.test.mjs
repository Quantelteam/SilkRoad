import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeListing, normalizeBotRow, normalizeCatalog, safeUsername, safePhotoUrl, telegramLink } from '../site/js/data.js';

const catalog = normalizeCatalog({
  brands: ['goBILDA'],
  categories: [{ id: 'motors', name: 'Motors' }],
  parts: [{ id: 'gb-motor', brand: 'goBILDA', name: 'Yellow Jacket 312 RPM', sku: '5203-2402-0019', category: 'motors', aliases: ['yj'] }],
});
const SUPA = 'https://abcd.supabase.co';
const ctx = { partsById: catalog.partsById, supabaseUrl: SUPA };

const row = (over = {}) => ({
  id: 'l1', type: 'sell', have_part_id: 'gb-motor', want_price_kzt: 15000, condition: 'used',
  city: 'Almaty', team_number: 12345, team_name: 'Steppe Bots', tg_username: 'steppe_bots',
  photos: [], created_at: '2026-11-20T10:00:00Z', ...over,
});

test('normalizes a valid row and links the catalog part', () => {
  const l = normalizeListing(row(), ctx);
  assert.equal(l.have.part.sku, '5203-2402-0019');
  assert.equal(l.want.priceKzt, 15000);
  assert.equal(l.category, 'motors');
  assert.equal(l.username, 'steppe_bots');
});

test('drops rows missing required fields or with unknown enums', () => {
  assert.equal(normalizeListing(row({ type: 'auction' }), ctx), null);
  assert.equal(normalizeListing(row({ city: '' }), ctx), null);
  assert.equal(normalizeListing(row({ created_at: 'yesterday' }), ctx), null);
  assert.equal(normalizeListing(row({ have_part_id: null, want_price_kzt: null }), ctx), null);
  assert.equal(normalizeListing(null, ctx), null);
});

test('ignores bad condition, price and team number instead of trusting them', () => {
  const l = normalizeListing(row({ condition: 'mint', want_price_kzt: -5, team_number: 'abc' }), ctx);
  assert.equal(l.condition, null);
  assert.equal(l.want, null);
  assert.equal(l.team.number, null);
});

test('unknown part ids fall back to free text', () => {
  const l = normalizeListing(row({ have_part_id: 'nope', have_text: 'Grey bracket' }), ctx);
  assert.equal(l.have.part, null);
  assert.equal(l.have.text, 'Grey bracket');
});

test('strips control characters and caps text length', () => {
  const l = normalizeListing(row({ have_part_id: null, have_text: `a\u0000b\n${'x'.repeat(500)}` }), ctx);
  assert.ok(!l.have.text.includes('\u0000'));
  assert.ok(l.have.text.length <= 200);
});

test('usernames must match Telegram rules', () => {
  assert.equal(safeUsername('@team_123'), 'team_123');
  assert.equal(safeUsername('abc'), null);
  assert.equal(safeUsername('1team'), null);
  assert.equal(safeUsername('evil/../x'), null);
  assert.equal(safeUsername('javascript:alert(1)'), null);
  assert.equal(telegramLink('team_123'), 'https://t.me/team_123');
  assert.equal(telegramLink('bad name'), null);
});

test('photos only from this project’s public storage path', () => {
  const ok = `${SUPA}/storage/v1/object/public/listing-photos/a.jpg`;
  assert.equal(safePhotoUrl(ok, SUPA), ok);
  assert.equal(safePhotoUrl('https://evil.example/storage/v1/object/public/a.jpg', SUPA), null);
  assert.equal(safePhotoUrl(`http://abcd.supabase.co/storage/v1/object/public/a.jpg`, SUPA), null);
  assert.equal(safePhotoUrl(`${SUPA}/rest/v1/listings`, SUPA), null);
  assert.equal(safePhotoUrl('javascript:alert(1)', SUPA), null);
  assert.equal(safePhotoUrl(ok, undefined), null);
  const l = normalizeListing(row({ photos: [ok, 'https://evil.example/x.jpg'] }), ctx);
  assert.deepEqual(l.photos, [ok]);
});

test('catalog photos only from allowed vendor hosts, exact host match', () => {
  const c = normalizeCatalog({ parts: [
    { id: 'a', name: 'A', brand: 'goBILDA', image: 'https://cdn11.bigcommerce.com/s-x/images/a.jpg' },
    { id: 'b', name: 'B', brand: 'goBILDA', image: 'https://cdn11.bigcommerce.com.evil.example/a.jpg' },
    { id: 'c', name: 'C', brand: 'goBILDA', image: 'http://andymark.com/cdn/shop/a.jpg' },
    { id: 'd', name: 'D', brand: 'goBILDA', image: 'javascript:alert(1)', url: 'javascript:alert(1)' },
  ] });
  assert.deepEqual(c.parts.map((p) => p.image), ['https://cdn11.bigcommerce.com/s-x/images/a.jpg', null, null, null]);
  assert.equal(c.parts[3].url, null);
});

test('bot rows from listings_public translate to site listings', () => {
  const botRow = (over = {}) => ({
    id: 17, type: 'give', status: 'active', condition: 'broken', price_kzt: null, note: 'Pick up after school',
    photos: [`${SUPA}/storage/v1/object/public/listings/a.jpg`, 'https://evil.example/x.jpg'], created_at: '2026-11-24T08:00:00Z',
    have: 'Core Hex Motor', have_brand: 'REV Robotics', have_category: 'Motors', want: null, want_brand: null, want_category: null,
    team_program: 'FTC', team_number: 24567, team_name: 'Nomads', city: 'Astana', username: 'nomads_bot_team', ...over,
  });
  const g = normalizeBotRow(botRow(), { supabaseUrl: SUPA });
  assert.equal(g.id, '17');
  assert.equal(g.type, 'giveaway');
  assert.equal(g.condition, 'for_parts');
  assert.equal(g.category, 'motors');
  assert.deepEqual([g.have.part.brand, g.have.part.name, g.have.part.id], ['REV Robotics', 'Core Hex Motor', null]);
  assert.equal(g.want, null);
  assert.equal(g.photos.length, 1);
  assert.equal(g.team.program, 'FTC');
  assert.equal(g.team.verified, false);
  assert.equal(normalizeBotRow(botRow({ team_verified: true }), {}).team.verified, true);
  assert.equal(normalizeBotRow(botRow({ team_verified: 'yes' }), {}).team.verified, false);

  const sell = normalizeBotRow(botRow({ type: 'sell', price_kzt: 25000 }), { supabaseUrl: SUPA });
  assert.equal(sell.want.priceKzt, 25000);
  // No price, no want: the page words these ("Price negotiable", "Open to offers"), so no text is stored.
  assert.deepEqual(normalizeBotRow(botRow({ type: 'sell' }), {}).want, { part: null, text: null, priceKzt: null });
  assert.equal(normalizeBotRow(botRow({ type: 'trade' }), {}).want, null);

  const wanted = normalizeBotRow(botRow({ type: 'wanted', have: null, have_brand: null, want: 'Expansion Hub', want_brand: 'REV Robotics', want_category: 'Control & Electronics' }), {});
  assert.equal(wanted.have, null);
  assert.equal(wanted.want.part.name, 'Expansion Hub');
  assert.equal(wanted.category, 'control');

  const free = normalizeBotRow(botRow({ have: 'Grey bracket', have_brand: null, have_category: null }), {});
  assert.equal(free.have.text, 'Grey bracket');

  assert.equal(normalizeBotRow(botRow({ status: 'closed' }), {}), null);
  assert.equal(normalizeBotRow(botRow({ type: 'auction' }), {}), null);
  assert.equal(normalizeBotRow(botRow({ username: 'x y' }), {}).username, null);
});

test('a vendor photo from the bot\'s catalog-photo button becomes a labelled catalog image', () => {
  const row = (photos) => ({
    id: 21, type: 'sell', status: 'active', price_kzt: 9000, created_at: '2026-11-25T08:00:00Z', photos,
    have: 'Control Hub', have_brand: 'REV Robotics', have_category: 'Control & Electronics',
    team_program: 'FTC', team_number: 1, team_name: 'Quattuor', city: 'Almaty', username: null,
  });
  const vendor = 'https://www.revrobotics.com/x.jpg';
  const cdn = 'https://cdn11.bigcommerce.com/s-x/images/hub.jpg';
  const only = normalizeBotRow(row([cdn]), { supabaseUrl: SUPA });
  assert.deepEqual(only.photos, []);
  assert.equal(only.catalogImage, cdn);
  // unknown hosts are dropped, and a team photo always wins over the catalog one
  assert.equal(normalizeBotRow(row([vendor]), { supabaseUrl: SUPA }).catalogImage, null);
  const mixed = normalizeBotRow(row([`${SUPA}/storage/v1/object/public/listings/a.jpg`, cdn]), { supabaseUrl: SUPA });
  assert.equal(mixed.photos.length, 1);
  assert.equal(mixed.catalogImage, null);
});

test('catalog parts carry a program; bot parts matching a catalog name get its photo', () => {
  const c = normalizeCatalog({ parts: [
    { id: 'lego-45601', name: 'SPIKE Prime Large Hub', brand: 'LEGO Education', sku: '45601', category: 'control', program: 'FLL' },
    { id: 'gb-1', name: 'Grid plate', brand: 'goBILDA', category: 'structure' },
  ] });
  assert.deepEqual(c.parts.map((p) => p.program), ['FLL', 'FTC']);
  const row = {
    id: 9, type: 'sell', status: 'active', price_kzt: 40000, created_at: '2026-11-24T08:00:00Z',
    have: 'SPIKE Prime  Large Hub', have_brand: 'LEGO Education', have_category: 'Hubs',
    team_program: 'FLL', team_number: 310169, team_name: 'Spikers', city: 'Астана', username: 'spikers_team',
  };
  const l = normalizeBotRow(row, { partsByKey: c.partsByKey });
  assert.equal(l.have.part.id, 'lego-45601');
  assert.equal(l.have.part.sku, '45601');
  assert.equal(l.team.program, 'FLL');
  const unknown = normalizeBotRow({ ...row, have: 'Some other hub' }, { partsByKey: c.partsByKey });
  assert.equal(unknown.have.part.id, null);
  assert.equal(unknown.category, 'control');
});

test('catalog loader skips malformed parts', () => {
  const c = normalizeCatalog({ brands: ['A', 3], categories: [{ id: 'x' }], parts: [{ id: 'p' }, { id: 'q', name: 'Q', brand: 'A' }] });
  assert.deepEqual(c.brands, ['A']);
  assert.equal(c.categories.length, 0);
  assert.equal(c.parts.length, 1);
  assert.equal(c.parts[0].category, 'other');
});

test('normalizeBotRow keeps a solo seller listing, with no team and no check', () => {
  const row = {
    id: 31, type: 'sell', status: 'active', created_at: '2026-11-26T10:00:00Z', city: 'Almaty',
    have: 'Core Hex Motor', price_kzt: 15000, photos: [], username: 'solo_seller',
    team_id: null, team_name: null, team_number: null, team_program: null, team_verified: false,
  };
  const listing = normalizeBotRow(row, {});
  assert.ok(listing, 'a listing without a team is kept');
  assert.equal(listing.team.private, true);
  assert.equal(listing.team.verified, false);
  assert.equal(listing.username, 'solo_seller');
});
