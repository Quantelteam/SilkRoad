// The country button in the top bar and the "Where are you?" dialog, which opens
// by itself on the first visit. Also hides the STEMShop partner outside Kazakhstan.
import { COUNTRIES, chosenCountry, country, hasShop, setCountry } from './country.js';
import { h } from './dom.js';
import { t } from './i18n.js';

export function mountCountry() {
  if (!hasShop) for (const el of document.querySelectorAll('.partner-band, .partner')) /** @type {HTMLElement} */ (el).hidden = true;

  const dialog = h('dialog', { class: 'country-picker', 'aria-labelledby': 'country-pick-title' },
    h('h2', { id: 'country-pick-title' }, t('country.pick')),
    h('p', { class: 'country-pick-sub' }, t('country.pickSub')),
    h('div', { class: 'country-options' },
      ...Object.entries(COUNTRIES).map(([code, c]) => {
        const btn = h('button', { type: 'button', class: 'country-option', 'aria-pressed': String(chosenCountry === code) },
          h('span', { class: 'country-flag', 'aria-hidden': 'true' }, c.flag), t(`country.${code}`));
        btn.addEventListener('click', () => {
          if (code === chosenCountry) dialog.close();
          else setCountry(code);
        });
        return btn;
      })),
  );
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
