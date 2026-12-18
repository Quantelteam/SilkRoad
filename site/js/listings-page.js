import { config } from './config.js';
import { loadCatalog, loadListings, loadShopStock, skuKey, shopUrl, LISTING_TYPES, CONDITIONS, telegramLink, botStartLink, contactUrl } from './data.js';
import {
  h, svg, byId as $, debounce, showError, drawIconPlaceholders, imageOrFallback, replaceUrl, teamNode, SEARCH_DEBOUNCE_MS,
} from './dom.js';
import { iconForCategory, UI_ICONS } from './icons.js';
import {
  emptyState, stateFromParams, paramsFromState, applyFilters, filterOptions,
  searchText, activeFilterCount,
} from './filter.js';
import {
  TYPE_LABELS, CONDITION_LABELS, formatAge, formatPrice, haveLabel, wantLabel, budgetLabel, teamLabel, partLabel,
  categoryLabel, brandLabel,
} from './format.js';
import { t, applyStatic, bindLangSwitch } from './i18n.js';
import { mountCountry } from './country-ui.js';
import { COUNTRIES, country } from './country.js';

/** @type {import('./data.js').Catalog} */
let catalog;
/** @type {import('./data.js').Listing[]} */
let listings = [];
let demo = false;
/** STEMShop free stock by part number, filled in when it arrives. */
let shopStock = new Map();
let state = stateFromParams(new URLSearchParams(location.search));
const textIndex = new Map();

applyStatic();
bindLangSwitch();
mountCountry();
drawIconPlaceholders(UI_ICONS);
renderBotCta();
init();

async function init() {
  loadShopStock(config).then((stock) => {
    shopStock = stock;
    if (stock.size && catalog) render(); // cards gain their STEMShop line
  });
  try {
    catalog = await loadCatalog();
    ({ listings, demo } = await loadListings(catalog, config));
  } catch (err) {
    console.error(err);
    $('results-count').removeAttribute('data-loading');
    $('results-count').textContent = '';
    showError('error', t('error.listings'));
    return;
  }
  for (const l of listings) textIndex.set(l.id, searchText(l));
  $('demo-note').hidden = !demo;
  buildFilters();
  syncControls();
  bindEvents();
  render();
  const openId = new URLSearchParams(location.search).get('listing');
  if (openId) openDetail(openId, { fromUrl: true });
}

function renderBotCta() {
  const el = $('bot-cta');
  if (COUNTRIES[country].web) {
    el.append(h('a', { href: 'sell.html' }, t('bot.web')));
    return;
  }
  if (!config.botUsername) {
    el.textContent = t('bot.missing');
    return;
  }
  const href = telegramLink(config.botUsername);
  el.append(t('bot.ctaBefore'), h('a', { href, rel: 'noopener' }, `@${config.botUsername}`), t('bot.ctaAfter'));
}

// ---- Filters -------------------------------------------------------------

function buildFilters() {
  const toggles = $('type-toggles');
  for (const type of LISTING_TYPES) {
    toggles.append(
      h('button', { type: 'button', class: `type-toggle type-${type}`, 'aria-pressed': 'false', dataset: { type } }, TYPE_LABELS[type]),
    );
  }
  const { cities, teams } = filterOptions(listings);
  addOptions('f-city', cities.map((c) => [c, c]));
  fillBrands();
  addOptions('f-category', catalog.categories.map((c) => [c.id, categoryLabel(c)]));
  addOptions('f-condition', CONDITIONS.map((c) => [c, CONDITION_LABELS[c]]));
  addOptions('f-team', teams.map((t) => [t.key, t.label]));
}

/** Brand options follow the FTC / FLL switch: LEGO for FLL, FTC vendors for FTC. */
function fillBrands() {
  const select = /** @type {HTMLSelectElement} */ ($('f-brand'));
  const used = new Set(catalog.parts.filter((p) => !state.program || p.program === state.program).map((p) => p.brand));
  select.replaceChildren(h('option', { value: '' }, t('filters.anyBrand')));
  addOptions('f-brand', catalog.brands.filter((b) => used.has(b)).map((b) => [b, brandLabel(b)]));
}

function addOptions(selectId, pairs) {
  const select = $(selectId);
  for (const [value, label] of pairs) select.append(h('option', { value }, label));
}

/** Puts the current state into the form controls (on load and after "Clear"). */
function syncControls() {
  /** @type {HTMLInputElement} */ ($('q')).value = state.q;
  for (const select of document.querySelectorAll('select[data-filter]')) {
    const s = /** @type {HTMLSelectElement} */ (select);
    const key = s.dataset.filter;
    // Ignore a value from the URL that isn't one of the options (stale or hand-edited link).
    s.value = [...s.options].some((o) => o.value === state[key]) ? state[key] : '';
    state[key] = s.value;
  }
  for (const btn of document.querySelectorAll('.type-toggle')) {
    btn.setAttribute('aria-pressed', String(state.types.includes(/** @type {HTMLElement} */ (btn).dataset.type)));
  }
  state.types = state.types.filter((t) => LISTING_TYPES.includes(t));
  if (state.part && !catalog.partsById.has(state.part)) state.part = '';
  /** @type {HTMLSelectElement} */ ($('sort')).value = state.sort;
  for (const btn of document.querySelectorAll('.program-btn')) {
    btn.setAttribute('aria-pressed', String(/** @type {HTMLElement} */ (btn).dataset.program === state.program));
  }
}

function bindEvents() {
  const search = /** @type {HTMLInputElement} */ ($('q'));
  search.addEventListener('input', debounce(() => update({ q: search.value.trim() }), SEARCH_DEBOUNCE_MS));
  $('search-form').addEventListener('submit', (e) => {
    e.preventDefault();
    update({ q: /** @type {HTMLInputElement} */ ($('q')).value.trim() });
    $('results').focus();
  });
  for (const select of document.querySelectorAll('select[data-filter]')) {
    select.addEventListener('change', (e) => {
      const s = /** @type {HTMLSelectElement} */ (e.target);
      update({ [s.dataset.filter]: s.value });
    });
  }
  $('type-toggles').addEventListener('click', (e) => {
    const btn = /** @type {HTMLElement} */ (e.target).closest('.type-toggle');
    if (!btn) return;
    const type = /** @type {HTMLElement} */ (btn).dataset.type;
    const on = btn.getAttribute('aria-pressed') !== 'true';
    btn.setAttribute('aria-pressed', String(on));
    update({ types: on ? [...state.types, type] : state.types.filter((t) => t !== type) });
  });
  $('sort').addEventListener('change', (e) => update({ sort: /** @type {HTMLSelectElement} */ (e.target).value === 'price' ? 'price' : 'newest' }));
  document.querySelector('.program-switch').addEventListener('click', (e) => {
    const btn = /** @type {HTMLElement} */ (e.target).closest('.program-btn');
    if (!btn) return;
    const program = /** @type {HTMLElement} */ (btn).dataset.program;
    state = { ...state, program: program === 'FTC' || program === 'FLL' ? program : '' };
    fillBrands();
    syncControls();
    setUrl();
    render();
  });
  $('clear-filters').addEventListener('click', clearFilters);
  $('empty-clear').addEventListener('click', clearFilters);
  $('filters-toggle').addEventListener('click', () => setFiltersOpen(!$('filters').classList.contains('is-open')));
  $('filters-close').addEventListener('click', () => setFiltersOpen(false));
  $('filters-done').addEventListener('click', () => setFiltersOpen(false));
  $('filters-backdrop').addEventListener('click', () => setFiltersOpen(false));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && $('filters').classList.contains('is-open')) setFiltersOpen(false);
  });
  $('cards').addEventListener('click', (e) => {
    const btn = /** @type {HTMLElement} */ (e.target).closest('[data-open]');
    if (btn) openDetail(/** @type {HTMLElement} */ (btn).dataset.open);
  });
  $('detail').addEventListener('close', () => setUrl());
  // The dialog's content sits in one wrapper, so a click on the dialog itself is the backdrop.
  $('detail').addEventListener('click', (e) => {
    if (e.target === e.currentTarget) /** @type {HTMLDialogElement} */ (e.currentTarget).close();
  });
  window.addEventListener('popstate', () => {
    state = stateFromParams(new URLSearchParams(location.search));
    fillBrands();
    syncControls();
    render();
  });
}

function clearFilters() {
  state = { ...emptyState(), sort: state.sort, program: state.program };
  syncControls();
  setUrl();
  render();
}

function update(patch) {
  state = { ...state, ...patch };
  setUrl();
  render();
}

function setUrl(listingId) {
  const params = paramsFromState(state);
  if (listingId) params.set('listing', listingId);
  replaceUrl(params);
}

// ---- Results -------------------------------------------------------------

/**
 * Phones: the filters slide up from the bottom over the list, with a backdrop.
 * Wide screens show them as a column, so the sheet state does nothing there.
 */
function setFiltersOpen(open) {
  $('filters').classList.toggle('is-open', open);
  $('filters-backdrop').hidden = !open;
  document.body.classList.toggle('sheet-open', open);
  $('filters-toggle').setAttribute('aria-expanded', String(open));
  if (open) $('filters-close').focus();
  else if (document.activeElement && $('filters').contains(document.activeElement)) $('filters-toggle').focus();
}

function render() {
  const shown = applyFilters(listings, state, textIndex);
  const total = listings.length;
  $('results-count').removeAttribute('data-loading');
  $('results-count').textContent = shown.length === total
    ? t('count.listings', { n: total })
    : t('results.someOf', { shown: shown.length, n: total });

  const active = activeFilterCount(state);
  $('clear-filters').hidden = active === 0;
  $('filters-toggle-label').textContent = active ? t('filters.withCount', { n: active }) : t('filters.label');
  $('filters-done').textContent = shown.length ? t('filters.show', { n: shown.length }) : t('filters.noMatch');
  renderActivePart();

  $('cards').replaceChildren(...shown.map(card));
  $('empty').hidden = shown.length > 0;
}

function renderActivePart() {
  const box = $('active-part');
  const part = state.part ? catalog.partsById.get(state.part) : null;
  box.hidden = !part;
  if (!part) return box.replaceChildren();
  box.replaceChildren(
    h('p', null, t('activePart.before'), h('strong', null, partLabel(part)), part.sku ? ` (${part.sku})` : '', t('activePart.after')),
    h('button', { type: 'button', class: 'link-button', onclick: () => update({ part: '' }) }, t('activePart.showAll')),
  );
}

/** The part a listing is about: what it offers, or what a wanted listing looks for. */
function mainPart(listing) {
  return listing.type === 'wanted'
    ? listing.want?.part ?? listing.have?.part ?? null
    : listing.have?.part ?? listing.want?.part ?? null;
}

/**
 * The team's own photo if there is one; otherwise the vendor's catalog photo of the
 * part, labelled so nobody mistakes it for the actual item; otherwise a category drawing.
 */
function media(listing, { large = false } = {}) {
  const loading = large ? 'eager' : 'lazy';
  const glyph = () => h('div', { class: 'glyph' }, svg(iconForCategory(listing.category ?? 'other'), { size: large ? 96 : 64 }));
  if (listing.photos.length) {
    return imageOrFallback(
      { src: listing.photos[0], alt: haveLabel(listing) ?? wantLabel(listing) ?? t('photo.listing'), loading, width: 400, height: 300 },
      h('div', { class: 'team-photo' }), glyph);
  }
  const part = mainPart(listing);
  if (part?.image) {
    return imageOrFallback(
      { src: part.image, alt: t('photo.catalogAlt', { part: partLabel(part) }), loading, width: 400, height: 300 },
      h('figure', { class: 'catalog-photo' }, h('figcaption', null, t('photo.catalogCaption', { source: photoSource(part) }))), glyph);
  }
  if (listing.catalogImage) {
    return imageOrFallback(
      { src: listing.catalogImage, alt: t('photo.catalogAlt', { part: haveLabel(listing) ?? wantLabel(listing) ?? t('part.fallback') }), loading, width: 400, height: 300 },
      h('figure', { class: 'catalog-photo' }, h('figcaption', null, t('photo.catalogCaption', { source: hostLabel(listing.catalogImage) }))), glyph);
  }
  return glyph();
}

function typeChip(type) {
  return h('span', { class: `chip type-${type}` }, TYPE_LABELS[type]);
}

/**
 * The terms block in the detail dialog. The dialog heading already names the main
 * part, so this lists the rest: what a team wants for its part, what a wanted listing
 * offers in trade, and a wanted listing's budget.
 */
function terms(listing) {
  const isWanted = listing.type === 'wanted';
  const have = haveLabel(listing);
  const want = wantLabel(listing);
  const budget = budgetLabel(listing);
  const row = (label, value) => h('div', { class: 'ex-row' }, h('dt', null, label), h('dd', null, value));
  const priceOnly = listing.type === 'sell' && !listing.want?.part && !listing.want?.text;
  let rows;
  if (isWanted) rows = [want && have ? row(t('detail.canTrade'), have) : null, budget ? row(t('detail.budget'), budget) : null];
  else if (!have) rows = [];
  else if (priceOnly) rows = [row(t('detail.price'), want ?? t('price.negotiable'))];
  else if (want) rows = [row(t('detail.wants'), want)];
  else if (listing.type === 'trade') rows = [row(t('detail.wants'), t('price.openToOffers'))];
  else rows = [];
  return rows.some(Boolean) ? h('dl', { class: 'exchange' }, rows) : null;
}

function contact(listing) {
  if (listing.webContact) {
    const c = listing.webContact;
    return h('a', { class: 'contact', href: contactUrl(c), target: '_blank', rel: 'noopener noreferrer' },
      t('contact.web', { kind: t(`contactKind.${c.kind}`), value: c.value }));
  }
  // Through the bot: it hands over the seller's Telegram and, after the deal, asks the buyer for a 👍 or 👎.
  const href = demo || !telegramLink(listing.username) ? null : botStartLink(config.botUsername, `c${listing.id}`) ?? telegramLink(listing.username);
  if (!href) {
    return h('span', { class: 'contact is-disabled' }, demo ? t('contact.example') : t('contact.noUsername'));
  }
  return h('a', { class: 'contact', href, target: '_blank', rel: 'noopener noreferrer', title: t('contact.viaBot', { username: listing.username }) },
    svg(UI_ICONS.telegram, { size: 18 }),
    listing.team.private ? t('contact.messageSeller') : t('contact.message', { team: listing.team.name }));
}

/**
 * On a card the title is the part on offer, or for a wanted listing the part sought.
 * Under it, in saffron, is what the team asks in return (or a wanted listing's budget).
 */
/**
 * The bold line under a card's title, like a classifieds price: the asking price,
 * "Free", a wanted listing's budget, or what a trade asks for.
 */
function priceLine(listing) {
  switch (listing.type) {
    case 'sell': return listing.want?.priceKzt != null ? formatPrice(listing.want.priceKzt) : t('price.negotiable');
    case 'giveaway': return t('price.free');
    case 'wanted': return budgetLabel(listing) ? t('price.budget', { price: budgetLabel(listing) }) : TYPE_LABELS.wanted;
    default: {
      const want = haveLabel(listing) ? wantLabel(listing) : null;
      return want ? t('price.for', { want }) : t('price.openToOffers');
    }
  }
}

/** "👍 5 · 👎 1" from buyers' reviews of the seller, or nothing before the first one. */
function ratingNode(listing) {
  const { up = 0, down = 0 } = listing.rating ?? {};
  if (!up && !down) return null;
  return h('span', { class: 'rating', title: t('rating.title') }, ` 👍 ${up} · 👎 ${down}`);
}

/** "New at STEMShop: N in stock" when the partner shop has this part new, else nothing. */
function shopLine(listing) {
  const part = mainPart(listing);
  const qty = part?.sku ? shopStock.get(skuKey(part.sku)) : 0;
  if (!qty) return null;
  return h('a', { class: 'card-shop', href: shopUrl(part.sku, config), target: '_blank', rel: 'noopener', title: t('shop.title') },
    t('shop.inStock', { n: qty }));
}

/** A classifieds-style card: photo on top, title, bold price, condition, place and time. */
function card(listing) {
  const isWanted = listing.type === 'wanted';
  const title = isWanted ? wantLabel(listing) ?? haveLabel(listing) : haveLabel(listing) ?? wantLabel(listing);
  return h('li', { class: `card card-${listing.type}` },
    h('div', { class: 'card-media' }, media(listing), typeChip(listing.type)),
    h('div', { class: 'card-body' },
      h('h3', { class: 'card-title' },
        h('button', { type: 'button', class: 'card-open', dataset: { open: listing.id } }, title)),
      h('p', { class: 'card-price' }, priceLine(listing)),
      listing.condition ? h('span', { class: 'card-cond' }, CONDITION_LABELS[listing.condition]) : null,
      h('p', { class: 'card-meta' },
        h('span', null, `${listing.city} · ${formatAge(listing.createdAt)}`),
        h('span', { class: 'team' }, teamNode(listing.team, teamLabel(listing.team)), ratingNode(listing))),
      shopLine(listing),
    ),
    h('div', { class: 'card-foot' }, contact(listing)),
  );
}

// ---- Detail dialog -------------------------------------------------------

function openDetail(id, { fromUrl = false } = {}) {
  const listing = listings.find((l) => l.id === id);
  if (!listing) {
    if (fromUrl) setUrl();
    return;
  }
  const dialog = /** @type {HTMLDialogElement} */ ($('detail'));
  const title = listing.type === 'wanted'
    ? wantLabel(listing) ?? haveLabel(listing)
    : haveLabel(listing) ?? wantLabel(listing);
  const part = mainPart(listing);
  const photos = listing.photos.length > 1
    ? h('div', { class: 'detail-thumbs' }, listing.photos.slice(1).map((src, i) =>
        h('img', { src, alt: t('photo.nth', { title, n: i + 2 }), loading: 'lazy', width: 160, height: 120 })))
    : null;

  // Everything sits in one wrapper so a click on the dialog element itself can only be the backdrop.
  dialog.replaceChildren(h('div', { class: 'detail-inner' },
    h('div', { class: 'detail-media' }, media(listing, { large: true }), typeChip(listing.type)),
    photos,
    h('div', { class: 'detail-body' },
      h('div', null,
        h('p', { class: 'card-kicker' }, listing.type === 'wanted' ? t('detail.lookingFor') : t('detail.has')),
        h('h2', { id: 'detail-title' }, title)),
      terms(listing),
      listing.notes ? h('p', { class: 'detail-notes' }, listing.notes) : null,
      h('dl', { class: 'facts' },
        fact(t(listing.team.private ? 'detail.seller' : 'detail.team'), [teamNode(listing.team, teamLabel(listing.team)), ratingNode(listing)]),
        fact(t('detail.city'), listing.city),
        listing.condition ? fact(t('detail.condition'), CONDITION_LABELS[listing.condition]) : null,
        part?.sku ? fact(t('detail.partNumber'), part.sku) : null,
        part?.sku && shopStock.get(skuKey(part.sku))
          ? fact(t('shop.fact'), h('a', { href: shopUrl(part.sku, config), target: '_blank', rel: 'noopener' },
            t('shop.inStockShort', { n: shopStock.get(skuKey(part.sku)) })))
          : null,
        fact(t('detail.posted'), formatAge(listing.createdAt))),
      photoCredit(listing, part),
      h('div', { class: 'detail-actions' },
        contact(listing),
        part?.id ? h('a', { class: 'link-button', href: `?part=${encodeURIComponent(part.id)}` }, t('detail.otherListings')) : null),
    ),
    // autofocus keeps the dialog scrolled to the top instead of jumping to the first link.
    h('button', { type: 'button', class: 'detail-close', 'aria-label': t('common.close'), autofocus: true, onclick: () => dialog.close() },
      svg(UI_ICONS.close, { size: 20 })),
  ));
  if (!dialog.open) dialog.showModal();
  setUrl(id);
}

/** Where a catalog photo comes from, named by the maker's site ("gobilda.com"), for the credit line. */
function photoSource(part) {
  return part.url ? new URL(part.url).hostname.replace(/^www\./, '') : part.brand;
}

/** Vendor host of a photo URL, without "www.", for the credit line. */
function hostLabel(src) {
  return new URL(src).hostname.replace(/^www\./, '');
}

/** When the dialog shows the vendor's photo instead of the team's, say whose it is. */
function photoCredit(listing, part) {
  if (listing.photos.length) return null;
  if (!part?.image && listing.catalogImage) {
    return h('p', { class: 'photo-credit' }, t('photo.creditBefore'), hostLabel(listing.catalogImage), t('photo.creditAfter'));
  }
  if (!part?.image) return null;
  const source = photoSource(part);
  return h('p', { class: 'photo-credit' },
    t('photo.creditBefore'),
    source, t('photo.creditAfter'));
}

function fact(label, value) {
  return h('div', null, h('dt', null, label), h('dd', null, value));
}
