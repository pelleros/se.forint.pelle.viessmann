/* eslint-env jest */

'use strict';

// Every translated text ({ en: ..., de: ..., ... }) that users can see is in every app language:
// the app and capability definitions, the driver and Flow card compose files, the config modules
// and what devices get (the capability matrices, which also hold the extra devices' options).
// The locale files are checked by locales.test.js. Token examples and placeholders that are a
// sample value (an id, a number, a code) stay English only.

const fs = require('fs');
const path = require('path');
const { APP_LANGUAGES } = require('./helpers/languages');

const ROOT = path.join(__dirname, '..');
const readJson = (file) => JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));

const isTranslated = (value) => value && typeof value === 'object' && !Array.isArray(value)
  && typeof value.en === 'string' && Object.keys(value).every((key) => /^[a-z]{2}$/.test(key));

// [where, text] for every translated text in a value
function translatedTexts(value, where) {
  if (isTranslated(value)) return [[where, value]];
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, child]) => translatedTexts(child, `${where}.${key}`));
}

const isSampleValue = (where, text) => /\.example$/.test(where)
  || (/\.placeholder$/.test(where) && Object.keys(text).length === 1);

// Folders and JSON files only, so that files such as macOS's .DS_Store don't count
const driverIds = fs.readdirSync(path.join(ROOT, 'drivers'), { withFileTypes: true })
  .filter((entry) => entry.isDirectory()).map((entry) => entry.name);
const jsonFilesIn = (dir) => fs.readdirSync(path.join(ROOT, dir)).filter((file) => file.endsWith('.json'));

const JSON_SOURCES = [
  '.homeycompose/app.json',
  ...jsonFilesIn('.homeycompose/capabilities').map((file) => `.homeycompose/capabilities/${file}`),
  ...driverIds.map((driver) => `drivers/${driver}/driver.compose.json`),
  'drivers/vicare/driver.flow.compose.json',
  'drivers/vicare/__tests__/capabilityMatrix.json',
  'drivers/vicare/__tests__/extraDevicesMatrix.json',
];
const CONFIG_DIR = path.join(ROOT, 'drivers/vicare/config');
const CONFIG_MODULES = fs.readdirSync(CONFIG_DIR).filter((file) => file.endsWith('.js'));

test('the app languages are the ones with a locale file', () => {
  const locales = jsonFilesIn('locales').map((file) => path.basename(file, '.json')).sort();
  expect(locales).toEqual(APP_LANGUAGES);
});

describe.each([
  ...JSON_SOURCES.map((file) => [file, () => readJson(file)]),
  // eslint-disable-next-line global-require, import/no-dynamic-require
  ...CONFIG_MODULES.map((file) => [`drivers/vicare/config/${file}`, () => require(path.join(CONFIG_DIR, file))]),
])('%s', (file, load) => {
  const texts = translatedTexts(load(), file).filter(([where, text]) => !isSampleValue(where, text));

  test('has translated texts', () => {
    // Guards the walk itself: a source without texts would pass the checks below trivially
    if (!/config\/(types|order)\.js$/.test(file)) expect(texts.length).toBeGreaterThan(0);
  });

  test('every text is in every app language and none is empty', () => {
    const incomplete = texts
      .filter(([, text]) => Object.keys(text).sort().join() !== APP_LANGUAGES.join()
        || Object.values(text).some((value) => typeof value !== 'string' || value.trim() === ''))
      .map(([where, text]) => `${where}: ${Object.keys(text).sort().join()}`);
    expect(incomplete).toEqual([]);
  });
});

test('the App Store description has a README in every app language', () => {
  for (const language of APP_LANGUAGES) {
    const file = language === 'en' ? 'README.txt' : `README.${language}.txt`;
    expect({ file, exists: fs.existsSync(path.join(ROOT, file)) }).toEqual({ file, exists: true });
  }
});
