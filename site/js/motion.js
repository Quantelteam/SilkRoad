// Landing-page motion, in the spirit of the team's Noxel site: sparks and twinkling
// holes in the build plate, floating listing cards, a hand-drawn underline, a running
// strip of parts and cities, blocks that rise into view, numbers that count up, a route
// through "How it works" that fills as you scroll, a giant ALMASU at the bottom and a
// wave that covers the page on the way to the listings.
//
// Everything here is decoration: without JavaScript, or with "reduce motion" turned on
// in the system, the page is the same page, standing still. Animations pause while
// their part of the page is off screen, and slow phones get fewer particles.
import { h } from './dom.js';
import { t } from './i18n.js';

const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
// navigator.deviceMemory is Chromium-only; elsewhere only the core count is known.
const nav = /** @type {any} */ (navigator);
const lite = (nav.hardwareConcurrency ?? 8) <= 2 || (nav.deviceMemory ?? 8) <= 2 || nav.connection?.saveData === true;

const STRIP = [
  'goBILDA', 'REV Robotics', 'LEGO SPIKE', 'Studica', 'Yellow Jacket', 'Control Hub',
  'Viper-Slide', 'Axon', 'Almaty', 'Astana', 'Shymkent', 'Karaganda', 'Aktobe', 'Pavlodar',
];

/** Sets a CSS custom property. CSSOM writes are allowed by the strict CSP; style attributes are not. */
function prop(el, name, value) {
  el.style.setProperty(name, String(value));
}

export function initLandingMotion() {
  if (reduce) return;
  document.documentElement.classList.add('motion');
  if (lite) document.documentElement.classList.add('motion-lite');
  heroEffects();
  underline();
  strip();
  reveal();
  howRoute();
  bigWord();
  wave();
  pauseOffscreen();
}

// ---- Hero ----------------------------------------------------------------

/** Twinkling holes, rising sparks, two comets and three floating cards. */
function heroEffects() {
  const plate = document.querySelector('.landing-plate');
  if (!plate) return;
  // Fixed pseudo-random positions so the hero looks the same on every visit.
  const rand = mulberry(24881);
  const fx = h('div', { class: 'hero-fx', 'aria-hidden': 'true' });
  const stars = lite ? 10 : 22;
  for (let i = 0; i < stars; i++) {
    const s = h('i', { class: 'twinkle' });
    prop(s, 'left', `${(55 + rand() * 44).toFixed(1)}%`);
    prop(s, 'top', `${(4 + rand() * 90).toFixed(1)}%`);
    prop(s, '--t', `${(2 + rand() * 3).toFixed(2)}s`);
    prop(s, '--w', `${(-rand() * 4).toFixed(2)}s`);
    fx.append(s);
  }
  const sparks = lite ? 5 : 12;
  for (let i = 0; i < sparks; i++) {
    const s = h('i', { class: `spark${i % 3 === 0 ? ' spark-red' : ''}` });
    prop(s, 'left', `${(8 + rand() * 88).toFixed(1)}%`);
    prop(s, '--t', `${(8 + rand() * 7).toFixed(2)}s`);
    prop(s, '--w', `${(-rand() * 14).toFixed(2)}s`);
    fx.append(s);
  }
  if (!lite) {
    for (const [top, delay] of [['22%', '-3s'], ['58%', '-11s']]) {
      const c = h('i', { class: 'comet' });
      prop(c, 'top', top);
      prop(c, '--w', delay);
      fx.append(c);
    }
  }
  plate.prepend(fx);

  // Floating cards around the intro clip, like listings drifting past (wide screens only).
  const row = plate.querySelector('.hero-row');
  if (!row) return;
  const cards = [
    h('div', { class: 'float f1' },
      h('span', { class: 'float-kicker' }, t('float.newListing')),
      h('b', null, 'Yellow Jacket 435 RPM'),
      h('span', { class: 'float-meta' }, t('float.meta'))),
    h('div', { class: 'float f2' }, h('span', { class: 'float-check' }, '✓'), t('float.verified')),
    h('div', { class: 'float f3' }, h('b', null, '@almasu_ex_bot'), h('span', { class: 'float-meta' }, t('float.oneMinute'))),
  ];
  for (const c of cards) c.setAttribute('aria-hidden', 'true');
  row.append(...cards);
}

/** A hand-drawn stroke under the last word of the slogan. */
function underline() {
  const h1 = document.querySelector('.landing-hero h1');
  const text = h1?.textContent?.trim();
  if (!h1 || !text) return;
  const cut = text.lastIndexOf(' ');
  h1.replaceChildren(cut > 0 ? text.slice(0, cut + 1) : '', h('span', { class: 'ul' }, cut > 0 ? text.slice(cut + 1) : text));
}

// ---- Running strip ---------------------------------------------------------

function strip() {
  const anchor = document.querySelector('.stats');
  if (!anchor) return;
  const group = () => STRIP.map((w) => h('span', null, w, h('i', { class: 'strip-star' }, '✦')));
  const tape = h('div', { class: 'tape' }, group(), group());
  const band = h('div', { class: 'strip', 'aria-hidden': 'true' }, tape);
  anchor.after(band);
}

// ---- Reveal on scroll --------------------------------------------------------

/** Marks blocks to rise into view; lists get a small stagger. Watches lists filled later too. */
function reveal() {
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      e.target.classList.add('in-view');
      io.unobserve(e.target);
      const num = e.target.querySelector?.('.stat-num');
      if (num) countUp(num);
    }
  }, { rootMargin: '0px 0px -10% 0px' });

  const mark = (el, i = 0) => {
    if (el.classList.contains('rv')) return;
    el.classList.add('rv');
    prop(el, '--d', `${Math.min(i, 6) * 0.08}s`);
    io.observe(el);
  };
  const groups = ['.stats .stat', '.partner-card', '.band-head', '.how h2', '.steps li', '.bot-cta',
    '.program-card', '.band-sub', '.latest-empty'];
  for (const sel of groups) document.querySelectorAll(sel).forEach((el, i) => mark(el, i));
  // The newest listings and the catalog teaser arrive after the data loads.
  for (const id of ['latest', 'teaser']) {
    const list = document.getElementById(id);
    if (!list) continue;
    const markAll = () => [...list.children].forEach((el, i) => mark(el, i));
    markAll();
    new MutationObserver(markAll).observe(list, { childList: true });
  }
}

/** Counts a stat from 0 to its number once, when it scrolls into view. Leaves "–" and "0 ₸" alone. */
function countUp(el) {
  const run = () => {
    const target = Number(el.textContent);
    if (!Number.isInteger(target) || target <= 0) return false;
    const start = performance.now();
    const dur = 900 + Math.min(target, 400);
    const step = (now) => {
      const k = Math.min(1, (now - start) / dur);
      el.textContent = String(Math.round(target * (1 - (1 - k) ** 3)));
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
    return true;
  };
  // The number may still be on its way from the database.
  if (!run()) {
    const mo = new MutationObserver(() => { if (run()) mo.disconnect(); });
    mo.observe(el, { childList: true, characterData: true, subtree: true });
  }
}

// ---- How it works: a route that fills as you scroll ---------------------------

function howRoute() {
  const how = document.querySelector('.how');
  const steps = [...document.querySelectorAll('.steps li')];
  if (!how || !steps.length) return;
  const route = h('div', { class: 'route', 'aria-hidden': 'true' }, h('i', { class: 'route-fill' }), h('i', { class: 'route-token' }));
  document.querySelector('.steps')?.before(route);
  let ticking = false;
  const scene = () => {
    ticking = false;
    const r = how.getBoundingClientRect();
    // 0 when the section's top reaches the lower third of the screen, 1 when its bottom passes the middle.
    const p = Math.max(0, Math.min(1, (innerHeight * 0.75 - r.top) / (r.height * 0.85)));
    prop(how, '--p', p.toFixed(3));
    steps.forEach((li, i) => li.classList.toggle('lit', p >= (i + 0.35) / steps.length));
  };
  addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(scene); } }, { passive: true });
  addEventListener('resize', scene);
  scene();
}

// ---- Footer ---------------------------------------------------------------------

function bigWord() {
  const footer = document.querySelector('.footer');
  if (!footer) return;
  footer.append(h('div', { class: 'word', 'aria-hidden': 'true' }, 'ALMASU'));
}

// ---- Page transition ------------------------------------------------------------

/** A wave covers the page on the way to the listings or the catalog. */
function wave() {
  const w = h('div', { class: 'wave', 'aria-hidden': 'true' });
  document.body.append(w);
  document.addEventListener('click', (e) => {
    const a = /** @type {HTMLElement} */ (e.target).closest?.('a[href]');
    if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const href = a.getAttribute('href') ?? '';
    if (a.target === '_blank' || !/^(listings|catalog)\.html/.test(href)) return;
    e.preventDefault();
    w.classList.add('go');
    setTimeout(() => { location.href = /** @type {HTMLAnchorElement} */ (a).href; }, 560);
  });
  // Coming back with the Back button shows the page, not the wave.
  addEventListener('pageshow', () => w.classList.remove('go'));
}

// ---- Housekeeping -----------------------------------------------------------------

/** Animations off screen stand still, so scrolling stays smooth on phones. */
function pauseOffscreen() {
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) e.target.classList.toggle('off', !e.isIntersecting);
  }, { rootMargin: '120px 0px' });
  document.querySelectorAll('.landing-plate, .strip, .footer').forEach((el) => io.observe(el));
}

/** Small seeded random generator (mulberry32). */
function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}
