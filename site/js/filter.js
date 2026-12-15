// Pure filtering, sorting and URL-state helpers. No DOM access, so they run in Node tests.

/** @typedef {import('./data.js').Listing} Listing */
/** @typedef {import('./data.js').Part} Part */

/**
 * @typedef {{
 *   q: string, program: ''|'FTC'|'FLL', city: string, types: string[], brand: string, category: string,
 *   condition: string, team: string, part: string, sort: 'newest'|'price'
 * }} FilterState
 */

/** @returns {FilterState} */
export function emptyState() {
  return { q: '', program: '', city: '', types: [], brand: '', category: '', condition: '', team: '', part: '', sort: 'newest' };
}

// Filters that live in the URL, so a filtered view can be shared as a link.
const PARAM_KEYS = ['q', 'city', 'brand', 'category', 'condition', 'team', 'part'];
// Longest value read from a URL parameter; real values (a search, a part id) are far shorter.
const MAX_PARAM_LENGTH = 100;

/** @param {URLSearchParams} params @returns {FilterState} */
export function stateFromParams(params) {
  const state = emptyState();
  for (const key of PARAM_KEYS) state[key] = (params.get(key) ?? '').slice(0, MAX_PARAM_LENGTH);
  state.types = (params.get('type') ?? '').split(',').filter(Boolean);
  state.sort = params.get('sort') === 'price' ? 'price' : 'newest';
  const program = (params.get('program') ?? '').toUpperCase();
  state.program = program === 'FTC' || program === 'FLL' ? program : '';
  return state;
}

/** @param {FilterState} state @returns {URLSearchParams} */
export function paramsFromState(state) {
  const params = new URLSearchParams();
  for (const key of PARAM_KEYS) if (state[key]) params.set(key, state[key]);
  if (state.types.length) params.set('type', state.types.join(','));
  if (state.sort !== 'newest') params.set('sort', state.sort);
  if (state.program) params.set('program', state.program);
  return params;
}

// LEGO names in a part typed as free text: an FLL part, whoever posts it.
const FLL_WORDS = /\b(lego|ev3|nxt|spike|technic|mindstorms|wedo)\b|лего|техник/i;

/**
 * Which program a listing belongs to: the catalog part's, else FLL when the
 * free text names LEGO, else the team's, else FTC.
 */
export function listingProgram(listing) {
  const sides = [listing.have?.part, listing.want?.part].filter(Boolean);
  const fromCatalog = sides.find((p) => p.program)?.program;
  if (fromCatalog) return fromCatalog;
  const words = [listing.have, listing.want].map((side) => `${side?.part?.brand ?? ''} ${side?.part?.name ?? ''} ${side?.text ?? ''}`).join(' ');
  if (FLL_WORDS.test(words)) return 'FLL';
  return listing.team.program ?? 'FTC';
}

/** Number of narrowing filters in use (search, sort and the FTC / FLL switch excluded). */
export function activeFilterCount(state) {
  return ['city', 'brand', 'category', 'condition', 'team', 'part'].filter((k) => state[k]).length + (state.types.length ? 1 : 0);
}

/**
 * Lowercase, strip accents, and fold ё to е so "ёлка" finds "елка" and "Mécanum" finds "mecanum".
 * @param {string} s
 */
export function fold(s) {
  return s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/ё/g, 'е');
}

// Russian and Kazakh words teams type for each category, so a search for "мотор" or
// "дөңгелек" finds English catalog names.
export const CATEGORY_KEYWORDS = {
  motors: 'motor мотор двигатель қозғалтқыш',
  servos: 'servo серво сервопривод',
  control: 'hub controller хаб контроллер',
  sensors: 'sensor датчик сенсор',
  batteries: 'battery charger батарея аккумулятор зарядка',
  structure: 'channel plate bracket швеллер пластина кронштейн',
  motion: 'gear sprocket shaft bearing шестерня звездочка вал подшипник',
  wheels: 'wheel колесо дөңгелек',
  linear: 'slide rail слайдер направляющая',
  hardware: 'screw nut винт гайка болт',
  cables: 'cable wire кабель провод',
  sets: 'set kit набор комплект lego spike ev3',
  field: 'field mat mission table поле миссии мат стол',
  other: '',
};

function partText(part) {
  if (!part) return '';
  return [part.name, part.brand, part.sku ?? '', ...part.aliases, CATEGORY_KEYWORDS[part.category] ?? ''].join(' ');
}

/** Everything a search box query is matched against, folded once per listing. */
export function searchText(listing) {
  const bits = [
    partText(listing.have?.part),
    listing.have?.text ?? '',
    partText(listing.want?.part),
    listing.want?.text ?? '',
    listing.category ? CATEGORY_KEYWORDS[listing.category] ?? '' : '',
    listing.notes ?? '',
    listing.team.name,
    listing.team.number ? String(listing.team.number) : '',
    listing.city,
  ];
  return fold(bits.join(' '));
}

function listingParts(listing) {
  return [listing.have?.part, listing.want?.part].filter(Boolean);
}

/**
 * @param {Listing[]} listings
 * @param {FilterState} state
 * @param {Map<string, string>} [textIndex] listing id → searchText(), to avoid refolding on every keystroke
 */
export function applyFilters(listings, state, textIndex) {
  const tokens = fold(state.q).split(/\s+/).filter(Boolean);
  const result = listings.filter((l) => {
    if (state.program && listingProgram(l) !== state.program) return false;
    if (state.city && l.city !== state.city) return false;
    if (state.types.length && !state.types.includes(l.type)) return false;
    if (state.condition && l.condition !== state.condition) return false;
    if (state.team && teamKey(l) !== state.team) return false;
    if (state.category && l.category !== state.category) return false;
    const parts = listingParts(l);
    if (state.brand && !parts.some((p) => p.brand === state.brand)) return false;
    if (state.part && !parts.some((p) => p.id === state.part)) return false;
    if (tokens.length) {
      const text = textIndex?.get(l.id) ?? searchText(l);
      if (!tokens.every((t) => text.includes(t))) return false;
    }
    return true;
  });
  return sortListings(result, state.sort);
}

/** Asking price, or null. A wanted listing's price is a budget, so it doesn't count. */
function askingPrice(listing) {
  return listing.type === 'wanted' ? null : listing.want?.priceKzt ?? null;
}

/** Newest first; "price" puts listings with an asking price cheapest-first and the rest after, newest first. */
export function sortListings(listings, sort) {
  const byDate = (a, b) => b.createdAt.localeCompare(a.createdAt);
  if (sort !== 'price') return [...listings].sort(byDate);
  return [...listings].sort((a, b) => {
    const pa = askingPrice(a);
    const pb = askingPrice(b);
    if (pa !== null && pb !== null && pa !== pb) return pa - pb;
    if (pa === null && pb !== null) return 1;
    if (pb === null && pa !== null) return -1;
    return byDate(a, b);
  });
}

/** Stable key for the team filter: the team number when known, otherwise the name. */
export function teamKey(listing) {
  return listing.team.number ? String(listing.team.number) : `name:${listing.team.name}`;
}

/** Distinct values for the filter dropdowns, sorted for display. */
export function filterOptions(listings) {
  const cities = [...new Set(listings.map((l) => l.city))].sort((a, b) => a.localeCompare(b));
  const teams = new Map();
  for (const l of listings) if (!l.team.private) teams.set(teamKey(l), l.team);
  const teamList = [...teams.entries()]
    .map(([key, team]) => ({ key, label: team.number ? `${team.number} ${team.name}` : team.name, number: team.number ?? Infinity }))
    .sort((a, b) => a.number - b.number || a.label.localeCompare(b.label));
  return { cities, teams: teamList };
}

/** How many active listings mention each part, for the catalog page. */
export function listingCountsByPart(listings) {
  const counts = new Map();
  for (const l of listings) {
    // Parts named by the bot carry no catalog id, so they aren't counted against a catalog row.
    for (const id of new Set(listingParts(l).map((p) => p.id).filter(Boolean))) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}
