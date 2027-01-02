/* eslint-env jest */

'use strict';

// What the extra devices show (extraProfiles.js): capabilities from the stored features, options
// with the device's limits, the paths a poll needs, the part of a response a device reads, its
// values, and what a write sends.

const {
  capabilitiesFor, optionsFor, pollPaths, responseFor, newPaths, valuesFor, writableCapability, shownFrom,
  hotWaterModes, hotWaterModeFor, keepsOwnHistory, profileOf, lifeSigns, emptiedWhen,
} = require('../extraProfiles');
const { readDeviceMetadata } = require('../deviceMetadata');
const { PATHS } = require('../config');
const { featureMapper } = require('../featureMapper');
const { MODE_TITLES } = require('../config/modes');
const { findFixtureDevice } = require('../../../test/helpers/fixtureDevices');

const features = (name) => findFixtureDevice(name).features;
const metadata = (name, circuit = 'auto') => readDeviceMetadata(features(name), circuit);
const readings = (response) => featureMapper.readValues(response, []);

const feature = (path, properties, extra = {}) => ({
  feature: path, isEnabled: true, properties, commands: {}, ...extra,
});

describe('heating circuit', () => {
  test('gets a set point, the standard mode, the operating mode and the program; a room temperature only from a room sensor', () => {
    const modes = ['thermostat_mode', 'thermostat_mode.heating', 'thermostat_mode.heatingProgram'];
    expect(capabilitiesFor('circuit', metadata('pyvicare/Vitocal250A_TwoCircuits', '1'))).toEqual(['target_temperature', ...modes]);
    // Vitodens 200 (2016) has a room sensor
    const withRoom = metadata('vitodens_200_2016');
    expect(withRoom.features).toContain('heating.circuits.0.sensors.temperature.room');
    expect(capabilitiesFor('circuit', withRoom)).toEqual(['target_temperature', 'measure_temperature', ...modes]);
  });

  test('the operating mode offers every mode of the circuit, forced normal and reduced too, as the ViCare device', () => {
    const forced = optionsFor('circuit', metadata('pyvicare/Vitodens300W', '1'))['thermostat_mode.heating'];
    expect(forced.values.map((value) => value.id)).toEqual(['dhw', 'dhwAndHeating', 'standby', 'forcedReduced', 'forcedNormal']);
    expect(forced.values.find((value) => value.id === 'forcedNormal').title).toEqual(MODE_TITLES.forcedNormal);
    expect(forced).toMatchObject({
      title: {
        en: 'Operating mode', de: 'Betriebsart', nl: 'Bedrijfsmodus', fr: 'Mode de fonctionnement', sv: 'Driftläge',
      },
      preventInsights: true,
    });
    const heatPump = optionsFor('circuit', metadata('pyvicare/Vitocal250A_TwoCircuits', '1'))['thermostat_mode.heating'];
    expect(heatPump.values.map((value) => value.id)).toEqual(['heating', 'standby']);
    // Modes not known (yet): the modes the ViCare device offers then
    const unknown = optionsFor('circuit', { ...metadata('pyvicare/Vitocal250A_TwoCircuits', '1'), operatingModes: [] })['thermostat_mode.heating'];
    expect(unknown.values).toEqual(featureMapper.configuredOptions('thermostat_mode.heating').values);
  });

  test('the program picker offers the circuit\'s own programs; a circuit without programs has none', () => {
    const programs = (context) => optionsFor('circuit', context)['thermostat_mode.heatingProgram']?.values.map((value) => value.id);
    expect(programs(metadata('pyvicare/Vitocal250A_TwoCircuits', '1'))).toEqual(['normal', 'reduced', 'comfort']);
    expect(programs(metadata('pyvicare/Vitodens300W', '1'))).toEqual(['normal', 'reduced', 'comfort', 'eco']);
    const context = metadata('pyvicare/Vitocal250A_TwoCircuits', '1');
    const withoutPrograms = { ...context, features: context.features.filter((path) => !path.includes('.programs.')) };
    expect(capabilitiesFor('circuit', withoutPrograms)).toEqual(['thermostat_mode', 'thermostat_mode.heating']);
    // The active program alone, without a program to switch to: no picker either
    const activeOnly = { ...context, features: [...withoutPrograms.features, 'heating.circuits.0.operating.programs.active'] };
    expect(capabilitiesFor('circuit', activeOnly)).not.toContain('thermostat_mode.heatingProgram');
  });

  test('the set point has the device\'s limits; the modes are standard ones, cool and auto only where it can cool', () => {
    const heatOnly = optionsFor('circuit', metadata('pyvicare/Vitocal250A_TwoCircuits', '1'));
    expect(heatOnly.target_temperature).toMatchObject({
      min: 3, max: 37, step: 1, units: '°C',
    });
    expect(heatOnly.thermostat_mode.values.map((value) => value.id)).toEqual(['heat', 'off']);
    // Not shown on the device: the operating mode picker offers every mode, as on the ViCare device
    expect(heatOnly.thermostat_mode.uiComponent).toBeNull();
    // The ViCare device keeps the history of the set point and the room temperature
    expect(heatOnly.target_temperature.preventInsights).toBe(true);
    expect(optionsFor('circuit', metadata('vitodens_200_2016')).measure_temperature.preventInsights).toBe(true);
    const cooling = optionsFor('circuit', metadata('pyvicare/Vitocal151A'));
    expect(cooling.thermostat_mode.values.map((value) => value.id)).toEqual(['heat', 'cool', 'auto', 'off']);
  });

  test('a poll needs the circuit\'s set point, mode, room temperature and programs, on its circuit', () => {
    expect(pollPaths('circuit', { heatingCircuitId: '1' })).toEqual([
      'heating.circuits.1.operating.programs.normal',
      'heating.circuits.1.operating.programs.normalHeating',
      'heating.circuits.1.sensors.temperature.room',
      'heating.circuits.1.operating.modes.active',
      // The active program and each program the picker can switch to: which of a program's
      // commands can run depends on the program running, and comfort and eco show whether they
      // are on, so every poll brings them
      'heating.circuits.1.operating.programs.active',
      'heating.circuits.1.operating.programs.reduced',
      'heating.circuits.1.operating.programs.reducedHeating',
      'heating.circuits.1.operating.programs.comfort',
      'heating.circuits.1.operating.programs.comfortHeating',
      'heating.circuits.1.operating.programs.eco',
    ]);
  });

  test('reads its own circuit only; a response without it says nothing', () => {
    const raw = features('pyvicare/Vitocal250A_TwoCircuits');
    const response = responseFor('circuit', { heatingCircuitId: '1' }, raw);
    const ownPaths = pollPaths('circuit', { heatingCircuitId: '1' });
    const circuitOne = raw.data.filter((item) => ownPaths.includes(item.feature));
    expect(response.data).toEqual(circuitOne.map((item) => ({ ...item, feature: item.feature.replace('circuits.1.', 'circuits.0.') })));
    expect(responseFor('circuit', { heatingCircuitId: '1' }, { data: raw.data.filter((item) => !item.feature.startsWith('heating.circuits.1')) })).toBeNull();
    expect(responseFor('circuit', { heatingCircuitId: '0' }, { data: 'nonsense' })).toBeNull();
  });

  test('values: the set point and the standard mode of the circuit\'s mode', () => {
    const context = metadata('pyvicare/Vitocal250A_TwoCircuits', '1');
    const response = responseFor('circuit', context, features('pyvicare/Vitocal250A_TwoCircuits'));
    const values = valuesFor('circuit', context, response, readings(response));
    expect(values.get('target_temperature').value).toEqual(expect.any(Number));
    expect(values.get('thermostat_mode')).toEqual({ value: 'heat', gone: false });
    expect(values.get('thermostat_mode.heating')).toEqual({ value: 'heating', gone: false });
    expect(values.get('thermostat_mode.heatingProgram')).toEqual({ value: 'normal', gone: false });
  });

  test('values: eco on the circuit is its program, also while the active program names reduced', () => {
    const raw = JSON.parse(JSON.stringify(features('pyvicare/Vitodens300W')));
    const onCircuitOne = (path) => raw.data.find((item) => item.feature === path.replace('circuits.0.', 'circuits.1.'));
    onCircuitOne(PATHS.HEATING_CIRCUIT_0_PROGRAM).properties.value.value = 'reduced';
    onCircuitOne(PATHS.HEATING_CIRCUIT_0_ECO).properties.active.value = true;
    const program = (circuit) => {
      const context = metadata('pyvicare/Vitodens300W', circuit);
      const response = responseFor('circuit', context, raw);
      return valuesFor('circuit', context, response, readings(response)).get('thermostat_mode.heatingProgram');
    };
    expect(program('1')).toEqual({ value: 'eco', gone: false });
    // Circuit 0's eco is off: standby runs there
    expect(program('0')).toEqual({ value: 'standby', gone: false });
  });

  test('writes go through the configured thermostat; the room temperature cannot be written', () => {
    const context = metadata('pyvicare/Vitocal250A_TwoCircuits', '1');
    expect(writableCapability('circuit', context, 'target_temperature').source).toBe('target_temperature');
    expect(writableCapability('circuit', context, 'thermostat_mode').source).toBe('thermostat_mode');
    expect(writableCapability('circuit', context, 'thermostat_mode.heating').source).toBe('thermostat_mode.heating');
    expect(writableCapability('circuit', context, 'thermostat_mode.heatingProgram').source).toBe('thermostat_mode.heatingProgram');
    expect(writableCapability('circuit', context, 'measure_temperature')).toBeUndefined();
    expect(shownFrom('circuit', context, 'thermostat_mode', 'off')).toEqual([{ name: 'thermostat_mode', value: 'off' }]);
    expect(shownFrom('circuit', context, 'thermostat_mode.heating', 'standby')).toEqual([{ name: 'thermostat_mode.heating', value: 'standby' }]);
    expect(shownFrom('circuit', context, 'measure_status_text', 'Heating')).toEqual([]);
  });

  test('a room sensor connected later is new; one not connected is not', () => {
    const context = { heatingCircuitId: '0', features: ['heating.circuits.0.operating.programs.normal'] };
    const room = feature('heating.circuits.0.sensors.temperature.room', { status: { value: 'connected' }, value: { value: 21 } });
    expect(newPaths('circuit', context, { data: [room, room] })).toEqual(['heating.circuits.0.sensors.temperature.room']);
    const notConnected = feature('heating.circuits.0.sensors.temperature.room', { status: { value: 'notConnected' } });
    expect(newPaths('circuit', context, { data: [notConnected] })).toEqual([]);
  });
});

describe('hot water', () => {
  test('a set point with the API\'s limits, the cylinder temperature, and heat/off where hot water can be switched off', () => {
    const context = metadata('pyvicare/Vitocal262A_T2H-R290');
    expect(hotWaterModes(context)).toEqual(['efficient', 'off']);
    expect(capabilitiesFor('hotWater', context)).toEqual(['target_temperature', 'measure_temperature', 'thermostat_mode', 'dhw_one_time_charge']);
    const options = optionsFor('hotWater', context);
    expect(options.target_temperature).toMatchObject({ units: '°C', min: expect.any(Number), max: expect.any(Number) });
    expect(options.thermostat_mode.values.map((value) => value.id)).toEqual(['heat', 'off']);
    expect([options.target_temperature.preventInsights, options.measure_temperature.preventInsights]).toEqual([true, true]);
    // Without an off mode: no thermostat mode (heat only)
    expect(capabilitiesFor('hotWater', metadata('vitocal_222')))
      .toEqual(['target_temperature', 'measure_temperature', 'target_temperature.hotWater2', 'dhw_one_time_charge']);
  });

  test('the second set point and the one-time charge, where the device has them', () => {
    const context = metadata('vitocal_222');
    const options = optionsFor('hotWater', context);
    expect(options['target_temperature.hotWater2']).toMatchObject({
      title: { en: 'Hot water 2', sv: 'Varmvatten 2' }, units: '°C', min: expect.any(Number), max: expect.any(Number), preventInsights: true,
    });
    expect(options.dhw_one_time_charge).toEqual({ title: expect.objectContaining({ en: 'One-time charge', sv: 'Engångsladdning' }) });
    expect(Object.keys(options.dhw_one_time_charge.title).sort()).toEqual(['de', 'en', 'fr', 'nl', 'pl', 'sv']);
    // Without temp 2 (a device that has the charge only)
    expect(capabilitiesFor('hotWater', metadata('pyvicare/Vitocal250A'))).not.toContain('target_temperature.hotWater2');

    const response = responseFor('hotWater', context, features('vitocal_222'));
    const values = valuesFor('hotWater', context, response, readings(response));
    expect(values.get('target_temperature.hotWater2').value).toBe(55);
    expect(values.get('dhw_one_time_charge').value).toBe(false);
    const charging = new Map([['thermostat_mode.hotWaterOneTimeCharge', { value: true, gone: false }]]);
    expect(valuesFor('hotWater', context, response, charging).get('dhw_one_time_charge').value).toBe(true);

    // Written through the ViCare device's charge: its command, shown at once
    const toggle = writableCapability('hotWater', context, 'dhw_one_time_charge');
    expect(toggle.source).toBe('thermostat_mode.hotWaterOneTimeCharge');
    expect([true, false].map((value) => toggle.toSource(value, { current: undefined, context }))).toEqual(['activate', 'deactivate']);
    expect(() => toggle.toSource('on', { current: undefined, context })).toThrow('Unknown one-time charge value');
    expect(shownFrom('hotWater', context, 'thermostat_mode.hotWaterOneTimeCharge', 'activate')).toEqual([{ name: 'dhw_one_time_charge', value: true }]);
    expect(shownFrom('hotWater', context, 'thermostat_mode.hotWaterOneTimeCharge', null)).toEqual([{ name: 'dhw_one_time_charge', value: null }]);
    expect(writableCapability('hotWater', context, 'target_temperature.hotWater2').source).toBe('target_temperature.hotWater2');
  });

  test('values: off is off, every other mode heats', () => {
    const context = metadata('pyvicare/Vitocal262A_T2H-R290');
    const response = responseFor('hotWater', context, features('pyvicare/Vitocal262A_T2H-R290'));
    const values = valuesFor('hotWater', context, response, readings(response));
    expect(values.get('thermostat_mode')).toEqual({ value: 'heat', gone: false });
    expect(values.get('measure_temperature').value).toBe(55.3);
    const off = new Map([['thermostat_mode.hotWater', { value: 'off', gone: false }]]);
    expect(valuesFor('hotWater', context, response, off).get('thermostat_mode').value).toBe('off');
    expect(shownFrom('hotWater', context, 'thermostat_mode.hotWater', 'efficient')).toEqual([{ name: 'thermostat_mode', value: 'heat' }]);
  });

  test('heat switches back to the mode before off, else the first mode the device offers', () => {
    const context = { constraints: { 'heating.dhw.operating.modes.active': { mode: { enum: ['efficientWithMinComfort', 'efficient', 'off'] } } } };
    expect(hotWaterModeFor('off', { current: 'efficient', context })).toBe('off');
    expect(hotWaterModeFor('off', { current: 'off', context })).toBeNull();
    expect(hotWaterModeFor('heat', { current: 'efficient', context })).toBeNull();
    expect(hotWaterModeFor('heat', { current: 'off', lastOnMode: 'efficient', context })).toBe('efficient');
    expect(hotWaterModeFor('heat', { current: 'off', lastOnMode: 'comfort', context })).toBe('efficientWithMinComfort');
    expect(hotWaterModeFor('heat', { current: undefined, context })).toBe('efficientWithMinComfort');
    expect(() => hotWaterModeFor('cool', { current: 'off', context })).toThrow(expect.objectContaining({ code: 'mode_not_available' }));
    // The mode shown may be behind the heating system: the fitting mode is sent again
    expect(hotWaterModeFor('off', { current: 'off', context, shownMayBeBehind: true })).toBe('off');
    expect(hotWaterModeFor('heat', { current: 'efficient', context, shownMayBeBehind: true })).toBe('efficient');
    expect(() => hotWaterModeFor('heat', { current: 'off', context: { constraints: {} } })).toThrow(expect.objectContaining({ code: 'mode_not_available' }));
    const write = writableCapability('hotWater', context, 'thermostat_mode');
    expect(write.toSource('heat', { current: 'off', lastOnMode: 'efficient', context })).toBe('efficient');
  });
});

describe('room', () => {
  test('temperature, humidity where connected, and the set point in force; their history is the room\'s own', () => {
    const one = features('pyvicare/RoomControlOne');
    const connected = one.data.filter((item) => item.isEnabled && item.properties?.status?.value !== 'notConnected').map((item) => item.feature);
    expect(capabilitiesFor('room', { roomId: '2', features: connected })).toEqual(['measure_temperature', 'measure_temperature.setPoint']);
    const response = responseFor('room', { roomId: '0' }, one);
    expect(Object.fromEntries([...valuesFor('room', { roomId: '0' }, response)].map(([name, { value }]) => [name, value]))).toEqual({
      measure_temperature: 20.4, measure_humidity: 53, 'measure_temperature.setPoint': 20.5,
    });
    // Only comfort, normal and reduced levels, none of them necessarily in force: no set point
    const levels = features('pyvicare/RoomControl');
    const levelPaths = levels.data.filter((item) => item.isEnabled).map((item) => item.feature);
    expect(capabilitiesFor('room', { roomId: '1', features: levelPaths })).toEqual(['measure_temperature', 'measure_humidity']);
    expect(valuesFor('room', { roomId: '1' }, responseFor('room', { roomId: '1' }, levels)).get('measure_temperature.setPoint'))
      .toEqual({ value: undefined, gone: true });
    const options = optionsFor('room', { roomId: '2', features: connected });
    expect(options['measure_temperature.setPoint']).toMatchObject({ title: { en: 'Set point', de: 'Sollwert' }, preventInsights: false });
    expect(options.measure_temperature.preventInsights).toBe(false);
  });

  test('a sensor no longer connected clears its value; rooms have nothing to write', () => {
    const response = { data: [feature('rooms.0.sensors.humidity', { status: { value: 'notConnected' } }), feature('rooms.0.sensors.temperature', { value: { value: 19 } })] };
    const values = valuesFor('room', { roomId: '0' }, response);
    expect(values.get('measure_humidity')).toEqual({ value: undefined, gone: true });
    expect(values.get('measure_temperature')).toEqual({ value: 19, gone: false });
    expect(profileOf('room', { roomId: '0' }).some((capability) => capability.writable)).toBe(false);
    expect(pollPaths('room', { roomId: '3' })).toContain('rooms.3.sensors.temperature');
  });
});

describe('home battery and solar panels', () => {
  const dump = () => JSON.parse(JSON.stringify(findFixtureDevice('pyvicare/Vitocharge03').features));
  const contextOf = (kind, data) => ({ features: profileOf(kind, {}).flatMap((capability) => capability.paths).filter((path) => data.some((item) => item.feature === path)) });
  const shown = (kind, rawResponse, options) => {
    const context = contextOf(kind, rawResponse.data);
    return Object.fromEntries([...valuesFor(kind, context, responseFor(kind, context, rawResponse), undefined, options)].map(([name, { value }]) => [name, value]));
  };

  test('values of a discharging battery and of solar panels at night', () => {
    expect(shown('battery', dump())).toEqual({
      measure_battery: 84,
      battery_charging_state: 'discharging',
      measure_power: -522,
      'meter_power.charged': 1879.163,
      'meter_power.discharged': 1801.122,
    });
    expect(shown('solarPanels', dump())).toEqual({ measure_power: 0, meter_power: 15510.008 });
  });

  test('a poll asks for every value, reported or not, and for the sign of life', () => {
    expect(pollPaths('battery', { features: [] })).toEqual(['ess.stateOfCharge', 'ess.operationState', 'ess.power',
      'ess.transfer.charge.cumulated', 'ess.transfer.discharge.cumulated', 'pcc.transfer.power.exchange']);
    expect(pollPaths('solarPanels', { features: [] })).toEqual(['photovoltaic.production.current', 'photovoltaic.production.cumulated', 'pcc.transfer.power.exchange']);
    for (const kind of ['circuit', 'hotWater', 'room']) expect(pollPaths(kind, { features: [], roomId: '0' }).join()).not.toMatch(/ess\.|photovoltaic|pcc\./);
  });

  test('frozen values: what it does now is unknown, the meters stay', () => {
    const frozen = shown('battery', dump(), { frozen: true });
    expect(frozen).toEqual({
      measure_battery: undefined, battery_charging_state: undefined, measure_power: undefined, 'meter_power.charged': 1879.163, 'meter_power.discharged': 1801.122,
    });
    expect(shown('solarPanels', dump(), { frozen: true })).toEqual({ measure_power: undefined, meter_power: 15510.008 });
    expect(emptiedWhen('battery', {}, 'unavailable')).toEqual(['battery_charging_state', 'measure_power']);
    for (const kind of ['circuit', 'hotWater', 'room']) {
      expect(emptiedWhen(kind, { roomId: '0' }, 'frozen')).toEqual([]);
      expect(emptiedWhen(kind, { roomId: '0' }, 'unavailable')).toEqual([]);
    }
  });

  test('only a response with the sign of life tells whether the values are frozen', () => {
    const full = dump();
    expect(lifeSigns('battery', {}, full)?.data.map((item) => item.feature).sort()).toEqual([...pollPaths('battery', {})].sort());
    const quiet = { data: full.data.filter((item) => item.feature !== 'pcc.transfer.power.exchange') };
    expect(lifeSigns('battery', {}, quiet)).toBeNull();
    const disabled = { data: full.data.map((item) => (item.feature === 'pcc.transfer.power.exchange' ? { ...item, isEnabled: false } : item)) };
    expect(lifeSigns('solarPanels', {}, disabled)).toBeNull();
    for (const kind of ['circuit', 'hotWater', 'room']) expect(lifeSigns(kind, { roomId: '0' }, full)).toBeNull();
  });

  test('energy reported later is new, and nothing can be written', () => {
    const context = { features: ['ess.stateOfCharge'] };
    expect(newPaths('battery', context, responseFor('battery', context, dump()))).toContain('ess.transfer.charge.cumulated');
    for (const { name } of profileOf('battery', context)) expect(writableCapability('battery', context, name)).toBeUndefined();
  });
});

test('an unknown kind is refused', () => {
  expect(() => profileOf('boiler', {})).toThrow('Unknown kind');
});

describe('history kept once', () => {
  test('a circuit or hot water keeps its own history where no ViCare device shows it; rooms always do', () => {
    expect(keepsOwnHistory('circuit', '1', [{ heatingCircuitId: '0' }])).toBe(true);
    expect(keepsOwnHistory('circuit', '0', [{ heatingCircuitId: '0' }])).toBe(false);
    expect(keepsOwnHistory('circuit', '0', [])).toBe(true);
    expect(keepsOwnHistory('hotWater', '0', [{ heatingCircuitId: '1' }])).toBe(false);
    expect(keepsOwnHistory('hotWater', '0', [])).toBe(true);
    expect(keepsOwnHistory('room', undefined, [{ heatingCircuitId: '0' }])).toBe(true);
  });

  test('the circuit\'s set point and room temperature log Insights exactly where decided', () => {
    const context = { ...metadata('pyvicare/Vitocal250A_TwoCircuits'), features: [PATHS.HEATING_CIRCUIT_0_TARGET_E3, PATHS.HEATING_CIRCUIT_0_ROOM_TEMPERATURE] };
    const logs = (ownHistory) => {
      const options = optionsFor('circuit', { ...context, ownHistory });
      return [options.target_temperature.preventInsights, options.measure_temperature.preventInsights];
    };
    expect(logs(true)).toEqual([false, false]);
    expect(logs(false)).toEqual([true, true]);
  });
});
