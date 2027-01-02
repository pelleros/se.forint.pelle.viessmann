/* eslint-env jest */

'use strict';

// The values of a home battery and its solar panels (energyStorage.js): units, the direction of
// the battery's power, its charging state, and what the two drivers' manifests say about them.

const {
  ENERGY_PATHS, KNOWN_STATES, BATTERY, SOLAR_PANELS, inUnits, batteryPower, chargingState,
} = require('../energyStorage');
const { PATHS } = require('../config');

const feature = (value, unit, property = 'value') => ({ isEnabled: true, properties: { [property]: { type: 'number', value, unit } } });
const decode = (profile, name, features) => profile.find((capability) => capability.name === name).decode((path) => features[path]);
const battery = (name, features) => decode(BATTERY, name, features);

describe('the direction of the battery\'s power', () => {
  test.each([
    // reading, state, shown, charging state
    [522, 'discharge', -522, 'discharging'],
    [-1500, 'charge', 1500, 'charging'],
    [1500, 'charge', 1500, 'charging'],
    [-1500, 'standby', 1500, 'charging'],
    [300, 'standby', -300, 'discharging'],
    [0, 'standby', 0, 'idle'],
    [0, 'charge', 0, 'charging'],
    [0, 'discharge', 0, 'discharging'],
    [0, 'someNewState', 0, 'idle'],
    [-800, 'someNewState', 800, 'charging'],
    [800, undefined, -800, 'discharging'],
  ])('%s W while "%s" shows %s W and %s', (reading, state, power, charging) => {
    expect(batteryPower(reading, state)).toBe(power);
    expect(chargingState(state, power)).toBe(charging);
  });

  test('a battery that does nothing shows 0, never -0', () => {
    expect(Object.is(batteryPower(0, 'discharge'), 0)).toBe(true);
    expect(Object.is(batteryPower(-0, 'standby'), 0)).toBe(true);
  });

  test('every known state but charging and discharging is idle without power', () => {
    for (const state of KNOWN_STATES.filter((name) => !['charge', 'discharge'].includes(name))) {
      expect(chargingState(state, 0)).toBe('idle');
      expect(chargingState(state, null)).toBe('idle');
    }
    expect(KNOWN_STATES).toHaveLength(9);
  });

  test('without a power reading, a state the app does not know says nothing', () => {
    expect(batteryPower(null, 'charge')).toBeNull();
    expect(chargingState('someNewState', null)).toBeNull();
    expect(chargingState(undefined, null)).toBeNull();
    expect(chargingState('charge', null)).toBe('charging');
  });
});

describe('units', () => {
  const WATT = { watt: 1, kilowatt: 1000 };

  test('power in W and energy in kWh, from either unit', () => {
    expect(decode(SOLAR_PANELS, 'measure_power', { [ENERGY_PATHS.SOLAR_POWER]: feature(2.345, 'kilowatt') })).toBe(2345);
    expect(decode(SOLAR_PANELS, 'measure_power', { [ENERGY_PATHS.SOLAR_POWER]: feature(2345, 'watt') })).toBe(2345);
    expect(battery('measure_power', { [ENERGY_PATHS.BATTERY_POWER]: feature(0.522, 'kilowatt') })).toBe(-522);
    expect(battery('meter_power.charged', { [ENERGY_PATHS.BATTERY_CHARGED]: feature(1879163, 'wattHour', 'lifeCycle') })).toBe(1879.163);
    expect(battery('meter_power.discharged', { [ENERGY_PATHS.BATTERY_DISCHARGED]: feature(12.5, 'kilowattHour', 'lifeCycle') })).toBe(12.5);
  });

  test('a unit the app does not know, or no number, gives no value', () => {
    for (const unit of ['megawatt', '', undefined, 'toString']) expect(inUnits(feature(5, unit), 'value', WATT)).toBeNull();
    for (const value of ['5', null, undefined, NaN, Infinity]) expect(inUnits(feature(value, 'watt'), 'value', WATT)).toBeNull();
    expect(inUnits(undefined, 'value', WATT)).toBeNull();
    expect(inUnits(feature(5, 'watt'), 'lifeCycle', WATT)).toBeNull();
  });
});

test('the level is a percentage: an empty battery shows 0, anything else than 0 to 100 nothing', () => {
  const level = (value) => battery('measure_battery', { [ENERGY_PATHS.BATTERY_LEVEL]: feature(value, 'percent') });
  expect([0, 43, 100].map(level)).toEqual([0, 43, 100]);
  for (const value of [-1, 101, 255, '50', null]) expect(level(value)).toBeNull();
});

test('only a state outside the known ones is named for the log', () => {
  const { unknownName } = BATTERY.find((capability) => capability.name === 'battery_charging_state');
  const named = (value) => unknownName((path) => ({ [ENERGY_PATHS.BATTERY_STATE]: feature(value) })[path]);
  for (const state of KNOWN_STATES) expect(named(state)).toBeUndefined();
  expect(named('someNewState')).toBe('someNewState');
  for (const value of ['', 7, undefined]) expect(named(value)).toBeUndefined();
});

test('the ViCare device does not ask for the battery system\'s values', () => {
  for (const path of Object.values(ENERGY_PATHS)) expect(Object.values(PATHS)).not.toContain(path);
});

describe.each([
  ['home-battery', BATTERY, { homeBattery: true, meterPowerImportedCapability: 'meter_power.charged', meterPowerExportedCapability: 'meter_power.discharged' }],
  ['solar-panels', SOLAR_PANELS, { meterPowerExportedCapability: 'meter_power' }],
])('the manifest of %s', (driver, profile, energy) => {
  // eslint-disable-next-line global-require, import/no-dynamic-require
  const compose = require(`../../${driver}/driver.compose.json`);

  test('lists the capabilities with the same titles as the devices get', () => {
    expect(compose.capabilities).toEqual(profile.map((capability) => capability.name));
    const options = profile.map((capability) => [capability.name, capability.options({})]).filter(([, own]) => Object.keys(own).length > 0);
    expect(compose.capabilitiesOptions).toEqual(Object.fromEntries(options));
  });

  test('tells Homey Energy which meter is which', () => {
    expect(compose.energy).toEqual(energy);
  });
});
