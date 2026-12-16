// One Almasu, one country at a time: Kazakhstan or Thailand.
//
// The first visit asks which country; the choice is saved (or set by a
// ?country=TH link) and decides which listings show, the currency, the
// interface languages and whether the STEMShop partner parts appear.

export const COUNTRIES = /** @type {const} */ ({
  KZ: { flag: '🇰🇿', currency: '₸', langs: ['kk', 'ru', 'en'], shop: true },
  // Thai teams post on the website (Google sign-in) and are reached on LINE, Instagram or phone.
  TH: { flag: '🇹🇭', currency: '฿', langs: ['th', 'en'], shop: false, web: true },
});
const STORAGE_KEY = 'almasu-country';

/** @param {unknown} value @returns {'KZ'|'TH'|null} */
export function normalizeCountry(value) {
  const code = typeof value === 'string' ? value.trim().toUpperCase() : '';
  return code === 'KZ' || code === 'TH' ? code : null;
}

function readStored() {
  try {
    return globalThis.localStorage?.getItem(STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
}

function store(code) {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, code);
  } catch {
    // Not allowed here: the choice holds for this page only.
  }
}

function detect() {
  if (typeof location === 'undefined') return null; // Node tests
  const fromParam = normalizeCountry(new URLSearchParams(location.search).get('country'));
  if (fromParam) {
    store(fromParam);
    return fromParam;
  }
  return normalizeCountry(readStored());
}

/** The country the visitor picked, or null before the first choice. */
export const chosenCountry = detect();
/** The country this page shows: Kazakhstan until the visitor picks. */
export const country = chosenCountry ?? 'KZ';
export const currency = COUNTRIES[country].currency;
/** STEMShop (the partner shop) sells in Kazakhstan only. */
export const hasShop = COUNTRIES[country].shop;

/** Saves the choice and reloads the page in that country. */
export function setCountry(code) {
  const next = normalizeCountry(code);
  if (!next) return;
  store(next);
  const url = new URL(location.href);
  url.searchParams.delete('country');
  url.searchParams.delete('lang');
  if (url.href === location.href) location.reload();
  else location.replace(url.href);
}
