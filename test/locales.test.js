/* eslint-env jest */

'use strict';

// Every text in locales/ exists in every app language, with the same placeholders, and no
// language has keys that English lacks.

const fs = require('fs');
const path = require('path');

const LOCALES_DIR = path.join(__dirname, '../locales');
const { APP_LANGUAGES } = require('./helpers/languages');
const { pollInterval } = require('../drivers/vicare/pollPlan');

const locales = Object.fromEntries(fs.readdirSync(LOCALES_DIR)
  .filter((file) => file.endsWith('.json'))
  .map((file) => [path.basename(file, '.json'), JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, file), 'utf8'))]));

// 'a.b.c' → text, for every text in a locale file
function flatten(object, prefix = '') {
  return Object.entries(object).flatMap(([key, value]) => (value && typeof value === 'object'
    ? flatten(value, `${prefix}${key}.`)
    : [[`${prefix}${key}`, value]]));
}

const placeholders = (text) => [...String(text).matchAll(/__(\w+)__/g)].map((match) => match[1]).sort();
const english = Object.fromEntries(flatten(locales.en));

test('there is a locale file for every app language, and only for them', () => {
  expect(Object.keys(locales).sort()).toEqual(APP_LANGUAGES);
});

describe.each(Object.keys(locales).filter((language) => language !== 'en'))('%s', (language) => {
  const texts = Object.fromEntries(flatten(locales[language]));

  test('has every key of the English file', () => {
    expect(Object.keys(english).filter((key) => !(key in texts))).toEqual([]);
  });

  test('has no key that the English file lacks', () => {
    expect(Object.keys(texts).filter((key) => !(key in english))).toEqual([]);
  });

  test('uses the same placeholders as English', () => {
    const different = Object.keys(english)
      .filter((key) => key in texts && placeholders(texts[key]).join() !== placeholders(english[key]).join());
    expect(different).toEqual([]);
  });
});

// Homey's __() has no plural forms, so a number of minutes that can be 1 goes through
// lib/errorMessages.js → tryAgainIn, which has a text of its own for one minute. Only texts whose
// number is never 1 may say "__minutes__ minutes"
test('only texts whose number of minutes is never 1 have a minutes placeholder', () => {
  const NEVER_ONE = [
    'errors.try_again_in_minutes', // tryAgainIn uses errors.try_again_in_one_minute for 1
    'settings.health.device', // a device's update interval: at least 2 minutes (pollPlan.js)
  ];
  const withMinutes = Object.keys(english).filter((key) => placeholders(english[key]).includes('minutes'));
  expect(withMinutes.sort()).toEqual(NEVER_ONE.sort());
  expect(pollInterval('1', 1)).toBeGreaterThanOrEqual(2 * 60 * 1000);
  expect(pollInterval('auto', 1)).toBeGreaterThanOrEqual(2 * 60 * 1000);
});

test('every text is a non-empty string', () => {
  for (const [language, locale] of Object.entries(locales)) {
    const empty = flatten(locale).filter(([, text]) => typeof text !== 'string' || text.trim() === '').map(([key]) => key);
    expect({ language, empty }).toEqual({ language, empty: [] });
  }
});

// The settings page and the pairing views name their texts by key (data-i18n="…", Homey.__("…")
// and their own helpers): every quoted "settings.…" or "pair.…" is such a key
test('every text the settings page and the pairing views use exists', () => {
  const views = [path.join(__dirname, '../settings/index.html'),
    ...fs.readdirSync(path.join(__dirname, '../drivers')).flatMap((driver) => {
      const dir = path.join(__dirname, '../drivers', driver, 'pair');
      return fs.existsSync(dir) ? fs.readdirSync(dir).filter((file) => file.endsWith('.html')).map((file) => path.join(dir, file)) : [];
    })];
  const keys = views.flatMap((file) => [...fs.readFileSync(file, 'utf8')
    .matchAll(/"((?:settings|pair)\.[a-z_.]+)"/g)].map((match) => match[1]));
  expect(keys.length).toBeGreaterThan(40);
  expect([...new Set(keys)].filter((key) => !(key in english))).toEqual([]);
});
