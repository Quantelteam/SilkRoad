import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COUNTRIES, country, normalizeCountry } from '../site/js/country.js';

test('country codes are normalized, anything else is refused', () => {
  assert.equal(normalizeCountry('th'), 'TH');
  assert.equal(normalizeCountry(' KZ '), 'KZ');
  assert.equal(normalizeCountry('US'), null);
  assert.equal(normalizeCountry(undefined), null);
});

test('outside a browser the site shows Kazakhstan, with Thailand in baht, in Thai and English', () => {
  assert.equal(country, 'KZ');
  assert.equal(COUNTRIES.TH.currency, '฿');
  assert.deepEqual(COUNTRIES.TH.langs, ['th', 'en']);
  assert.equal(COUNTRIES.TH.web, true);
  assert.equal(COUNTRIES.TH.shop, false);
});
