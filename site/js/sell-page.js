// sell.html: sign in with Google, save a contact, post and remove listings.
// Every write goes through the bot's api/web, which checks the sign-in and the
// input again; the checks here only save a round trip.

import { applyStatic, bindLangSwitch, t } from './i18n.js';
import { mountCountry } from './country-ui.js';
import { config } from './config.js';
import { COUNTRIES, country } from './country.js';
import { accessToken, signIn, signOut, signedIn, takeRedirect } from './auth.js';
import { CONTACT_KINDS, cleanContact, loadCatalog, safePartImage, safePhotoUrl } from './data.js';
import { byId, h } from './dom.js';

applyStatic();
bindLangSwitch();
mountCountry();

const MAX_PHOTOS = 3;
const PHOTO_EDGE = 1280;
const PHOTO_MAX_BYTES = 1_400_000;
const KNOWN_ERRORS = new Set(['signin', 'profile', 'contact', 'name', 'city', 'part', 'want', 'price', 'note', 'photos', 'limit', 'gone']);

const $ = byId;
const status = $('sell-status');
const profileForm = /** @type {HTMLFormElement} */ ($('profile-form'));
const listingForm = /** @type {HTMLFormElement} */ ($('listing-form'));

/** @type {{ email: string|null, suggested_name: string|null, profile: any, listings: any[] } | null} */
let me = null;
/** @type {Map<string, any>} label in the part list → catalog part */
let partsByLabel = new Map();
let catalogPromise = loadCatalog().catch((err) => { console.warn(err); return null; });
/** @type {string[]} base64 JPEGs, without the data: prefix */
let photos = [];

// ---- API -----------------------------------------------------------------

class ApiError extends Error {
  /** @param {string} code */
  constructor(code) { super(code); this.code = code; }
}

/** @param {string} action @param {Record<string, unknown>} [body] */
async function api(action, body = {}, retry = true) {
  const token = await accessToken();
  if (!token) throw new ApiError('signin');
  let res;
  try {
    res = await fetch(/** @type {string} */ (config.webApiUrl), {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, action }),
    });
  } catch {
    throw new ApiError('network');
  }
  if (res.status === 401 && retry && (await accessToken({ force: true }))) return api(action, body, false);
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status === 413 ? 'photos' : typeof data?.error === 'string' ? data.error : 'server');
  return data;
}

/** @param {unknown} err */
function errorText(err) {
  const code = err instanceof ApiError ? err.code : 'server';
  if (code === 'network') return t('sell.err.network');
  return t(KNOWN_ERRORS.has(code) ? `sell.err.${code}` : 'sell.err.server');
}

/** @param {HTMLFormElement} form @param {string | null} text */
function showError(form, text) {
  const el = /** @type {HTMLElement} */ (form.querySelector('.sell-error'));
  el.textContent = text ?? '';
  el.hidden = !text;
}

/** @param {unknown} err */
async function handleAuthError(err) {
  if (err instanceof ApiError && err.code === 'signin') {
    await signOut();
    me = null;
    render();
    say(t('sell.err.signin'));
    return true;
  }
  return false;
}

/** @param {string} text @param {boolean} [win] Switch cheers next to the message. */
function say(text, win = false) {
  status.textContent = text;
  status.hidden = !text;
  status.classList.toggle('is-win', win);
}

// ---- Rendering -------------------------------------------------------------

function render() {
  const signed = Boolean(me);
  $('signin').hidden = signed;
  $('account').hidden = !signed;
  $('profile').hidden = !signed;
  $('danger').hidden = !me?.profile;
  $('new').hidden = !me?.profile;
  $('mine').hidden = !me?.profile;
  if (!me) return;
  $('account-email').textContent = me.email ? t('sell.signedIn', { email: me.email }) : '';
  renderProfile(Boolean(me.profile));
  renderMine();
  if (me.profile) {
    updatePriceLabel();
    fillParts();
  }
}

/** @param {boolean} saved */
function renderProfile(saved) {
  const p = me?.profile;
  $('profile-edit').hidden = !saved;
  $('profile-summary').hidden = !saved;
  profileForm.hidden = saved;
  if (saved) {
    const contact = cleanContact(p.contact_kind, p.contact, p.name);
    $('profile-summary').replaceChildren(
      h('strong', null, p.name),
      ` · ${contact ? t('contact.web', { kind: t(`contactKind.${contact.kind}`), value: contact.value }) : ''}`,
      ` · ${p.city} · ${p.program} · ${COUNTRIES[p.country]?.flag ?? ''} ${t(`country.${p.country}`)}`,
    );
  }
  const f = profileForm.elements;
  /** @type {HTMLInputElement} */ (f.namedItem('name')).value = p?.name ?? me?.suggested_name ?? '';
  /** @type {HTMLSelectElement} */ (f.namedItem('contact_kind')).value = p?.contact_kind ?? (country === 'TH' ? 'line' : 'telegram');
  /** @type {HTMLInputElement} */ (f.namedItem('contact')).value = p?.contact ?? '';
  /** @type {HTMLSelectElement} */ (f.namedItem('program')).value = p?.program ?? 'FTC';
  /** @type {HTMLSelectElement} */ (f.namedItem('country')).value = p?.country ?? country;
  /** @type {HTMLInputElement} */ (f.namedItem('city')).value = p?.city ?? '';
}

function renderMine() {
  const list = $('mine-list');
  const items = me?.listings ?? [];
  $('mine-empty').hidden = items.length > 0;
  list.replaceChildren(...items.map((l) => {
    const img = safePhotoUrl(l.photo, config.supabaseUrl) ?? safePartImage(l.photo);
    const price = l.type === 'sell' && Number.isInteger(l.price)
      ? `${new Intl.NumberFormat('ru-RU').format(l.price)} ${COUNTRIES[l.country]?.currency ?? ''}`
      : null;
    return h('li', { class: 'sell-mine-item' },
      img ? h('img', { src: img, alt: '', width: 56, height: 56, loading: 'lazy' }) : h('span', { class: 'sell-mine-blank', 'aria-hidden': 'true' }),
      h('div', { class: 'sell-mine-text' },
        h('a', { href: `listings.html?listing=${encodeURIComponent(l.id)}` }, String(l.title)),
        h('span', null, [t(`sell.type.${l.type}`), price].filter(Boolean).join(' · '))),
      h('button', { type: 'button', class: 'sell-link sell-link-danger', onclick: () => closeListing(l.id) }, t('sell.close')));
  }));
}

function listingType() {
  return /** @type {HTMLInputElement} */ (listingForm.querySelector('input[name="type"]:checked')).value;
}

function updateTypeFields() {
  const type = listingType();
  for (const el of listingForm.querySelectorAll('[data-for]')) {
    /** @type {HTMLElement} */ (el).hidden = !(/** @type {HTMLElement} */ (el).dataset.for ?? '').split(' ').includes(type);
  }
  $('lf-part-label').textContent = t(type === 'wanted' ? 'sell.wantedPart' : 'sell.part');
}

function updatePriceLabel() {
  const code = me?.profile?.country ?? country;
  $('lf-price-label').textContent = t('sell.price', { currency: COUNTRIES[code]?.currency ?? '' });
}

/** A part's line in the picker: "goBILDA 5203 Yellow Jacket Motor (312 RPM) · 5203-2402-0019". */
function partOption(part) {
  return `${part.name.toLowerCase().startsWith(part.brand.toLowerCase()) ? '' : `${part.brand} `}${part.name}${part.sku ? ` · ${part.sku}` : ''}`;
}

async function fillParts() {
  const catalog = await catalogPromise;
  if (!catalog) return;
  const program = me?.profile?.program ?? 'FTC';
  const parts = catalog.parts.filter((p) => p.program === program);
  partsByLabel = new Map(parts.map((p) => [partOption(p), p]));
  $('parts-list').replaceChildren(...[...partsByLabel.keys()].map((label) => h('option', { value: label })));
}

/**
 * The catalog part the text names: a line picked from the list, or a typed part
 * number. Anything else is sent as the seller's own words.
 * @param {string} text
 */
function findPart(text) {
  const value = text.trim();
  if (partsByLabel.has(value)) return partsByLabel.get(value);
  const sku = value.toLowerCase();
  for (const part of partsByLabel.values()) if (part.sku && part.sku.toLowerCase() === sku) return part;
  return null;
}

/** @param {string} text */
function partField(text) {
  const part = findPart(text);
  return part ? { part: { sku: part.sku, name: part.name, brand: part.brand } } : { text: text.trim() };
}

// ---- Photos ----------------------------------------------------------------

/** Shrinks a photo to a JPEG no wider or taller than PHOTO_EDGE. @param {File} file */
async function toJpeg(file) {
  const bitmap = await createImageBitmap(file);
  let edge = PHOTO_EDGE;
  let quality = 0.82;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d')).drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL('image/jpeg', quality);
    const data = url.slice(url.indexOf(',') + 1);
    if (data.length * 0.75 <= PHOTO_MAX_BYTES) {
      bitmap.close();
      return data;
    }
    edge = Math.round(edge * 0.8);
    quality -= 0.1;
  }
  bitmap.close();
  throw new Error('photo too large');
}

function renderPhotos() {
  $('lf-previews').replaceChildren(...photos.map((data, i) => h('li', null,
    h('img', { src: `data:image/jpeg;base64,${data}`, alt: '', width: 88, height: 88 }),
    h('button', { type: 'button', class: 'sell-photo-remove', 'aria-label': t('sell.removePhoto'), onclick: () => { photos.splice(i, 1); renderPhotos(); } }, '×'))));
}

$('lf-photos').addEventListener('change', async (event) => {
  const input = /** @type {HTMLInputElement} */ (event.target);
  const files = [...(input.files ?? [])].slice(0, MAX_PHOTOS - photos.length);
  input.value = '';
  showError(listingForm, null);
  for (const file of files) {
    try {
      photos.push(await toJpeg(file));
    } catch (err) {
      console.warn(err);
      showError(listingForm, t('sell.err.photos'));
    }
  }
  if ((input.files?.length ?? 0) + photos.length > MAX_PHOTOS) showError(listingForm, t('sell.err.photos'));
  renderPhotos();
});

// ---- Actions ---------------------------------------------------------------

/** @param {HTMLFormElement} form @param {boolean} busy @param {string} [label] */
function setBusy(form, busy, label) {
  const btn = /** @type {HTMLButtonElement} */ (form.querySelector('button[type="submit"]'));
  btn.disabled = busy;
  btn.setAttribute('aria-busy', String(busy));
  if (label) btn.textContent = label;
}

profileForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const f = new FormData(profileForm);
  const body = Object.fromEntries([...f.entries()].map(([k, v]) => [k, String(v).trim()]));
  body.contact = body.contact.replace(/^@/, '');
  // The same checks as the API, so a typo is caught before the round trip.
  let problem = null;
  if (body.name.length < 2 || body.name.length > 60) problem = 'name';
  else if (!CONTACT_KINDS.includes(body.contact_kind) || !cleanContact(body.contact_kind, body.contact, body.name)) problem = 'contact';
  else if (body.city.length < 2 || body.city.length > 40) problem = 'city';
  if (problem) {
    showError(profileForm, t(`sell.err.${problem}`));
    /** @type {HTMLElement} */ (profileForm.elements.namedItem(problem === 'contact' ? 'contact' : problem))?.focus();
    return;
  }
  showError(profileForm, null);
  setBusy(profileForm, true);
  try {
    const data = await api('profile', body);
    const first = !me?.profile;
    me = { ...me, profile: data.profile, listings: me?.listings ?? [] };
    render();
    if (first) /** @type {HTMLElement} */ (listingForm.querySelector('input[name="type"]:checked')).focus();
  } catch (err) {
    if (!(await handleAuthError(err))) showError(profileForm, errorText(err));
  } finally {
    setBusy(profileForm, false);
  }
});

$('profile-edit').addEventListener('click', () => {
  renderProfile(false);
  $('profile-edit').hidden = true;
  /** @type {HTMLElement} */ (profileForm.elements.namedItem('name')).focus();
});

listingForm.addEventListener('change', (event) => {
  if (/** @type {HTMLInputElement} */ (event.target).name === 'type') updateTypeFields();
});

listingForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const type = listingType();
  const f = listingForm.elements;
  const value = (/** @type {string} */ name) => /** @type {HTMLInputElement} */ (f.namedItem(name)).value.trim();
  const main = partField(value('part'));
  let problem = null;
  if (!main.part && (main.text.length < 2 || main.text.length > 80)) problem = 'part';
  const body = { type, part: main.part ?? null, text: main.text ?? null, note: value('note') || null };
  if (type === 'trade' && value('want')) {
    const want = partField(value('want'));
    if (!want.part && want.text.length > 80) problem ??= 'want';
    Object.assign(body, { want_part: want.part ?? null, want_text: want.text ?? null });
  }
  if (type === 'sell' && value('price')) {
    const digits = value('price').replace(/\s/g, '');
    if (!/^\d{1,9}$/.test(digits)) problem ??= 'price';
    body.price = Number(digits);
  }
  if (type !== 'wanted') {
    body.condition = value('condition') || null;
    body.photos = photos;
  }
  if (problem) {
    showError(listingForm, t(`sell.err.${problem}`));
    /** @type {HTMLElement} */ (f.namedItem(problem === 'want' ? 'want' : problem === 'price' ? 'price' : 'part')).focus();
    return;
  }
  showError(listingForm, null);
  setBusy(listingForm, true, t('sell.publishing'));
  try {
    const data = await api('create', body);
    me?.listings.unshift(data.listing);
    listingForm.reset();
    photos = [];
    renderPhotos();
    updateTypeFields();
    renderMine();
    say(t('sell.published'), true);
    status.focus();
  } catch (err) {
    if (!(await handleAuthError(err))) showError(listingForm, errorText(err));
  } finally {
    setBusy(listingForm, false, t('sell.publish'));
  }
});

/** @param {number} id */
async function closeListing(id) {
  if (!confirm(t('sell.closeConfirm'))) return;
  try {
    await api('close', { id });
  } catch (err) {
    if (await handleAuthError(err)) return;
    if (!(err instanceof ApiError && err.code === 'gone')) {
      say(errorText(err));
      return;
    }
  }
  if (me) me.listings = me.listings.filter((l) => l.id !== id);
  renderMine();
}

$('delete-account').addEventListener('click', async () => {
  if (!confirm(t('sell.deleteConfirm'))) return;
  try {
    await api('delete_account');
  } catch (err) {
    if (!(await handleAuthError(err))) say(errorText(err));
    return;
  }
  await signOut();
  me = null;
  render();
  say(t('sell.deleted'));
});

$('google').addEventListener('click', () => signIn());
$('signout').addEventListener('click', async () => {
  await signOut();
  me = null;
  say('');
  render();
});

// ---- Start -----------------------------------------------------------------

/** Whether Google sign-in is switched on in Supabase; until it is, the button would only show an error. */
async function googleEnabled() {
  try {
    const res = await fetch(new URL('/auth/v1/settings', config.supabaseUrl), { headers: { apikey: config.supabaseAnonKey } });
    if (!res.ok) return true;
    return (await res.json())?.external?.google === true;
  } catch {
    return true;
  }
}

async function start() {
  // Google sign-in is for Thailand only: in Kazakhstan every listing goes through the bot.
  if (!COUNTRIES[country].web) {
    /** @type {HTMLAnchorElement} */ ($('bot-only-link')).href = `https://t.me/${config.botUsername}`;
    $('bot-only').hidden = false;
    return;
  }
  const redirect = takeRedirect();
  if (redirect === 'failed') say(t('sell.err.signinFailed'));
  updateTypeFields();
  if (!signedIn()) {
    render();
    if (!(await googleEnabled())) {
      /** @type {HTMLButtonElement} */ ($('google')).disabled = true;
      say(t('sell.soon'));
    }
    return;
  }
  say(t('sell.loading'));
  try {
    me = await api('me');
    say('');
  } catch (err) {
    if (await handleAuthError(err)) return;
    me = null;
    say(errorText(err));
  }
  render();
}

start();
