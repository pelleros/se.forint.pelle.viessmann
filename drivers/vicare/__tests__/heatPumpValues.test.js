/* eslint-env jest */

'use strict';

// Values a Vitocal 262-A reports beyond the ones every heat pump has: the middle cylinder
// sensor, the heating rod with its counters, the heat output now and the seasonal efficiency
// figures. The PyViCare fixture Vitocal262A_T2H-R290, with the heating rod's counters as another
// Vitocal 262-A reports them.

// eslint-disable-next-line global-require
jest.mock('homey-oauth2app', () => require('../../../test/helpers/fakeHomeyOAuth2App'));

const { FEATURES } = require('../config');
const { polledFixtureDevice, recordTriggers } = require('../../../test/helpers/polledFixtureDevice');

const FIXTURE = 'pyvicare/Vitocal262A_T2H-R290.json';
const HEATING_ROD = 'heating.heatingRod';
const HEATING_ROD_STATUS = 'heating.heatingRod.status';
const HEATING_ROD_STATS = 'heating.heatingRod.statistics';
const MIDDLE = 'heating.dhw.sensors.temperature.dhwCylinder.middle';
const MIDDLE_STORAGE = 'heating.dhw.sensors.temperature.hotWaterStorage.middle';
const HEAT_OUTPUT = 'heating.heat.production.current';

const feature = (dump, name) => dump.data.find((item) => item.feature === name);

// The heating rod's counters in the structure of the compressor's
function withHeatingRodStatistics(dump) {
  Object.assign(feature(dump, HEATING_ROD_STATS), {
    isEnabled: true,
    properties: {
      starts: { type: 'number', unit: '', value: 14 },
      hours: { type: 'number', unit: 'hour', value: 6.5 },
    },
  });
}

const heatPump = (change = () => {}) => polledFixtureDevice({
  fixture: FIXTURE,
  change: (dump) => {
    withHeatingRodStatistics(dump);
    change(dump);
  },
});

test('gets the middle cylinder temperature, the heating rod, the heat output and the seasonal efficiency', async () => {
  const { device } = await heatPump();
  const value = (name) => device.getCapabilityValue(name);

  expect(value('measure_temperature.hotWaterMiddle')).toBe(54.3);
  expect(value('measure_heatingrod_active')).toBe(false);
  expect(value('measure_heatingrod_number.heatingRodStarts')).toBe(14);
  expect(value('measure_heatingrod_number.heatingRodHours')).toBe(6.5);
  expect(value('measure_heat_output')).toBe(0);
  expect([value('measure_spf_number.total'), value('measure_spf_number.dhw')]).toEqual([2.8, 2.8]);
  // heating.scop.* is deprecated (replaced by heating.spf.*) and not read
  expect(device.getCapabilities().filter((name) => name.startsWith('measure_scop_number'))).toEqual([]);
});

test('a part that has not run yet reports 0, which shows as no value until it has run', async () => {
  const { device, dump } = await heatPump();
  expect(device.hasCapability('measure_spf_number.heating')).toBe(true);
  expect(device.getCapabilityValue('measure_spf_number.heating')).toBeNull();

  feature(dump, 'heating.spf.heating').properties.value.value = 3.1;
  await device.onFeaturesUpdated(dump, false);
  expect(device.getCapabilityValue('measure_spf_number.heating')).toBe(3.1);
});

test('the heat output is shown in W, and never as the power the device uses', async () => {
  const { device } = await heatPump((dump) => {
    feature(dump, HEAT_OUTPUT).properties.value.value = 2.4;
  });
  expect(device.getCapabilityValue('measure_heat_output')).toBe(2400);
  expect(FEATURES[HEAT_OUTPUT].capabilities.map((capability) => capability.capabilityName)).toEqual(['measure_heat_output']);
  // measure_power (Homey Energy) still comes from the device's own consumption
  expect(device.getCapabilityValue('measure_power')).toBe(0);
});

test('the middle sensor is read from the other naming where the device has only that', async () => {
  const { device } = await heatPump((dump) => {
    feature(dump, MIDDLE).isEnabled = false;
    feature(dump, MIDDLE_STORAGE).properties.value.value = 53.1;
  });
  expect(device.getCapabilityValue('measure_temperature.hotWaterMiddle')).toBe(53.1);
});

const makeRodAvailable = (dump) => {
  feature(dump, HEATING_ROD).properties.active.value = true;
};

test('an available heating rod is not shown as running', async () => {
  const { device } = await heatPump(makeRodAvailable);
  expect(device.hasCapability('measure_heatingrod_active')).toBe(true);
  expect(device.getCapabilityValue('measure_heatingrod_active')).toBeNull();
  expect(device.getCapabilityValue('measure_heating_active')).toBe(false);
  expect(device.getCapabilityValue('measure_operating_state')).toBe('standby');
  expect(device.getCapabilityValue('measure_status_text')).toBe('Standby · hot water 55.3 °C');
});

test('a heating rod that runs by its status counts as heating now and shows in the status text', async () => {
  const { device } = await heatPump((dump) => {
    makeRodAvailable(dump);
    dump.data.push({
      feature: HEATING_ROD_STATUS, isEnabled: true, properties: { overall: { type: 'boolean', value: true } }, commands: {},
    });
  });
  expect(device.getCapabilityValue('measure_heatingrod_active')).toBe(true);
  expect(device.getCapabilityValue('measure_compressor_active')).toBe(false);
  expect(device.getCapabilityValue('measure_heating_active')).toBe(true);
  expect(device.getCapabilityValue('measure_status_text')).toBe('Hot water · heating rod · 55.3 °C');
});

test('a device that showed an available rod as running says once that heating stopped, and stays off', async () => {
  const { device, dump } = await heatPump(makeRodAvailable);
  // What the device showed before the update
  for (const [name, value] of Object.entries({
    measure_heatingrod_active: true, measure_heating_active: true, measure_operating_state: 'heating',
  })) device.__values.set(name, value);
  const fired = recordTriggers(device);

  await device.onFeaturesUpdated(dump, false);
  expect(fired).toEqual([
    ['heating-stopped', {}],
    ['operating-state-changed', { state: 'standby', stateText: expect.any(String) }],
  ]);
  expect(device.getCapabilityValue('measure_heatingrod_active')).toBeNull();

  await device.onFeaturesUpdated(dump, false);
  expect(fired).toHaveLength(2);
});

describe('a heat pump that produces heat while its compressor\'s phase is off', () => {
  const MINUTE = 60 * 1000;
  let now;
  beforeEach(() => {
    now = Date.parse('2026-12-26T12:00:00Z');
    jest.spyOn(Date, 'now').mockImplementation(() => now);
  });
  afterEach(() => jest.restoreAllMocks());

  const reportOutput = (dump, value) => {
    const output = feature(dump, HEAT_OUTPUT);
    output.properties.value.value = value;
    output.timestamp = new Date(now).toISOString();
  };
  const phaseOff = (change = () => {}) => heatPump((dump) => {
    makeRodAvailable(dump);
    feature(dump, 'heating.compressors.0').properties.active.value = true;
    feature(dump, 'heating.compressors.0').properties.phase.value = 'off';
    reportOutput(dump, 1.478);
    change(dump);
  });
  const shown = (device) => ['heating_active', 'operating_state', 'status_text', 'heatingrod_active'].map((name) => device.getCapabilityValue(`measure_${name}`));
  // It has no heating circuit: all its heat is for hot water
  const HEATING = [true, 'hotWater', 'Hot water · 55.3 °C', null];
  const STANDBY = [false, 'standby', 'Standby · hot water 55.3 °C', null];

  test('is shown as heating, until its heat output is 0', async () => {
    const { device, dump } = await phaseOff();
    expect(shown(device)).toEqual(HEATING);
    const fired = recordTriggers(device);
    const poll = async (value) => {
      now += 2 * MINUTE;
      reportOutput(dump, value);
      await device.onFeaturesUpdated(await device.getFeatures({ useFilter: true }), false);
    };
    await poll(1.312);
    expect(shown(device)).toEqual(HEATING);
    expect(fired).toEqual([]);
    await poll(0);
    expect(shown(device)).toEqual(STANDBY);
    await poll(0);
    expect(fired.map(([id]) => id)).toEqual(['heating-stopped', 'operating-state-changed']);
  });

  test('is not shown as heating for good when the heating system sends nothing more', async () => {
    const { device, dump } = await phaseOff();
    now += 30 * MINUTE;
    await device.onFeaturesUpdated(dump, false);
    expect(shown(device)).toEqual(HEATING);
    now += 2 * MINUTE;
    await device.onFeaturesUpdated(dump, false);
    expect(shown(device)).toEqual(STANDBY);
  });

  test('a heat output that is not connected says nothing', async () => {
    const { device } = await phaseOff((dump) => {
      feature(dump, HEAT_OUTPUT).properties.status.value = 'notConnected';
    });
    expect(shown(device)).toEqual(STANDBY);
  });
});

test('a heat pump that does not report its compressor heats while it produces heat', async () => {
  const { device, dump } = await polledFixtureDevice({ fixture: 'pyvicare/Vitocal200A_SystemController.json' });
  const shown = () => ['compressor_active', 'heating_active', 'operating_state'].map((name) => device.getCapabilityValue(`measure_${name}`));
  expect(shown()).toEqual([null, false, 'standby']);
  Object.assign(feature(dump, HEAT_OUTPUT), { timestamp: new Date().toISOString() }).properties.value.value = 2.4;
  await device.onFeaturesUpdated(dump, false);
  expect(shown()).toEqual([null, true, 'heating']);
});

test('without the counters feature the heating rod has no counters', async () => {
  const { device } = await polledFixtureDevice({ fixture: FIXTURE });
  expect(device.hasCapability('measure_heatingrod_active')).toBe(true);
  expect(device.hasCapability('measure_heatingrod_number.heatingRodStarts')).toBe(false);
});
