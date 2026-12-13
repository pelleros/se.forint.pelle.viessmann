/* eslint-env jest */

'use strict';

// The capability matrix golden file (capabilityMatrix.json): what a newly paired device gets
// for every fixture in test/fixtures/ (capabilities, options and Flow cards). Any change to it
// fails here until the file is regenerated with `npm run matrix`, so every pull request shows
// its effect on each installation type as a diff of that file.

const fs = require('fs');

// eslint-disable-next-line global-require
jest.mock('homey-oauth2app', () => require('../../../test/helpers/fakeHomeyOAuth2App'));

const {
  MATRIX_FILE, buildMatrix, formatMatrix, matchesFilter, optionDifferences, sharedTitles,
} = require('../../../test/helpers/capabilityMatrix');
const registry = require('./registry.json');

const UPDATE = process.env.UPDATE_CAPABILITY_MATRIX === '1';

let matrix;
beforeAll(async () => {
  matrix = await buildMatrix();
});

test('the capability matrix is up to date (regenerate it with `npm run matrix`)', () => {
  const text = formatMatrix(matrix);
  if (UPDATE) fs.writeFileSync(MATRIX_FILE, text);
  const golden = fs.existsSync(MATRIX_FILE) ? fs.readFileSync(MATRIX_FILE, 'utf8') : '';
  // Compared as parsed JSON first, for a readable diff of what changed
  expect(JSON.parse(text)).toEqual(golden ? JSON.parse(golden) : {});
  expect(text).toBe(golden);
});

test('the matrix covers every fixture, and every device gets only registered capabilities', () => {
  const devices = Object.entries(matrix.devices);
  expect(devices.length).toBeGreaterThan(50);
  for (const [, entry] of devices) {
    for (const capability of entry.capabilities) expect(registry.capabilities).toContain(capability);
  }
});

// A capability's values on a device: its own where they differ from the configured ones
const valuesOn = (entry, capability) => (entry.options[capability] && 'values' in entry.options[capability]
  ? entry.options[capability].values
  : matrix.configuredOptions[capability]?.values);

test('no device shows two values of a capability with the same title, in any language', () => {
  const shownTwice = Object.entries(matrix.devices).flatMap(([name, entry]) => entry.capabilities
    .filter((capability) => sharedTitles(valuesOn(entry, capability)).length > 0)
    .map((capability) => `${name} ${capability}: ${sharedTitles(valuesOn(entry, capability)).join(', ')}`));
  expect(shownTwice).toEqual([]);
});

test('shared titles are found in every language', () => {
  const value = (id, en, sv) => ({ id, title: { en, sv } });
  expect(sharedTitles([value('eco', 'Eco', 'Spardrift'), value('comfort', 'Comfort', 'Komfortdrift')])).toEqual([]);
  expect(sharedTitles([value('eco', 'Eco', 'Spardrift'), value('efficient', 'Eco', 'Spardrift')])).toEqual(['en: Eco', 'sv: Spardrift']);
  expect(sharedTitles([value('a', 'A', 'Lika'), value('b', 'B', 'Lika')])).toEqual(['sv: Lika']);
  expect(sharedTitles(undefined)).toEqual([]);
});

test('heat pumps show their hot water modes as the ViCare app names them, with the same ids', () => {
  const heatPumps = Object.values(matrix.devices)
    .map((entry) => valuesOn(entry, 'thermostat_mode.hotWater'))
    .filter((values) => values?.some((mode) => mode.id === 'efficientWithMinComfort'));
  expect(heatPumps.length).toBeGreaterThan(5);
  for (const values of heatPumps) {
    const titles = Object.fromEntries(values.map((mode) => [mode.id, mode.title]));
    expect(titles.efficientWithMinComfort).toEqual(matrix.configuredOptions['thermostat_mode.hotWater'].values.find((mode) => mode.id === 'comfort').title);
    if (titles.efficient) expect(titles.efficient).toEqual(matrix.configuredOptions['thermostat_mode.hotWater'].values.find((mode) => mode.id === 'eco').title);
  }
});

test('$filter matching follows Homey: any of the values, all of the keys', () => {
  expect(matchesFilter(undefined, [])).toBe(true);
  expect(matchesFilter('capabilities=a', ['a', 'b'])).toBe(true);
  expect(matchesFilter('capabilities=c|b', ['a', 'b'])).toBe(true);
  expect(matchesFilter('capabilities=c', ['a', 'b'])).toBe(false);
  expect(() => matchesFilter('class=heater', [])).toThrow('Unsupported $filter key');
});

test('option differences list changed and missing keys only', () => {
  expect(optionDifferences({ a: 1, b: 2 }, { a: 1, b: 2 })).toBeUndefined();
  expect(optionDifferences({ a: 1, b: 3, c: 4 }, { a: 1, b: 2, d: 5 })).toEqual({ b: 3, c: 4, d: null });
});

// Boilers whose normal program sets the boiler's water temperature (no heating curve, no room
// sensor, limits up to 80–82 °C): no standard thermostat, and the heating set point stays shown
const WATER_SET_POINT_FIXTURES = ['pyvicare/Vitodens050W', 'pyvicare/Vitodens100W', 'pyvicare/Vitodens_100_BHC_0421'];

test('a boiler whose set point is the water temperature gets no standard thermostat', () => {
  for (const name of WATER_SET_POINT_FIXTURES) {
    const entry = matrix.devices[name];
    expect(entry).toBeDefined();
    expect(entry.capabilities).not.toContain('target_temperature');
    expect(entry.capabilities).toContain('target_temperature.heating');
    expect(entry.options['target_temperature.heating'].uiComponent).toBe('thermostat');
  }
});

test('every other device with a heating set point gets the standard thermostat, up to 37 °C', () => {
  const others = Object.entries(matrix.devices)
    .filter(([name, entry]) => !WATER_SET_POINT_FIXTURES.includes(name) && entry.capabilities.includes('target_temperature.heating'));
  expect(others.length).toBeGreaterThan(30);
  for (const [, entry] of others) {
    expect(entry.capabilities).toContain('target_temperature');
    const max = entry.options.target_temperature?.max ?? matrix.configuredOptions.target_temperature.max;
    expect(max).toBeLessThanOrEqual(37);
    expect(entry.options['target_temperature.heating']?.uiComponent).toBeNull();
  }
});
