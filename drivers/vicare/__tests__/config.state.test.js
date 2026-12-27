/* eslint-env jest */

'use strict';

// config/state.js: heating now, the operating state and the status text, from reported values.

const { PATHS } = require('../config');
const {
  heatingRodActive, heatingNow, operatingState, statusText, formatNumber, HOT_WATER_CHARGING, STATES, HEAT_OUTPUT_VALID,
} = require('../config/state');
const { featureReader: reader } = require('../../../test/helpers/featureReader');
const { APP_LANGUAGES } = require('../../../test/helpers/languages');

const compressor = (active, phase) => ({ [PATHS.COMPRESSOR]: { active: { value: active }, phase: { value: phase } } });
const charging = (active) => ({ [HOT_WATER_CHARGING]: { active: { value: active } } });
const burner = (active) => ({ [PATHS.BURNER]: { active: { value: active } } });
const heatingRodAvailable = (active) => ({ [PATHS.HEATING_ROD]: { active: { value: active } } });
const heatingRodStatus = (overall) => ({ [PATHS.HEATING_ROD_STATUS]: { overall: { value: overall } } });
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

describe('the heating rod', () => {
  const byRuntime = (heatingRodRuns) => ({ heatingRodRuns });

  test('runs as its status says, else by its runtime; an available rod alone is unknown', () => {
    for (const available of [{}, heatingRodAvailable(true), heatingRodAvailable(false)]) {
      expect(heatingRodActive(reader({ ...available, ...heatingRodStatus(false) }), byRuntime(true))).toBe(false);
      expect(heatingRodActive(reader({ ...available, ...heatingRodStatus(true) }), byRuntime(false))).toBe(true);
    }
    const runtimes = [true, false, null, undefined];
    expect(runtimes.map((runs) => heatingRodActive(reader({}), byRuntime(runs)))).toEqual([true, false, null, undefined]);
    expect(runtimes.map((runs) => heatingRodActive(reader(heatingRodAvailable(true)), byRuntime(runs)))).toEqual([true, false, null, null]);
    // No rod available: none that runs
    expect(runtimes.map((runs) => heatingRodActive(reader(heatingRodAvailable(false)), byRuntime(runs)))).toEqual([false, false, false, false]);
    expect(heatingRodActive(reader({}))).toBeUndefined();
  });

  test('an available rod is not heating: the compressor alone decides', () => {
    const hotWater = { [PATHS.HOT_WATER_TEMP]: { value: { value: 58 } } };
    const context = { language: 'en', ...readings({}) };
    const show = (features) => [heatingNow(reader(features), context), operatingState(reader(features), context), statusText(reader(features), context)];
    for (const [active, phase] of [[false, 'ready'], [false, 'off'], [true, 'off'], [true, 'pause']]) {
      const features = { ...compressor(active, phase), ...heatingRodAvailable(true), ...hotWater };
      expect(show(features)).toEqual([false, 'standby', 'Standby · hot water 58 °C']);
    }
    const running = { ...compressor(true, 'ready'), ...heatingRodAvailable(true), ...hotWater };
    expect(show(running)).toEqual([true, 'heating', 'Heating · hot water 58 °C']);
  });

  test('with nothing but an available rod, what the device does is unknown; without a rod nothing heats', () => {
    const states = (features, context = {}) => [heatingNow, operatingState, statusText].map((derive) => derive(reader(features), { language: 'en', ...context }));
    expect(states(heatingRodAvailable(true))).toEqual([null, null, null]);
    expect(states(heatingRodAvailable(true), byRuntime(true))).toEqual([true, 'heating', 'Heating · heating rod']);
    expect(states(heatingRodAvailable(true), byRuntime(false))).toEqual([null, null, null]);
    expect(states(heatingRodAvailable(false))).toEqual([false, 'standby', 'Standby']);
  });

  test.each([
    ['by its status', heatingRodStatus(true), undefined],
    ['by its status, and available', { ...heatingRodStatus(true), ...heatingRodAvailable(true) }, undefined],
    ['by its runtime', {}, true],
    ['by its runtime, and available', heatingRodAvailable(true), true],
  ])('running (%s): heating, or hot water while it is charged', (_, reported, runs) => {
    const off = { ...compressor(false, 'off'), ...reported };
    const context = { language: 'en', ...byRuntime(runs), ...readings({}) };
    const hotWater = { [PATHS.HOT_WATER_TEMP]: { value: { value: 58 } } };
    expect(heatingNow(reader(off), context)).toBe(true);
    expect(operatingState(reader({ ...off, ...charging(true) }), context)).toBe('hotWater');
    expect(statusText(reader({ ...off, ...charging(true), ...hotWater }), context)).toBe('Hot water · heating rod · 58 °C');
    expect(operatingState(reader({ ...off, ...charging(false) }), context)).toBe('heating');
    expect(statusText(reader({ ...off, ...charging(false), ...hotWater }), context)).toBe('Heating · heating rod · hot water 58 °C');
    expect(operatingState(reader(off), context)).toBe('heating');
  });

  test('a runtime that shows no running rod is not enough to say that nothing heats', () => {
    for (const runs of [false, null, undefined]) {
      expect(heatingNow(reader({}), byRuntime(runs))).toBeUndefined();
      expect(operatingState(reader({}), byRuntime(runs))).toBeUndefined();
      expect(heatingNow(reader(compressor(false, 'off')), byRuntime(runs))).toBe(false);
    }
  });

  test('a heat pump that charges hot water heats, also with nothing known to run', () => {
    for (const [phase, runs] of [['pause', undefined], ['off', false], ['off', null]]) {
      const features = { ...compressor(false, phase), ...charging(true), [PATHS.HOT_WATER_TEMP]: { value: { value: 58 } } };
      const context = { language: 'en', ...byRuntime(runs), ...readings({}) };
      expect(operatingState(reader(features), context)).toBe('hotWater');
      expect(statusText(reader(features), context)).toBe('Hot water · 58 °C');
      expect(heatingNow(reader(features), context)).toBe(true);
    }
    const notCharging = reader({ ...compressor(false, 'off'), ...charging(false) });
    expect([operatingState(notCharging), heatingNow(notCharging)]).toEqual(['standby', false]);
  });

  test('a boiler, or a heat pump with a burner, whose pump runs on after a charge is on standby', () => {
    for (const parts of [burner(false), { ...compressor(false, 'off'), ...burner(false) }, { [PATHS.FUEL_CELL_PHASE]: { value: { value: 'standby' } } }]) {
      const features = reader({ ...parts, ...charging(true) });
      expect([operatingState(features), heatingNow(features)]).toEqual(['standby', false]);
    }
  });

  test('defrost and cooling go before hot water and the heating rod', () => {
    for (const [active, phase, state] of [[true, 'defrost', 'defrost'], [false, 'passive-defrost', 'defrost'], [true, 'cooling', 'cooling']]) {
      const features = { ...compressor(active, phase), ...charging(true) };
      expect([operatingState(reader(features)), heatingNow(reader(features))]).toEqual([state, false]);
      expect([operatingState(reader(features), byRuntime(true)), heatingNow(reader(features), byRuntime(true))]).toEqual([state, true]);
    }
  });
});

describe('the heat output', () => {
  const NOW = Date.parse('2026-12-26T12:00:00Z');
  const heatOutput = (value) => ({ [PATHS.HEAT_OUTPUT]: { value: { value } } });
  const reportedBefore = (age) => ({
    language: 'en', now: NOW, reportedAt: () => (age === undefined ? undefined : NOW - age), ...readings({}),
  });
  const show = (features, context = reportedBefore(0)) => [heatingNow, operatingState, statusText].map((derive) => derive(reader(features), context));
  const STANDBY = [false, 'standby', 'Standby'];

  test('above 0 counts as heating, whatever the compressor shows', () => {
    for (const [active, phase] of [[true, 'off'], [true, 'pause'], [false, 'off'], [false, 'ready']]) {
      expect(show({ ...compressor(active, phase), ...heatOutput(1.478) })).toEqual([true, 'heating', 'Heating']);
      expect(show({ ...compressor(active, phase), ...heatOutput(1.478), ...charging(true) })).toEqual([true, 'hotWater', 'Hot water']);
      expect(show({ ...compressor(active, phase), ...heatOutput(1.478), ...charging(false) })).toEqual([true, 'heating', 'Heating']);
    }
    expect(show({ ...heatingRodAvailable(true), ...heatOutput(1.478) })).toEqual([true, 'heating', 'Heating']);
  });

  test('0, missing or not a number changes nothing', () => {
    const devices = [
      compressor(false, 'off'), compressor(true, 'off'), compressor(true, 'ready'), burner(true), burner(false),
      { ...compressor(false, 'off'), ...heatingRodStatus(true) }, { ...compressor(false, 'off'), ...charging(true) },
      { [PATHS.FUEL_CELL_PHASE]: { value: { value: 'generation' } } }, heatingRodAvailable(true), compressor(true, 'defrost'),
    ];
    for (const features of devices) {
      for (const value of [0, null, undefined, '1.5']) expect(show({ ...features, ...heatOutput(value) })).toEqual(show(features));
    }
  });

  test('defrost and cooling go first', () => {
    for (const phase of ['defrost', 'preparing-defrost', 'passive-defrost']) {
      expect(show({ ...compressor(true, phase), ...heatOutput(2) })).toEqual([false, 'defrost', 'Defrost']);
    }
    expect(show({ ...compressor(true, 'cooling'), ...heatOutput(2) })).toEqual([false, 'cooling', 'Cooling']);
  });

  test('an old one does not count, and turns off nothing that is known to run', () => {
    const producing = { ...compressor(true, 'off'), ...heatOutput(1.478) };
    expect(show(producing, reportedBefore(HEAT_OUTPUT_VALID))).toEqual([true, 'heating', 'Heating']);
    expect(show(producing, reportedBefore(HEAT_OUTPUT_VALID + 1))).toEqual(STANDBY);
    expect(show({ ...compressor(true, 'ready'), ...heatOutput(1.478) }, reportedBefore(HEAT_OUTPUT_VALID + 1))).toEqual([true, 'heating', 'Heating']);
    // Clocks can differ, and a timestamp can be missing
    expect(show(producing, reportedBefore(-HEAT_OUTPUT_VALID * 2))).toEqual([true, 'heating', 'Heating']);
    expect(show(producing, reportedBefore(undefined))).toEqual([true, 'heating', 'Heating']);
  });

  test('a device that reports nothing else about what it does gets no state from it', () => {
    for (const value of [0, 1.478]) expect(show(heatOutput(value))).toEqual([undefined, undefined, undefined]);
  });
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
      rod: readings.get('measure_heatingrod_active').value,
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

  // The heat pumps that report an available heating rod, with what their compressor does. The valve
  // of the Vitocal 252-A is on hot water
  test.each([
    ['Vitocal222S', true, 'ready', 'heating', 'Heating · hot water 50.9 °C'],
    ['Vitocal250A', false, 'ready', 'standby', 'Standby · hot water 46.8 °C'],
    ['Vitocal250A_NoiseReduction', true, 'ready', 'heating', 'Heating · hot water 48.3 °C'],
    ['Vitocal250A_TwoCircuits', false, 'ready', 'standby', 'Standby · hot water 54.8 °C'],
    ['Vitocal252A', true, 'ready', 'hotWater', 'Hot water · 35.6 °C'],
  ])('%s with an available heating rod: only the compressor (active %s, %s) counts', (name, active, phase, state, text) => {
    const { feature, ...shown } = states(`pyvicare/${name}`);
    expect(feature(PATHS.HEATING_ROD).properties.active.value).toBe(true);
    expect(feature(PATHS.COMPRESSOR).properties).toMatchObject({ active: { value: active }, phase: { value: phase } });
    expect(shown).toEqual({
      state, heating: active, text, rod: null,
    });
  });

  test('a compressor that is on but whose phase is off, with an available heating rod: standby', () => {
    const phaseOff = (data) => {
      data.find((entry) => entry.feature === PATHS.COMPRESSOR).properties.phase.value = 'off';
    };
    expect(states('pyvicare/Vitocal250A', both(setActive(PATHS.COMPRESSOR, true), phaseOff))).toMatchObject({
      state: 'standby', heating: false, text: 'Standby · hot water 46.8 °C', rod: null,
    });
  });

  test('a heat pump without a heating rod: no rod that runs', () => {
    expect(states('pyvicare/Vitocal262A_T2H-R290')).toMatchObject({ state: 'standby', heating: false, rod: false });
  });

  test('a heat pump is unchanged by a one-time charge', () => {
    for (const name of ['vitocal_222', 'pyvicare/Vitocal250A']) {
      const before = states(name, setActive(ONE_TIME_CHARGE, false));
      const after = states(name, setActive(ONE_TIME_CHARGE, true));
      expect([name, after.state, after.heating]).toEqual([name, before.state, before.heating]);
    }
  });
});
