/* eslint-env jest */

'use strict';

// Heat pumps that do not report hot water charging: their valve says that the heat is for hot
// water, or they have nothing else to heat. Only the operating state and the status text follow
// from it, never heating now.

// eslint-disable-next-line global-require
jest.mock('homey-oauth2app', () => require('../../../test/helpers/fakeHomeyOAuth2App'));

const { PATHS } = require('../config');
const { heatingNow, operatingState, statusText } = require('../config/state');
const { featureMapper } = require('../featureMapper');
const { heatsOnlyHotWater, isOutdoorUnit } = require('../heatPumpParts');
const { polledFixtureDevice, recordTriggers } = require('../../../test/helpers/polledFixtureDevice');
const { featureReader: reader } = require('../../../test/helpers/featureReader');
const { loadFixtureDevices, findFixtureDevice } = require('../../../test/helpers/fixtureDevices');
const { clone } = require('../../../test/helpers/extraDevices');
const { pairedStore1014, upgradeFrom1014 } = require('../../../test/helpers/upgradeFrom1014');
const { pairedStore1016, upgradeFrom1016 } = require('../../../test/helpers/upgradeFrom1016');
const { baseline, startViCareDevice } = require('../../../test/helpers/upgradeFrom202');

const HOT_WATER_ONLY = 'pyvicare/Vitocal262A_T2H-R290';
const CIRCUIT_MODE = PATHS.HEATING_CIRCUIT_0_MODE;

const compressor = (active, phase) => ({ [PATHS.COMPRESSOR]: { active: { value: active }, phase: { value: phase } } });
const active = (path, value) => ({ [path]: { active: { value } } });
const RUNNING = compressor(true, 'ready');
const CYLINDER = { [PATHS.HOT_WATER_TEMP]: { value: { value: 47.5 } } };

// [heating now, operating state, status text] of a response; `stored`: what else the device has
// stored, or null for a device without a stored list
function show(features, stored = []) {
  const context = {
    language: 'en',
    reports: (path) => path in features,
    features: stored === null ? undefined : [...Object.keys(features), ...stored],
  };
  return [heatingNow, operatingState, statusText].map((derive) => derive(reader(features), context));
}

const HEATING = [true, 'heating', 'Heating · hot water 47.5 °C'];
const HOT_WATER = [true, 'hotWater', 'Hot water · 47.5 °C'];
const STANDBY = [false, 'standby', 'Standby · hot water 47.5 °C'];

describe('a heat pump with a valve', () => {
  const withValve = (position, features = RUNNING, stored = [CIRCUIT_MODE]) => show({
    ...CYLINDER, [PATHS.VALVE_POSITION]: { value: { value: position } }, ...features,
  }, stored);

  test('heats hot water while the valve is on hot water', () => {
    expect(withValve('domesticHotWater')).toEqual(HOT_WATER);
    expect(withValve('domesticHotWater', compressor(true, 'heating'))).toEqual(HOT_WATER);
  });

  test.each(['climateCircuitOne', 'climatCircuitTwoDefrost', 'somethingNew', null])('heats in any other position: %s', (position) => {
    expect(withValve(position)).toEqual(HEATING);
  });

  test('defrost, cooling and standby go first, also with the valve left on hot water', () => {
    for (const phase of ['defrost', 'preparing-defrost', 'passive-defrost']) {
      expect(withValve('domesticHotWater', compressor(true, phase))).toEqual([false, 'defrost', 'Defrost · hot water 47.5 °C']);
    }
    expect(withValve('domesticHotWater', compressor(true, 'cooling'))).toEqual([false, 'cooling', 'Cooling · hot water 47.5 °C']);
    for (const [on, phase] of [[false, 'ready'], [false, 'off'], [true, 'off'], [true, 'pause']]) {
      expect(withValve('domesticHotWater', compressor(on, phase))).toEqual(STANDBY);
    }
  });

  test('with the compressor off, the heating rod and the heat output are for hot water too', () => {
    const off = compressor(false, 'off');
    expect(withValve('domesticHotWater', { ...off, [PATHS.HEATING_ROD_STATUS]: { overall: { value: true } } }))
      .toEqual([true, 'hotWater', 'Hot water · heating rod · 47.5 °C']);
    expect(withValve('domesticHotWater', { ...off, [PATHS.HEAT_OUTPUT]: { value: { value: 1.5 } } })).toEqual(HOT_WATER);
  });

  test('a device that reports charging, also one that only stored it, follows it and not the valve', () => {
    expect(withValve('domesticHotWater', { ...RUNNING, ...active(PATHS.HOT_WATER_CHARGING, false) })).toEqual(HEATING);
    expect(withValve('climateCircuitOne', { ...RUNNING, ...active(PATHS.HOT_WATER_CHARGING, true) })).toEqual(HOT_WATER);
    expect(withValve('domesticHotWater', RUNNING, [CIRCUIT_MODE, PATHS.HOT_WATER_CHARGING])).toEqual(HEATING);
  });

  test('a device with a burner, also one that only stored it, does not follow the valve', () => {
    for (const on of [true, false]) expect(withValve('domesticHotWater', { ...RUNNING, ...active(PATHS.BURNER, on) })).toEqual(HEATING);
    expect(withValve('domesticHotWater', RUNNING, [CIRCUIT_MODE, PATHS.BURNER])).toEqual(HEATING);
  });
});

describe('a heat pump without a heating circuit', () => {
  const without = (features = RUNNING, stored = []) => show({ ...CYLINDER, ...features }, stored);

  test('heats hot water whenever it heats', () => {
    expect(without()).toEqual(HOT_WATER);
    expect(without({ ...compressor(false, 'off'), [PATHS.HEATING_ROD_STATUS]: { overall: { value: true } } }))
      .toEqual([true, 'hotWater', 'Hot water · heating rod · 47.5 °C']);
    // As a Vitocal 262-A reports it: the compressor on, its phase off, and a heat output
    expect(without({ ...compressor(true, 'off'), [PATHS.HEAT_OUTPUT]: { value: { value: 1.478 } } })).toEqual(HOT_WATER);
  });

  test('defrost, cooling and standby go first', () => {
    expect(without(compressor(true, 'defrost'))).toEqual([false, 'defrost', 'Defrost · hot water 47.5 °C']);
    expect(without(compressor(true, 'cooling'))).toEqual([false, 'cooling', 'Cooling · hot water 47.5 °C']);
    expect(without(compressor(false, 'off'))).toEqual(STANDBY);
  });

  test('is one by what it stored, not by what a response leaves out', () => {
    for (const path of [CIRCUIT_MODE, 'heating.circuits', 'heating.circuits.1.operating.modes.active', 'heating.circuits.2']) {
      expect(without(RUNNING, [path])).toEqual(HEATING);
    }
    // Without a stored list nothing is known about its circuits
    expect(without(RUNNING, null)).toEqual(HEATING);
  });

  test('a valve that is not on hot water says that it heats something else', () => {
    const valve = (position) => ({ ...RUNNING, [PATHS.VALVE_POSITION]: { value: { value: position } } });
    expect(without(valve('climateCircuitOne'))).toEqual(HEATING);
    expect(without(valve('domesticHotWater'))).toEqual(HOT_WATER);
  });

  test('a burner or charging decides as before, and an outdoor unit does not say what it heats', () => {
    expect(without({ ...RUNNING, ...active(PATHS.BURNER, false) })).toEqual(HEATING);
    expect(without(active(PATHS.BURNER, true))).toEqual(HEATING);
    expect(without({ ...RUNNING, ...active(PATHS.HOT_WATER_CHARGING, false) })).toEqual(HEATING);
    expect(show(RUNNING)).toEqual([true, null, null]);
    expect([isOutdoorUnit([PATHS.COMPRESSOR]), heatsOnlyHotWater([PATHS.COMPRESSOR])]).toEqual([true, false]);
  });
});

describe('the stored features of every release', () => {
  const fixtures = loadFixtureDevices();
  const hotWaterOnly = (store) => fixtures.filter(({ features }) => heatsOnlyHotWater(store(clone(features)).features)).map(({ name }) => name);
  const running = (features) => {
    const dump = clone(features);
    const { properties } = dump.data.find((item) => item.feature === PATHS.COMPRESSOR);
    [properties.active.value, properties.phase.value] = [true, 'ready'];
    return dump;
  };
  const shown = (device) => ['heating_active', 'operating_state'].map((name) => device.getCapabilityValue(`measure_${name}`));

  // Regular polls only: they read some of the features
  beforeEach(() => jest.spyOn(Math, 'random').mockReturnValue(0.5));
  afterEach(() => jest.restoreAllMocks());

  test('only the Vitocal 262-A has no heating circuit, however the list was stored', () => {
    expect(hotWaterOnly(pairedStore1014)).toEqual([HOT_WATER_ONLY]);
    expect(hotWaterOnly(pairedStore1016)).toEqual([HOT_WATER_ONLY]);
    expect(hotWaterOnly((dump) => featureMapper.deviceMetadata(dump))).toEqual([HOT_WATER_ONLY]);
  });

  test('a list of every path the app knows, as 1.0.8 stored, changes nothing', () => {
    expect(heatsOnlyHotWater(Object.values(PATHS))).toBe(false);
    expect(heatsOnlyHotWater([])).toBe(false);
    expect(heatsOnlyHotWater(undefined)).toBe(false);
    expect(show({ ...CYLINDER, ...RUNNING }, [CIRCUIT_MODE, PATHS.BURNER])).toEqual(HEATING);
  });

  test.each([
    [HOT_WATER_ONLY, 'hotWater'],
    ['pyvicare/Vitocal252A', 'hotWater'],
    ['pyvicare/Vitocal222S', 'heating'],
    ['pyvicare/Vitocal250A_NoiseReduction', 'heating'],
    ['pyvicare/Vitocal252', 'heating'],
    ['pyvicare/Vitocal151A', 'heating'],
    ['pyvicare/Vitocal200S_E8NEV', 'heating'],
  ])('%s, paired by an older release and running: %s', async (name, state) => {
    const fixture = findFixtureDevice(name);
    const features = running(fixture.features);
    const { identity } = fixture;
    const started = [
      await upgradeFrom1014({ identity, before: features }),
      // Still with the list that 1.0.14 stored
      await upgradeFrom1014({ identity, before: features, refreshFails: true }),
      await upgradeFrom1016({ identity, before: features }),
      await startViCareDevice({ ...fixture, features }, baseline.devices[name].vicare),
    ];
    for (const { device } of started) expect(shown(device)).toEqual([true, state]);
  });
});

test('a charge changes the operating state and fires its card, while heating goes on', async () => {
  const { device, dump } = await polledFixtureDevice({
    fixture: 'pyvicare/Vitocal252A.json',
    change: ({ data }) => {
      data.find((item) => item.feature === PATHS.VALVE_POSITION).properties.value.value = 'climateCircuitOne';
    },
  });
  const poll = async (position) => {
    dump.data.find((item) => item.feature === PATHS.VALVE_POSITION).properties.value.value = position;
    await device.onFeaturesUpdated(await device.getFeatures({ useFilter: true }), false);
    return ['heating_active', 'operating_state', 'status_text'].map((name) => device.getCapabilityValue(`measure_${name}`));
  };
  const fired = recordTriggers(device);
  expect(await poll('climateCircuitOne')).toEqual([true, 'heating', 'Heating · hot water 35.6 °C']);
  expect(await poll('domesticHotWater')).toEqual([true, 'hotWater', 'Hot water · 35.6 °C']);
  expect(await poll('climatCircuitTwoDefrost')).toEqual([true, 'heating', 'Heating · hot water 35.6 °C']);
  expect(fired.map(([id, { state }]) => [id, state])).toEqual([
    ['operating-state-changed', 'hotWater'],
    ['operating-state-changed', 'heating'],
  ]);
});
