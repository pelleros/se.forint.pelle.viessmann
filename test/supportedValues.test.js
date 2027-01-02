/* eslint-env jest */

'use strict';

// docs/SUPPORTED-VALUES.md is generated from the capability matrices and must be up to date, and
// it shows only names users see: no capability ids and no Viessmann feature names.

const fs = require('fs');
const path = require('path');
const { render, modelName, OUTPUT } = require('../scripts/supportedValues');
const matrix = require('../drivers/vicare/__tests__/capabilityMatrix.json');
const extraMatrix = require('../drivers/vicare/__tests__/extraDevicesMatrix.json');

const page = render(matrix, extraMatrix);

test('the page is up to date (regenerate it with `npm run values`)', () => {
  expect(fs.readFileSync(OUTPUT, 'utf8')).toBe(page);
});

test('the page shows no capability ids or Viessmann feature names', () => {
  expect(page).not.toMatch(/\b(measure|meter|battery|target|thermostat|alarm|button)_\w+/);
  expect(page).not.toMatch(/\b(heating|dhw|fuelCell|device)\.[a-z]/);
});

test('every model that gets values is listed once, under a readable name', () => {
  const headings = [...page.matchAll(/^### (.+)$/gm)].map((match) => match[1]);
  expect(new Set(headings).size).toBe(headings.length);
  expect(headings.length).toBeGreaterThan(40);
  for (const heading of headings) expect(heading).not.toMatch(/_|pyvicare/i);
});

test.each([
  ['pyvicare/Vitocal250A_TwoCircuits', 'Vitocal 250-A (two heating circuits)'],
  ['pyvicare/Vitocal200S-with-Vitovent300W', 'Vitocal 200-S with Vitovent 300-W'],
  ['pyvicare/Vitoladens300-C_J3RA', 'Vitoladens 300-C (J3RA)'],
  ['pyvicare/VitolaUniferral', 'Vitola Uniferral'],
  ['pyvicare/Vitodens200W_2', 'Vitodens 200-W'],
  ['vitodens_200_e3', 'Vitodens 200 (E3)'],
])('%s is called %s', (key, name) => {
  expect(modelName(key)).toBe(name);
});

test('a second system of the same model gets its own name', () => {
  expect(page).toContain('### Vitodens 200 (E3, second system)');
  expect(page).toContain('### Vitocal 222 (second system)');
});

test('only heating systems are listed as models, without the maintenance actions of their settings', () => {
  const headings = [...page.matchAll(/^### (.+)$/gm)].map((match) => match[1]);
  for (const heading of headings) expect(heading).not.toMatch(/Vitocharge|Vitoconnect|Vitopure|Room Control|zigbee/);
  expect(page).not.toMatch(/^- (Sort values|Refresh .*)$/m);
});

test('the home battery and its solar panels are listed with the titles Homey shows', () => {
  expect(page).toContain('Battery, Battery charging state, Power, Charged energy, Discharged energy.');
  expect(page).toContain('The solar panels connected to it are another: Power, Energy.');
});

test('the output path is in docs/', () => {
  expect(path.relative(path.join(__dirname, '..'), OUTPUT)).toBe('docs/SUPPORTED-VALUES.md');
});
