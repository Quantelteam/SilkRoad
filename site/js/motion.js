// Landing-page motion: blocks rise into view, the stats count up, a dimension line
// runs through "How it works" as you scroll, and a strip lists the brands and cities.
// Without JavaScript, or with "reduce motion" on, the page is the same page, standing still.
import { h } from './dom.js';
import { country } from './country.js';

const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
// navigator.deviceMemory is Chromium-only; elsewhere only the core count is known.

const CITIES = {
  KZ: ['Almaty', 'Astana', 'Shymkent', 'Karaganda', 'Aktobe', 'Pavlodar'],
  TH: ['Bangkok', 'Chiang Mai', 'Khon Kaen', 'Samut Prakan', 'Chiang Rai', 'Surat Thani'],
};
const STRIP = [
  'goBILDA', 'REV Robotics', 'LEGO SPIKE', 'Studica', 'Yellow Jacket', 'Control Hub',
  'Viper-Slide', 'Axon', ...(CITIES[country] ?? CITIES.KZ),
];

/** Sets a CSS custom property. CSSOM writes are allowed by the strict CSP; style attributes are not. */
function prop(el, name, value) {
  el.style.setProperty(name, String(value));
}

export function initLandingMotion() {
  if (reduce) return;
  document.documentElement.classList.add('motion');
  strip();
  reveal();
  howRoute();
  pauseOffscreen();
}

// ---- Running strip ---------------------------------------------------------

function strip() {
  const anchor = document.querySelector('.stats');
  if (!anchor) return;
  const group = () => STRIP.map((w) => h('span', null, w, h('i', { class: 'strip-sep' }, '/')));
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
  const route = h('div', { class: 'route', 'aria-hidden': 'true' }, h('i', { class: 'route-fill' }));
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

// ---- Housekeeping -----------------------------------------------------------------

/** Animations off screen stand still, so scrolling stays smooth on phones. */
function pauseOffscreen() {
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) e.target.classList.toggle('off', !e.isIntersecting);
  }, { rootMargin: '120px 0px' });
  document.querySelectorAll('.strip').forEach((el) => io.observe(el));
}
