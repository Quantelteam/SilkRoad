// Loading and validating listings and the parts catalog.
// Every row from the database is treated as untrusted: it is checked against the
// expected shape here, and anything that fails is dropped, never rendered.

import { country, hasShop } from './country.js';

export const LISTING_TYPES = ['trade', 'sell', 'wanted', 'giveaway'];
export const CONDITIONS = ['new', 'like_new', 'used', 'for_parts'];

const USERNAME_RE = /^[A-Za-z][A-Za-z0-9_]{4,31}$/;
const MAX_TEXT = 200;
const MAX_PRICE_KZT = 10_000_000;
const MAX_PHOTOS = 6;
// One request loads every active listing; see docs/adr-001 for when to paginate instead.
const MAX_LISTINGS = 2000;

/** @param {unknown} value */
function cleanText(value, max = MAX_TEXT) {
  if (typeof value !== 'string') return null;
  const text = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, max) : null;
}

/** Telegram usernames: 5–32 chars, letters, digits, underscore, starting with a letter. */
export function safeUsername(value) {
  if (typeof value !== 'string') return null;
  const name = value.trim().replace(/^@/, '');
  return USERNAME_RE.test(name) ? name : null;
}

// Hosts allowed to serve official catalog photos (the vendors' own image CDNs).
// Keep in sync with img-src in the Content-Security-Policy (HTML meta and vercel.json).
export const PART_IMAGE_HOSTS = [
  'cdn11.bigcommerce.com', // goBILDA and REV Robotics stores
  'andymark.com',
  'www.pitsco.com', // TETRIX
  'limelightvision.io',
  'resource.logitech.com',
  'resource.logitechg.com',
  'gmedia.playstation.com',
  'assets.education.lego.com', // LEGO Education (SPIKE)
];

// Self-hosted copies live in site/photos/. Use them only for makers who gave written
// permission (see reports/ for why hotlinking is the default).
const LOCAL_PHOTO_RE = /^photos\/[a-z0-9-]+\.(?:jpg|png|webp)$/;

/** A catalog photo URL: https from an allowed vendor host, or a file in photos/. */
export function safePartImage(value) {
  if (typeof value !== 'string') return null;
  if (LOCAL_PHOTO_RE.test(value)) return value;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && PART_IMAGE_HOSTS.includes(url.hostname) ? url.href : null;
  } catch {
    return null;
  }
}

/** Any https URL (vendor product pages), or null. */
/**
 * The vendor's own smaller copy of a catalog photo, for thumbnails: their CDNs
 * resize on request (BigCommerce by path, Shopify by ?width=). Other hosts keep
 * the photo as it is.
 * @param {string} url @param {number} width
 */
export function sizedImage(url, width) {
  try {
    const u = new URL(url);
    if (u.hostname === 'cdn11.bigcommerce.com') {
      u.pathname = u.pathname.replace(/\/stencil\/\d+w\//, `/stencil/${width}w/`);
    } else if (u.hostname === 'andymark.com' && u.searchParams.has('width')) {
      u.searchParams.set('width', String(width));
    }
    return u.href;
  } catch {
    return url;
  }
}

export function safeHttpsUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

/** A link that opens the bot with /start <payload>: "c12" (contact for listing 12), "p5203-2402-0001" (alert for a part number). */
export function botStartLink(botUsername, payload) {
  const base = telegramLink(botUsername);
  return base && /^(c\d{1,12}|p[A-Za-z0-9_-]{1,60})$/.test(String(payload)) ? `${base}?start=${payload}` : null;
}

/** Contact link for a validated username, or null. */
export function telegramLink(username) {
  const name = safeUsername(username);
  return name ? `https://t.me/${encodeURIComponent(name)}` : null;
}

/**
 * Photos are only shown when they come from this project's own Supabase storage
 * bucket, so a listing can't point the page at an arbitrary host.
 */
export function safePhotoUrl(value, supabaseUrl) {
  if (typeof value !== 'string' || !supabaseUrl) return null;
  try {
    const url = new URL(value);
    const base = new URL(supabaseUrl);
    if (url.protocol !== 'https:' || url.origin !== base.origin) return null;
    if (!url.pathname.startsWith('/storage/v1/object/public/')) return null;
    return url.href;
  } catch {
    // Not a parseable URL: treat it like any other disallowed photo.
    return null;
  }
}

function cleanPrice(value) {
  const price = typeof value === 'string' ? Number(value) : value;
  if (typeof price !== 'number' || !Number.isFinite(price) || price < 0 || price > MAX_PRICE_KZT) return null;
  return Math.round(price);
}

function cleanDate(value) {
  if (typeof value !== 'string') return null;
  const t = Date.parse(value);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

/**
 * Turns one row of the public_listings view (or a demo listing, same shape) into the
 * listing object the page uses. Returns null for rows that fail validation.
 *
 * @param {Record<string, unknown>} row
 * @param {{ partsById: Map<string, Part>, supabaseUrl?: string }} ctx
 * @returns {Listing | null}
 */
export function normalizeListing(row, ctx) {
  if (!row || typeof row !== 'object') return null;
  const id = typeof row.id === 'string' || typeof row.id === 'number' ? String(row.id) : null;
  const type = LISTING_TYPES.includes(/** @type {string} */ (row.type)) ? /** @type {ListingType} */ (row.type) : null;
  const createdAt = cleanDate(row.created_at);
  const teamName = cleanText(row.team_name, 60);
  const city = cleanText(row.city, 40);
  if (!id || !type || !createdAt || !teamName || !city) return null;

  const havePart = ctx.partsById.get(/** @type {string} */ (row.have_part_id)) ?? null;
  const wantPart = ctx.partsById.get(/** @type {string} */ (row.want_part_id)) ?? null;
  const haveText = cleanText(row.have_text);
  const wantText = cleanText(row.want_text);
  const wantPrice = cleanPrice(row.want_price_kzt);

  const have = havePart || haveText ? { part: havePart, text: haveText } : null;
  const want = wantPart || wantText || wantPrice !== null ? { part: wantPart, text: wantText, priceKzt: wantPrice } : null;
  // A listing has to offer or ask for something to be worth showing.
  if (!have && !want) return null;

  const teamNumber = Number.isInteger(row.team_number) && /** @type {number} */ (row.team_number) > 0 ? /** @type {number} */ (row.team_number) : null;
  const category = havePart?.category ?? wantPart?.category ?? cleanText(row.category, 30);
  const condition = CONDITIONS.includes(/** @type {string} */ (row.condition)) ? /** @type {Condition} */ (row.condition) : null;
  const photos = Array.isArray(row.photos)
    ? row.photos.map((p) => safePhotoUrl(p, ctx.supabaseUrl)).filter(Boolean).slice(0, MAX_PHOTOS)
    : [];

  return {
    id,
    type,
    have,
    want,
    condition,
    category,
    notes: cleanText(row.notes, 500),
    city,
    team: { number: teamNumber, name: teamName, program: row.team_program === 'FLL' ? 'FLL' : 'FTC' },
    username: safeUsername(row.tg_username),
    photos: /** @type {string[]} */ (photos),
    createdAt,
  };
}

// The Telegram bot (github.com/Quantelteam/SilkRoad) owns the database. Its public view,
// listings_public, names things its own way; these tables translate them.
const BOT_TYPES = { trade: 'trade', sell: 'sell', wanted: 'wanted', give: 'giveaway' };
const BOT_CONDITIONS = { new: 'new', used: 'used', broken: 'for_parts' };
const BOT_CATEGORIES = {
  Motors: 'motors', Servos: 'servos', 'Control & Electronics': 'control', Sensors: 'sensors',
  Power: 'batteries', Structure: 'structure', Motion: 'motion', Wheels: 'wheels', Hardware: 'hardware',
  'Game & Field': 'other', 'Linear Motion': 'linear',
  // FLL (LEGO) categories from seed_parts_fll.sql
  Hubs: 'control', Sets: 'sets', Cables: 'cables', Other: 'other',
  'Field & Missions': 'field', 'Beams & Frames': 'structure', 'Axles & Gears': 'motion',
  'Pins & Connectors': 'hardware',
};

export const PROGRAMS = ['FTC', 'FLL'];

/** Key for matching a bot part to the site catalog by brand and name. */
export function partKey(brand, name) {
  return `${brand ?? ''}|${name ?? ''}`.toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * One side of a bot listing. A part whose brand and name match the site catalog
 * becomes that catalog part (photo, part number). Any other catalog part from the
 * bot becomes a part with no id; free text stays text.
 */
function botSide(name, brand, category, partsByKey) {
  const text = cleanText(name);
  if (!text) return null;
  const b = cleanText(brand, 40);
  if (!b) return { part: null, text };
  const known = partsByKey?.get(partKey(b, text));
  if (known) return { part: known, text: null };
  return { part: { id: null, name: text, brand: b, sku: null, category: BOT_CATEGORIES[category] ?? 'other', aliases: [], image: null, url: null, program: null }, text: null };
}

/**
 * Turns one row of the bot's listings_public view into a listing, or null if it fails
 * validation or isn't active.
 * @param {Record<string, unknown>} row
 * @param {{ supabaseUrl?: string, partsByKey?: Map<string, Part> }} ctx
 * @returns {Listing | null}
 */
const CONTACT_RE = {
  line: /^[A-Za-z0-9._-]{2,40}$/,
  instagram: /^[A-Za-z0-9._]{1,30}$/,
  telegram: /^[A-Za-z][A-Za-z0-9_]{4,31}$/,
  phone: /^\+?[0-9][0-9 -]{6,18}$/,
};
export const CONTACT_KINDS = Object.keys(CONTACT_RE);

/** A website seller's contact, if it has the shape the API allows; else null. */
export function cleanContact(kind, value, name) {
  if (typeof kind !== 'string' || !(kind in CONTACT_RE) || typeof value !== 'string' || !CONTACT_RE[kind].test(value)) return null;
  return { kind, value, name: cleanText(name, 60) ?? '' };
}

/** Where a contact opens: LINE, Instagram, Telegram, or the phone app. */
export function contactUrl({ kind, value }) {
  switch (kind) {
    case 'line': return `https://line.me/ti/p/~${encodeURIComponent(value)}`;
    case 'instagram': return `https://instagram.com/${encodeURIComponent(value)}`;
    case 'telegram': return `https://t.me/${encodeURIComponent(value)}`;
    case 'phone': return `tel:${value.replace(/[^+0-9]/g, '')}`;
    default: return null;
  }
}

function cleanCount(value) {
  return Number.isInteger(value) && value > 0 ? value : 0;
}

export function normalizeBotRow(row, ctx) {
  if (!row || typeof row !== 'object' || row.status !== 'active') return null;
  const id = typeof row.id === 'number' || typeof row.id === 'string' ? String(row.id) : null;
  const type = BOT_TYPES[/** @type {string} */ (row.type)] ?? null;
  const createdAt = cleanDate(row.created_at);
  const teamName = cleanText(row.team_name, 60);
  const city = cleanText(row.city, 40);
  if (!id || !type || !createdAt || !city) return null;

  const have = type === 'wanted' ? null : botSide(row.have, row.have_brand, row.have_category, ctx.partsByKey);
  let want = botSide(row.want, row.want_brand, row.want_category, ctx.partsByKey);
  const price = cleanPrice(row.price_kzt);
  // A sale without a price is "price negotiable" and a trade without a want is "open
  // to offers": the page says so in its own language, so no text is stored here.
  if (type === 'sell') want = { part: null, text: null, priceKzt: price };
  else if (want) want = { ...want, priceKzt: null };
  if (!have && !want) return null;

  const teamNumber = Number.isInteger(row.team_number) && /** @type {number} */ (row.team_number) > 0 ? /** @type {number} */ (row.team_number) : null;
  const category = (type === 'wanted' ? want?.part?.category : have?.part?.category) ?? BOT_CATEGORIES[/** @type {string} */ (row.have_category ?? row.want_category)] ?? null;
  const photos = Array.isArray(row.photos)
    ? row.photos.map((p) => safePhotoUrl(p, ctx.supabaseUrl)).filter(Boolean).slice(0, MAX_PHOTOS)
    : [];
  // The bot's "Use the catalog photo" button stores the vendor's photo URL. It is kept
  // apart from team photos so the page can label it as the maker's picture.
  const catalogImage = !photos.length && Array.isArray(row.photos)
    ? row.photos.map(safePartImage).find(Boolean) ?? null
    : null;

  return {
    id,
    type,
    have,
    want,
    catalogImage,
    condition: BOT_CONDITIONS[/** @type {string} */ (row.condition)] ?? null,
    category,
    notes: cleanText(row.note, 500),
    city,
    // A seller on their own has no team (and so no ✓): the page calls them a private seller.
    team: teamName
      ? { number: teamNumber, name: teamName, program: row.team_program === 'FLL' ? 'FLL' : 'FTC', verified: row.team_verified === true }
      : { number: null, name: '', program: null, verified: false, private: true },
    username: safeUsername(row.username),
    // Posted on the website: the seller's own contact instead of a Telegram account.
    webContact: cleanContact(row.contact_kind, row.contact, row.seller_name),
    rating: { up: cleanCount(row.seller_up), down: cleanCount(row.seller_down) },
    photos: /** @type {string[]} */ (photos),
    createdAt,
  };
}

/** @returns {Promise<Catalog>} */
export async function loadCatalog() {
  const res = await fetch('data/parts-catalog.json');
  if (!res.ok) throw new Error(`Parts catalog: HTTP ${res.status}`);
  const raw = await res.json();
  return normalizeCatalog(raw);
}

/** @returns {Catalog} */
export function normalizeCatalog(raw) {
  const categories = Array.isArray(raw?.categories)
    ? raw.categories.filter((c) => typeof c?.id === 'string' && typeof c?.name === 'string')
    : [];
  const brands = Array.isArray(raw?.brands) ? raw.brands.filter((b) => typeof b === 'string') : [];
  const parts = Array.isArray(raw?.parts)
    ? raw.parts
        .filter((p) => typeof p?.id === 'string' && typeof p?.name === 'string' && typeof p?.brand === 'string')
        .map((p) => ({
          id: p.id,
          name: p.name,
          brand: p.brand,
          sku: typeof p.sku === 'string' ? p.sku : null,
          category: typeof p.category === 'string' ? p.category : 'other',
          aliases: Array.isArray(p.aliases) ? p.aliases.filter((a) => typeof a === 'string') : [],
          image: safePartImage(p.image),
          url: safeHttpsUrl(p.url),
          program: p.program === 'FLL' ? 'FLL' : 'FTC',
        }))
    : [];
  return {
    brands, categories, parts,
    partsById: new Map(parts.map((p) => [p.id, p])),
    partsByKey: new Map(parts.map((p) => [partKey(p.brand, p.name), p])),
  };
}

/**
 * Loads active listings from Supabase, or the bundled examples when the site has
 * no database configured yet.
 *
 * @param {Catalog} catalog
 * @param {{ supabaseUrl: string, supabaseAnonKey: string }} config
 * @returns {Promise<{ listings: Listing[], demo: boolean }>}
 */
export async function loadListings(catalog, config) {
  const live = Boolean(config.supabaseUrl && config.supabaseAnonKey);
  let rows;
  if (live) {
    const get = (filter) => {
      const url = new URL('/rest/v1/listings_public', config.supabaseUrl);
      url.search = new URLSearchParams({ select: '*', status: 'eq.active', order: 'created_at.desc', limit: String(MAX_LISTINGS), ...filter }).toString();
      return fetch(url, { headers: { apikey: config.supabaseAnonKey, Authorization: `Bearer ${config.supabaseAnonKey}` } });
    };
    let res = await get({ country: `eq.${country}` });
    // Before supabase/countries.sql the view has no country column: every listing is Kazakh.
    if (res.status === 400) res = country === 'KZ' ? await get({}) : null;
    if (res && !res.ok) throw new Error(`Listings: HTTP ${res.status}`);
    rows = res ? await res.json() : [];
  } else {
    const res = await fetch('data/demo-listings.json');
    if (!res.ok) throw new Error(`Example listings: HTTP ${res.status}`);
    rows = await res.json();
  }
  if (!Array.isArray(rows)) throw new Error('Listings: expected an array');
  const ctx = { partsById: catalog.partsById, partsByKey: catalog.partsByKey, supabaseUrl: live ? config.supabaseUrl : undefined };
  // Live rows come from the bot's view; the bundled examples use the site's own shape.
  const listings = rows.map((row) => (live ? normalizeBotRow(row, ctx) : normalizeListing(row, ctx))).filter(Boolean);
  return { listings: /** @type {Listing[]} */ (listings), demo: !live };
}

/**
 * @typedef {'trade'|'sell'|'wanted'|'giveaway'} ListingType
 * @typedef {'new'|'like_new'|'used'|'for_parts'} Condition
 * @typedef {{ id: string, name: string, brand: string, sku: string|null, category: string, aliases: string[], image: string|null, url: string|null, program: 'FTC'|'FLL'|null }} Part
 * @typedef {{ brands: string[], categories: {id: string, name: string}[], parts: Part[], partsById: Map<string, Part>, partsByKey: Map<string, Part> }} Catalog
 * @typedef {{
 *   id: string, type: ListingType,
 *   have: { part: Part|null, text: string|null } | null,
 *   want: { part: Part|null, text: string|null, priceKzt: number|null } | null,
 *   condition: Condition|null, category: string|null, notes: string|null, city: string,
 *   team: { number: number|null, name: string, program?: 'FTC'|'FLL', verified?: boolean }, username: string|null,
 *   photos: string[], catalogImage?: string | null, createdAt: string
 * }} Listing
 */

// ---- STEMShop stock ---------------------------------------------------------

/** Part numbers compared loosely: "REV-41-1300" and "rev411300" are the same part. */
export function skuKey(sku) {
  return String(sku ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * STEMShop's free stock as a Map of skuKey → quantity. A partner bonus: when it can't
 * be loaded the map is empty and the pages simply show no stock line.
 */
export async function loadShopStock(cfg) {
  if (!cfg?.shopStockUrl || !hasShop) return new Map();
  try {
    let res = await fetch(cfg.shopStockUrl).catch(() => null);
    // The CRM is slow and now and then misses the server's time limit; a second try usually gets through.
    if (!res?.ok) res = await fetch(cfg.shopStockUrl).catch(() => null);
    // Still nothing: today's copy, saved every morning by .github/workflows/stemshop-prices.yml.
    if (!res?.ok) res = await fetch('data/stemshop-stock.json');
    if (!res.ok) throw new Error(`Shop stock: HTTP ${res.status}`);
    const data = await res.json();
    const stock = new Map();
    for (const item of Array.isArray(data?.items) ? data.items : []) {
      const key = skuKey(item?.sku);
      if (key && Number.isInteger(item?.qty) && item.qty > 0 && item.qty < 100000) stock.set(key, item.qty);
    }
    return stock;
  } catch (err) {
    console.warn(err);
    return new Map();
  }
}

/** The shop's search page for a part number. */
export function shopUrl(sku, cfg) {
  return `${cfg.shopSearchUrl}${encodeURIComponent(sku)}`;
}

// ---- STEMShop's own products (data/stemshop.json, from scripts/stemshop_catalog.py) ----

const SHOP_IMAGE_BASE = 'https://cdn.insales-shop.ru/images/products/';
const SHOP_IMAGE_PATH = /^[A-Za-z0-9_./-]+\.(?:jpe?g|png|webp)$/i;
const SHOP_PERMALINK = /^[A-Za-z0-9_.-]{1,120}$/;

/**
 * STEMShop's public product list, checked like any other outside data. Empty
 * outside Kazakhstan or when the file can't be read: the catalog works without it.
 * @returns {Promise<{ fetched: string|null, items: { name: string, brand: string, sku: string|null, program: 'FTC'|'FLL'|null, price: number|null, url: string, image: string|null }[] }>}
 */
export async function loadShopCatalog() {
  if (!hasShop) return { fetched: null, items: [] };
  try {
    const res = await fetch('data/stemshop.json');
    if (!res.ok) throw new Error(`STEMShop catalog: HTTP ${res.status}`);
    return normalizeShopCatalog(await res.json());
  } catch (err) {
    console.warn(err);
    return { fetched: null, items: [] };
  }
}

export function normalizeShopCatalog(raw) {
  const items = [];
  for (const i of Array.isArray(raw?.items) ? raw.items : []) {
    const name = cleanText(i?.t, 160);
    const brand = cleanText(i?.b, 40) ?? 'Other';
    if (!name || typeof i?.u !== 'string' || !SHOP_PERMALINK.test(i.u)) continue;
    items.push({
      name,
      brand,
      sku: cleanText(i.s, 60),
      program: i.p === 'FTC' || i.p === 'FLL' ? i.p : null,
      price: Number.isInteger(i.r) && i.r > 0 && i.r < 100_000_000 ? i.r : null,
      url: `https://www.stemshop.kz/product/${encodeURIComponent(i.u)}`,
      image: typeof i.i === 'string' && SHOP_IMAGE_PATH.test(i.i) && !i.i.includes('..') ? SHOP_IMAGE_BASE + i.i : null,
    });
  }
  const fetched = typeof raw?.fetched === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.fetched) ? raw.fetched : null;
  return { fetched, items };
}
