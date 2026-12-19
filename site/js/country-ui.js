// The country button in the top bar and the "Where are you?" dialog, which opens
// by itself on the first visit. Also hides the STEMShop partner outside Kazakhstan.
import { COUNTRIES, chosenCountry, country, hasShop, setCountry } from './country.js';
import { h } from './dom.js';
import { config } from './config.js';
import { t } from './i18n.js';

export function mountCountry() {
  // Only Thailand posts on the website (Google sign-in); Kazakhstan posts through the bot.
  if (!COUNTRIES[country].web) {
    for (const a of document.querySelectorAll('a.nav-post')) {
      a.setAttribute('href', `https://t.me/${config.botUsername}`);
      a.setAttribute('rel', 'noopener');
    }
  }
  if (!hasShop) for (const el of document.querySelectorAll('.partner-band, .partner')) /** @type {HTMLElement} */ (el).hidden = true;
  // Blocks for one country only, such as the Thai co-founders on the landing page.
  for (const el of document.querySelectorAll('[data-country]')) /** @type {HTMLElement} */ (el).hidden = /** @type {HTMLElement} */ (el).dataset.country !== country;
  // Outside Kazakhstan the footer credits three teams, so Quattuor's own mark steps aside.
  if (country !== 'KZ') for (const el of document.querySelectorAll('.quattuor-mark, .footer-mascot')) /** @type {HTMLElement} */ (el).hidden = true;

  const options = Object.entries(COUNTRIES).map(([code, c]) => {
    const btn = h('button', { type: 'button', class: 'country-option', 'aria-pressed': String(chosenCountry === code) },
      h('span', { class: 'country-flag', 'aria-hidden': 'true' }, c.flag),
      h('span', { class: 'country-name' }, t(`country.${code}`)),
      h('span', { class: 'country-meta' }, `${c.currency} · ${c.langs.map((l) => l.toUpperCase()).join(' / ')}`));
    btn.addEventListener('click', () => {
      if (code === chosenCountry) dialog.close();
      else setCountry(code);
    });
    return btn;
  });
  const close = chosenCountry
    ? h('button', { type: 'button', class: 'country-close', 'aria-label': t('country.close') }, '×')
    : null;
  const dialog = h('dialog', { class: 'country-picker', 'aria-labelledby': 'country-pick-title' },
    close,
    h('div', { class: 'country-inner' },
      h('img', { class: 'country-mascot', src: 'assets/switch/wave-128.webp', alt: '', width: '96', height: '118' }),
      h('div', { class: 'country-brand' },
        h('img', { src: 'assets/logo-mark.png', alt: '', width: '44', height: '44' }), 'ALMASU'),
      // Focus starts on the question, so neither country looks preselected.
      h('h2', { id: 'country-pick-title', tabindex: '-1', autofocus: true }, t('country.pick')),
      h('p', { class: 'country-pick-sub' }, t('country.pickSub')),
      h('div', { class: 'country-options' }, ...options)),
  );
  close?.addEventListener('click', () => dialog.close());
  // The first time there is no way around the question: it decides what the page shows.
  dialog.addEventListener('cancel', (e) => { if (!chosenCountry) e.preventDefault(); });
  document.body.append(dialog);

  for (const bar of document.querySelectorAll('.topbar')) {
    const btn = h('button', { type: 'button', class: 'country-btn', title: t('country.switch'), 'aria-label': `${t('country.switch')}: ${t(`country.${country}`)}` },
      h('span', { 'aria-hidden': 'true' }, COUNTRIES[country].flag), h('span', { class: 'country-code', 'aria-hidden': 'true' }, ` ${country}`));
    btn.addEventListener('click', () => dialog.showModal());
    const langs = bar.querySelector('.lang-switch');
    if (langs) langs.before(btn);
    else bar.append(btn);
  }

  if (!chosenCountry) dialog.showModal();
}
