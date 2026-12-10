/* eslint-env jest */

'use strict';

// config/state.js: heating now, the operating state and the status text, from reported values.

const { PATHS } = require('../config');
const {
  heatingNow, operatingState, statusText, formatNumber, HOT_WATER_CHARGING, STATES,
} = require('../config/state');
const { featureReader: reader } = require('../../../test/helpers/featureReader');
const { APP_LANGUAGES } = require('../../../test/helpers/languages');

const compressor = (active, phase) => ({ [PATHS.COMPRESSOR]: { active: { value: active }, phase: { value: phase } } });
const charging = (active) => ({ [HOT_WATER_CHARGING]: { active: { value: active } } });
const readings = (values) => ({ readings: new Map(Object.entries(values).map(([name, value]) => [name, { value }])) });

test('every state has a title in every app language', () => {
  for (const title of Object.values(STATES)) expect(Object.keys(title).sort()).toEqual(APP_LANGUAGES);
});

test('heating now follows a running compressor outside defrost and cooling, the burner and a generating fuel cell', () => {
  expect(heatingNow(reader(compressor(true, 'heating')))).toBe(true);
  expect(heatingNow(reader(compressor(true, 'ready')))).toBe(true);
  for (const phase of ['defrost', 'passive-defrost', 'preparing-defrost', 'cooling', 'pause', 'off']) {
    expect(heatingNow(reader(compressor(true, phase)))).toBe(false);
  }
  expect(heatingNow(reader(compressor(false, 'heating')))).toBe(false);
  expect(heatingNow(reader({ [PATHS.BURNER]: { active: { value: true } } }))).toBe(true);
  expect(heatingNow(reader({ [PATHS.BURNER]: { active: { value: false } }, [PATHS.FUEL_CELL_PHASE]: { value: { value: 'generation' } } }))).toBe(true);
  expect(heatingNow(reader({}))).toBeUndefined();
});

test('the operating state tells hot water, defrost, cooling and standby apart', () => {
  expect(operatingState(reader({ ...compressor(true, 'heating'), ...charging(true) }))).toBe('hotWater');
  expect(operatingState(reader({ ...compressor(true, 'heating'), ...charging(false) }))).toBe('heating');
  expect(operatingState(reader(compressor(true, 'heating')))).toBe('heating');
  expect(operatingState(reader(compressor(false, 'passive-defrost')))).toBe('defrost');
  expect(operatingState(reader(compressor(true, 'cooling')))).toBe('cooling');
  expect(operatingState(reader(compressor(false, 'pause')))).toBe('standby');
  expect(operatingState(reader({}))).toBeUndefined();
});

test('the status text is built from reported values only, in Homey\'s language', () => {
  const hotWater = { [PATHS.HOT_WATER_TEMP]: { value: { value: 47.46 } } };
  const running = { ...compressor(true, 'heating'), ...hotWater };
  expect(statusText(reader(running), { language: 'en', ...readings({ 'measure_compressor_number.compressorModulation': 55 }) }))
    .toBe('Heating · compressor 55 % · hot water 47.5 °C');
  expect(statusText(reader(running), { language: 'de', ...readings({ measure_holiday_active: true }) }))
    .toBe('Heizen · Warmwasser 47,5 °C · Urlaub');
  expect(statusText(reader({ ...running, ...charging(true) }), { language: 'fr' })).toBe('Eau chaude · 47,5 °C');
  expect(statusText(reader({ [PATHS.BURNER]: { active: { value: true } } }), { language: 'nl', ...readings({ 'measure_burner_number.burnerModulation': 30 }) }))
    .toBe('Verwarmen · brander 30 %');
  expect(statusText(reader({ [PATHS.FUEL_CELL_PHASE]: { value: { value: 'generation' } } }), { language: 'sv' })).toBe('Värmer · bränslecell');
  expect(statusText(reader({}), {})).toBeUndefined();
});

test('the status text is hidden from the device view, but kept as a value for Flow tags', () => {
  // eslint-disable-next-line global-require
  const definition = require('../../../.homeycompose/capabilities/measure_status_text.json');
  expect(definition).toEqual(expect.objectContaining({ uiComponent: null, getable: true, setable: false }));
  // eslint-disable-next-line global-require
  const { getCapabilityOptions } = require('../config');
  const options = getCapabilityOptions('measure_status_text');
  // The per-device options must not show it again or take its tag away
  expect(options).not.toHaveProperty('uiComponent');
  expect(options.preventTag).not.toBe(true);
});

test('numbers have at most one decimal, with a decimal comma where the language uses one', () => {
  expect([formatNumber(20, 'sv'), formatNumber(20.04, 'en'), formatNumber(20.25, 'de'), formatNumber(7.5, undefined)])
    .toEqual(['20', '20', '20,3', '7.5']);
});

describe('a one-time charge on a boiler that does not report charging', () => {
  // eslint-disable-next-line global-require
  const { featureMapper } = require('../featureMapper');
  // eslint-disable-next-line global-require
  const { findFixtureDevice } = require('../../../test/helpers/fixtureDevices');
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const ONE_TIME_CHARGE = PATHS.HOT_WATER_CHARGE;

  // The states of a fixture's response, changed by `change`, for a device that stored `stored`
  function states(name, change = () => {}, { stored } = {}) {
    const { features, identity } = findFixtureDevice(name);
    const response = clone(features);
    change(response.data);
    const feature = (path) => response.data.find((entry) => entry.feature === path);
    const readings = featureMapper.readValues(response, identity.roles, {
      language: 'en', features: stored ?? features.data.filter((entry) => entry.isEnabled).map((entry) => entry.feature),
    });
    return {
      state: readings.get('measure_operating_state').value,
      heating: readings.get('measure_heating_active').value,
      text: readings.get('measure_status_text').value,
      feature,
    };
  }
  const setActive = (path, active) => (data) => {
    data.find((entry) => entry.feature === path).properties.active.value = active;
  };
  const both = (...changes) => (data) => changes.forEach((change) => change(data));

  test('the fixture is a running boiler without charging, a one-time charge and a compressor', () => {
    const { feature } = states('pyvicare/Vitodens200W_B2HF');
    expect(feature(HOT_WATER_CHARGING)).toBeUndefined();
    expect(feature(PATHS.COMPRESSOR)).toBeUndefined();
    expect(feature(PATHS.BURNER).properties.active.value).toBe(true);
    expect(feature(ONE_TIME_CHARGE).properties.active.value).toBe(false);
  });

  test('no one-time charge: heating', () => {
    expect(states('pyvicare/Vitodens200W_B2HF')).toMatchObject({ state: 'heating', heating: true });
  });

  test('a running one-time charge: hot water, with the status text of hot water charging', () => {
    const { state, heating, text } = states('pyvicare/Vitodens200W_B2HF', setActive(ONE_TIME_CHARGE, true));
    expect(state).toBe('hotWater');
    expect(heating).toBe(true);
    expect(text).toMatch(/^Hot water/);
    expect(text).not.toMatch(/hot water \d/);
  });

  test('a one-time charge while the burner is off: not hot water', () => {
    const { state, heating } = states('pyvicare/Vitodens200W_B2HF', both(setActive(ONE_TIME_CHARGE, true), setActive(PATHS.BURNER, false)));
    expect(state).toBe('standby');
    expect(heating).toBe(false);
  });

  test('a device that reports charging decides by it alone, also when charging is missing from one response', () => {
    const withCharging = (data) => data.push({
      feature: HOT_WATER_CHARGING, isEnabled: true, properties: { active: { type: 'boolean', value: false } }, commands: {},
    });
    expect(states('pyvicare/Vitodens200W_B2HF', both(withCharging, setActive(ONE_TIME_CHARGE, true))).state).toBe('heating');
    const { features } = findFixtureDevice('pyvicare/Vitodens200W_B2HF');
    const stored = [...features.data.filter((entry) => entry.isEnabled).map((entry) => entry.feature), HOT_WATER_CHARGING];
    expect(states('pyvicare/Vitodens200W_B2HF', setActive(ONE_TIME_CHARGE, true), { stored }).state).toBe('heating');
  });

  test('a heat pump is unchanged by a one-time charge', () => {
    for (const name of ['vitocal_222', 'pyvicare/Vitocal250A']) {
      const before = states(name, setActive(ONE_TIME_CHARGE, false));
      const after = states(name, setActive(ONE_TIME_CHARGE, true));
      expect([name, after.state, after.heating]).toEqual([name, before.state, before.heating]);
    }
  });
});
