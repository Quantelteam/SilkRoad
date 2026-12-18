import { config } from './config.js';
import { loadCatalog, loadListings, loadShopStock, loadShopCatalog, skuKey, shopUrl, botStartLink, sizedImage } from './data.js';
import { h, svg, byId as $, debounce, showError, drawIconPlaceholders, imageOrFallback, replaceUrl, SEARCH_DEBOUNCE_MS } from './dom.js';
import { iconForCategory, UI_ICONS } from './icons.js';
import { fold, listingCountsByPart, CATEGORY_KEYWORDS } from './filter.js';
import { categoryLabel, brandLabel, formatPrice } from './format.js';
import { t, applyStatic, bindLangSwitch } from './i18n.js';
import { mountCountry } from './country-ui.js';
import { hasShop } from './country.js';

applyStatic();
bindLangSwitch();
mountCountry();
drawIconPlaceholders(UI_ICONS);
for (const el of document.querySelectorAll('.shop-only')) /** @type {HTMLElement} */ (el).hidden = !hasShop;
init();

const PAGE = 48;
const SORTS = ['', 'price-asc', 'price-desc', 'name'];

/**
 * One card: a part from Almasu's catalog (with listings and alerts), a STEMShop
 * product, or both when the part numbers match.
 * @typedef {{ key: string, name: string, brand: string, sku: string|null, program: 'FTC'|'FLL'|null,
 *   category: string|null, image: string|null, part: any|null, shop: any|null, text: string, rank: number }} Item
 */

async function init() {
  let catalog;
  try {
    catalog = await loadCatalog();
  } catch (err) {
    console.error(err);
    $('catalog-count').removeAttribute('data-loading');
    $('catalog-count').textContent = '';
    showError('catalog-error', t('error.catalog'));
    return;
  }
  const [counts, shopCatalog] = await Promise.all([loadListingCounts(catalog), loadShopCatalog()]);
  const items = buildItems(catalog, shopCatalog.items);
  if (shopCatalog.fetched) $('shop-note').textContent = t('footer.shopPrices', { date: shopCatalog.fetched });
  let stock = new Map();

  const params = new URLSearchParams(location.search);
  const upper = (params.get('program') ?? '').toUpperCase();
  const state = {
    program: upper === 'FTC' || upper === 'FLL' ? upper : '',
    brand: params.get('brand') ?? '',
    inStock: hasShop && params.get('stock') === '1',
    withListings: params.get('listings') === '1',
    sort: SORTS.includes(params.get('sort') ?? '') ? params.get('sort') ?? '' : '',
    limit: PAGE,
  };
  const input = /** @type {HTMLInputElement} */ ($('cq'));
  const stockBox = /** @type {HTMLInputElement} */ ($('f-stock'));
  const listingsBox = /** @type {HTMLInputElement} */ ($('f-listings'));
  const sortSelect = /** @type {HTMLSelectElement} */ ($('f-sort'));
  input.value = params.get('q') ?? '';
  stockBox.checked = state.inStock;
  listingsBox.checked = state.withListings;
  sortSelect.value = state.sort;

  const syncUrl = () => {
    const next = new URLSearchParams();
    if (input.value.trim()) next.set('q', input.value.trim());
    if (state.program) next.set('program', state.program);
    if (state.brand) next.set('brand', state.brand);
    if (state.inStock) next.set('stock', '1');
    if (state.withListings) next.set('listings', '1');
    if (state.sort) next.set('sort', state.sort);
    replaceUrl(next);
  };

  const render = () => {
    const inProgram = items.filter((i) => !state.program || i.program === state.program);
    const brands = brandOrder(catalog.brands, inProgram);
    if (state.brand && !brands.includes(state.brand)) state.brand = '';
    renderBrands(brands, state.brand);
    for (const btn of document.querySelectorAll('.program-btn')) {
      btn.setAttribute('aria-pressed', String(/** @type {HTMLElement} */ (btn).dataset.program === state.program));
    }
    const tokens = fold(input.value.trim()).split(/\s+/).filter(Boolean);
    const qty = (/** @type {Item} */ i) => (i.sku ? stock.get(skuKey(i.sku)) ?? 0 : 0);
    const shown = inProgram.filter((i) =>
      (!state.brand || i.brand === state.brand)
      && (!state.inStock || qty(i) > 0)
      && (!state.withListings || (i.part && counts.get(i.part.id)))
      && tokens.every((tok) => i.text.includes(tok)));
    sortItems(shown, state.sort, counts, qty);

    $('catalog-count').removeAttribute('data-loading');

    $('catalog-count').textContent = shown.length === items.length
      ? t('count.parts', { n: items.length })
      : t('catalog.someOf', { shown: shown.length, n: items.length });
    $('products').replaceChildren(...shown.slice(0, state.limit).map((i) => card(i, counts, qty(i))));
    const rest = shown.length - state.limit;
    const more = $('catalog-more');
    more.hidden = rest <= 0;
    more.textContent = t('catalog.more', { n: Math.min(rest, PAGE) });
    $('catalog-empty').hidden = shown.length > 0;
  };
  const update = () => { state.limit = PAGE; syncUrl(); render(); };

  input.addEventListener('input', debounce(update, SEARCH_DEBOUNCE_MS));
  $('catalog-search').addEventListener('submit', (e) => { e.preventDefault(); $('catalog').focus(); });
  document.querySelector('.program-switch')?.addEventListener('click', (e) => {
    const btn = /** @type {HTMLElement} */ (e.target).closest('.program-btn');
    if (!btn) return;
    const next = /** @type {HTMLElement} */ (btn).dataset.program;
    state.program = next === 'FTC' || next === 'FLL' ? next : '';
    update();
  });
  $('brand-nav').addEventListener('click', (e) => {
    const btn = /** @type {HTMLElement} */ (e.target).closest('button[data-brand]');
    if (!btn) return;
    state.brand = /** @type {HTMLElement} */ (btn).dataset.brand ?? '';
    update();
  });
  stockBox.addEventListener('change', () => { state.inStock = stockBox.checked; update(); });
  listingsBox.addEventListener('change', () => { state.withListings = listingsBox.checked; update(); });
  sortSelect.addEventListener('change', () => { state.sort = sortSelect.value; update(); });
  $('catalog-more').addEventListener('click', () => {
    const first = state.limit;
    state.limit += PAGE;
    render();
    // Keyboard and screen reader users land on the first new card, not back at the top.
    /** @type {HTMLElement | undefined} */ ($('products').children[first]?.querySelector('a, button'))?.focus();
  });

  render();
  // STEMShop stock arrives on its own; the catalog doesn't wait for it.
  loadShopStock(config).then((loaded) => { if (loaded.size) { stock = loaded; render(); } });
}

/** Listing counts per part. A bonus: the catalog still works if listings fail to load. */
async function loadListingCounts(catalog) {
  try {
    const { listings } = await loadListings(catalog, config);
    return listingCountsByPart(listings);
  } catch (err) {
    console.error(err);
    return new Map();
  }
}

/** Almasu's parts first, each joined with STEMShop's product of the same part number; then the shop's other products. */
function buildItems(catalog, shopItems) {
  const categoryName = new Map(catalog.categories.map((c) => [c.id, `${c.name} ${categoryLabel(c)}`]));
  const shopBySku = new Map(shopItems.filter((s) => s.sku).map((s) => [skuKey(s.sku), s]));
  const used = new Set();
  /** @type {Item[]} */
  const items = catalog.parts.map((part) => {
    const shop = part.sku ? shopBySku.get(skuKey(part.sku)) ?? null : null;
    if (shop) used.add(shop);
    return {
      key: part.id,
      name: part.name,
      brand: part.brand,
      sku: part.sku,
      program: part.program,
      category: part.category,
      image: part.image ? sizedImage(part.image, 320) : shop?.image ?? null,
      part,
      shop,
      rank: 1,
      text: fold([part.name, part.brand, part.sku ?? '', ...part.aliases, categoryName.get(part.category) ?? '',
        CATEGORY_KEYWORDS[part.category] ?? '', shop?.name ?? ''].join(' ')),
    };
  });
  for (const shop of shopItems) {
    if (used.has(shop)) continue;
    items.push({
      key: shop.url,
      name: shop.name,
      brand: shop.brand,
      sku: shop.sku,
      program: shop.program,
      category: null,
      image: shop.image,
      part: null,
      shop,
      rank: 3,
      text: fold([shop.name, shop.brand, shop.sku ?? ''].join(' ')),
    });
  }
  return items;
}

/** Almasu's own brand order, then the shop's other brands by size, "Other" last. */
function brandOrder(known, items) {
  const size = new Map();
  for (const i of items) size.set(i.brand, (size.get(i.brand) ?? 0) + 1);
  const rest = [...size.keys()].filter((b) => !known.includes(b) && b !== 'Other').sort((a, b) => size.get(b) - size.get(a));
  return [...known.filter((b) => size.has(b) && b !== 'Other'), ...rest, ...(size.has('Other') ? ['Other'] : [])];
}

function renderBrands(brands, current) {
  const chip = (value, label) => h('li', null,
    h('button', { type: 'button', class: 'brand-chip', 'data-brand': value, 'aria-pressed': String(value === current) }, label));
  $('brand-nav').replaceChildren(h('ul', null, chip('', t('catalog.brandAll')), brands.map((b) => chip(b, brandLabel(b)))));
}

/**
 * "Recommended": parts teams have listed, then parts in stock at STEMShop, then
 * the rest of Almasu's catalog, then the shop's other products.
 */
function sortItems(items, sort, counts, qty) {
  const byName = (a, b) => a.name.localeCompare(b.name);
  if (sort === 'name') return items.sort(byName);
  if (sort === 'price-asc' || sort === 'price-desc') {
    const dir = sort === 'price-asc' ? 1 : -1;
    return items.sort((a, b) => {
      const pa = a.shop?.price ?? null;
      const pb = b.shop?.price ?? null;
      if (pa === null || pb === null) return (pa === null) - (pb === null);
      return (pa - pb) * dir;
    });
  }
  const score = (i) => (i.part && counts.get(i.part.id) ? 0 : qty(i) > 0 ? 1 : i.rank + 1);
  return items.sort((a, b) => score(a) - score(b));
}

/** @param {Item} item @param {Map<string, number>} counts @param {number} inShop */
function card(item, counts, inShop) {
  const icon = iconForCategory(item.category ?? 'other');
  const glyph = () => h('span', { class: 'product-media is-glyph' }, svg(icon, { size: 40 }));
  const media = item.image
    ? imageOrFallback({ src: item.image, alt: '', loading: 'lazy', width: 160, height: 160 }, h('span', { class: 'product-media' }), glyph)
    : glyph();
  const count = item.part ? counts.get(item.part.id) ?? 0 : 0;
  return h('li', { class: 'product' },
    media,
    h('div', { class: 'product-body' },
      h('span', { class: 'product-brand' }, brandLabel(item.brand)),
      h('span', { class: 'product-name', title: item.name }, item.name),
      item.sku ? h('span', { class: 'product-sku', title: item.sku }, item.sku) : null),
    h('div', { class: 'product-foot' },
      item.part ? teamsLine(item, count) : null,
      hasShop ? shopLine(item, inShop) : null));
}

function teamsLine(item, count) {
  if (count) {
    return h('a', { class: 'product-listings', href: `listings.html?part=${encodeURIComponent(item.part.id)}` }, t('count.listings', { n: count }));
  }
  const href = config.alertsEnabled && item.sku ? botStartLink(config.botUsername, `p${item.sku}`) : null;
  return href
    ? h('a', { class: 'product-notify', href, target: '_blank', rel: 'noopener', title: t('catalog.notifyTitle') }, t('catalog.notify'))
    : h('span', { class: 'product-none' }, t('catalog.noListings'));
}

function shopLine(item, inShop) {
  const href = item.shop?.url ?? (inShop && item.sku ? shopUrl(item.sku, config) : null);
  if (!href) return null;
  return h('a', { class: 'product-shop', href, target: '_blank', rel: 'noopener', title: t('shop.title') },
    item.shop?.price ? h('span', { class: 'product-price' }, formatPrice(item.shop.price)) : null,
    inShop ? h('span', { class: 'product-stock' }, t('catalog.stock', { n: inShop })) : null,
    h('span', { class: 'product-buy' }, `${t('catalog.buy')} →`));
}
