/* eslint-env jest */

'use strict';

// The pure mapping between feature responses and capabilities (no Homey involved), and the
// combination of the theme modules in config/.

const fs = require('fs');
const path = require('path');
const config = require('../config');
const { isRoomSetPoint } = require('../config/thermostat');
const {
  FeatureMapper, featureMapper, readPropertyValue, isConnected, mergeOperatingModes,
} = require('../featureMapper');

const FIXTURES_DIR = path.join(__dirname, '../../../test/fixtures');
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, name), 'utf8'));

const feature = (name, properties, extra = {}) => ({
  feature: name, isEnabled: true, properties, ...extra,
});

describe('config modules', () => {
  // The order of 1.0.16: newly paired devices add their capabilities in this order
  const PATHS_1016 = [
    'heating.dhw.sensors.temperature.dhwCylinder',
    'heating.dhw.temperature.main',
    'heating.dhw.temperature.temp2',
    'heating.circuits.0.operating.programs.normal',
    'heating.dhw.oneTimeCharge',
    'heating.circuits.0.operating.modes.active',
    'heating.sensors.temperature.outside',
    'heating.circuits.0.sensors.temperature.room',
    'heating.circuits.0.temperature',
    'heating.circuits.0.sensors.temperature.supply',
    'heating.bufferCylinder.sensors.temperature.main',
    'heating.bufferCylinder.sensors.temperature.top',
    'heating.sensors.temperature.return',
    'heating.primaryCircuit.sensors.temperature.supply',
    'heating.primaryCircuit.sensors.temperature.return',
    'heating.secondaryCircuit.sensors.temperature.supply',
    'heating.boiler.sensors.temperature.main',
    'heating.boiler.sensors.temperature.commonSupply',
    'heating.compressors.0',
    'heating.compressors.0.statistics',
    'heating.compressors.0.sensors.power',
    'heating.cop.total',
    'heating.cop.heating',
    'heating.cop.dhw',
    'heating.burners.0',
    'heating.burners.0.modulation',
    'heating.burners.0.statistics',
    'fuelCell.sensors.temperature.return',
    'fuelCell.sensors.temperature.supply',
    'fuelCell.statistics',
    'fuelCell.operating.phase',
    'fuelCell.operating.modes.active',
  ];

  test('PATHS keeps the order of 1.0.16; new paths come after it', () => {
    expect(Object.values(config.PATHS).slice(0, PATHS_1016.length)).toEqual(PATHS_1016);
  });

  test('FEATURES has an entry for every path in PATHS, in the same order', () => {
    expect(Object.keys(config.FEATURES)).toEqual(Object.values(config.PATHS));
  });

  test('every path belongs to exactly one theme module', () => {
    const owners = Object.values(config.MODULES).flatMap((module) => Object.values(module.PATHS));
    expect(new Set(owners).size).toBe(owners.length);
    expect([...owners].sort()).toEqual(Object.values(config.PATHS).sort());
  });

  test('combine refuses a path or constant defined twice, and a feature outside the module\'s PATHS', () => {
    const one = { PATHS: { A: 'a.b' }, FEATURES: { 'a.b': { capabilities: [] } } };
    expect(() => config.combine({ one, two: { PATHS: { A: 'x.y' }, FEATURES: {} } }, [])).toThrow('PATHS.A is defined in both one and two');
    expect(() => config.combine({ one, two: { PATHS: { B: 'a.b' }, FEATURES: {} } }, [])).toThrow('a.b is defined in both one and two');
    expect(() => config.combine({ one: { PATHS: {}, FEATURES: { 'a.b': { capabilities: [] } } } }, [])).toThrow('not in its PATHS');
  });

  test('combine puts listed constants first and the rest in module order', () => {
    const first = { PATHS: { A: 'a', B: 'b' }, FEATURES: { a: { capabilities: [] }, b: { capabilities: [] } } };
    const second = { PATHS: { C: 'c' }, FEATURES: { c: { capabilities: [] } } };
    const { PATHS, FEATURES } = config.combine({ first, second }, ['C', 'B', 'UNKNOWN']);
    expect(Object.keys(PATHS)).toEqual(['C', 'B', 'A']);
    expect(Object.keys(FEATURES)).toEqual(['c', 'b', 'a']);
  });
});

describe('readPropertyValue', () => {
  test.each([
    [{ value: { value: 21.5 } }, 'value.value', 21.5],
    [{ value: { value: 'dhw' } }, 'value.value', 'dhw'],
    [{ active: { value: false } }, 'active.value', false],
    [{ value: { value: null } }, 'value.value', null],
    [{ value: { value: Number.NaN } }, 'value.value', undefined],
    [{ value: { value: { nested: 1 } } }, 'value.value', undefined],
    [{ value: {} }, 'value.value', undefined],
    [undefined, 'value.value', undefined],
  ])('%j at %s is %p', (properties, propertyPath, expected) => {
    expect(readPropertyValue(properties, propertyPath)).toBe(expected);
  });

  test('a disabled, notConnected or empty feature is not connected', () => {
    expect(isConnected(feature('x', { value: { value: 1 } }))).toBe(true);
    expect(isConnected(feature('x', { value: { value: 1 } }, { isEnabled: false }))).toBe(false);
    expect(isConnected(feature('x', { status: { value: 'notConnected' } }))).toBe(false);
    expect(isConnected(feature('x', undefined))).toBe(false);
    expect(isConnected(undefined)).toBe(false);
  });
});

describe('FeatureMapper', () => {
  const { PATHS } = config;

  test('capabilitiesFor lists the capabilities of stored features the roles allow, in the order of new devices', () => {
    const stored = [PATHS.COMPRESSOR, PATHS.HOT_WATER_TEMP, PATHS.BURNER, 'some.unmapped.feature'];
    const names = (roles) => featureMapper.capabilitiesFor(stored, roles).map(({ capability }) => capability.capabilityName);
    // Hot water, then the status of the whole system (derived from the compressor and the burner)
    const status = ['measure_heating_active', 'measure_operating_state', 'measure_status_text'];

    // alarm_problem and the maintenance action are on every device (alwaysAdd)
    expect(names(['type:heatpump'])).toEqual(['measure_temperature.hotWater', ...status, 'alarm_problem',
      'measure_compressor_active', 'measure_burner_active', 'button.refreshFeatures', 'button.sortCapabilities']);
    expect(names([])).toEqual(['measure_temperature.hotWater', ...status, 'alarm_problem', 'measure_burner_active',
      'button.refreshFeatures', 'button.sortCapabilities']);
  });

  test('alwaysAdd capabilities are produced without their feature, computed ones are not read', () => {
    expect(featureMapper.isProduced('alarm_problem', [], () => true)).toBe(true);
    expect(featureMapper.isAvailable(PATHS.DEVICE_ERRORS, [])).toBe(true);
    expect(featureMapper.isAvailable(PATHS.POWER_CONSUMPTION, [])).toBe(false);
    const readings = featureMapper.readValues({
      data: [{
        feature: PATHS.POWER_CONSUMPTION, isEnabled: true, properties: { status: { value: 'connected' }, value: { value: 0.9, unit: 'kilowatt' } },
      }, {
        feature: PATHS.HOT_WATER_TEMP, isEnabled: true, properties: { value: { value: 45 } },
      }],
    }, ['type:heatpump']);
    expect(readings.get('measure_temperature.hotWater')).toEqual({ value: 45, gone: false });
    expect(readings.has('measure_power')).toBe(false);
    expect(readings.has('alarm_problem')).toBe(false);
  });

  test('isProduced keeps a capability while one allowed, stored path still produces it', () => {
    const allowAll = () => true;
    expect(featureMapper.isProduced('measure_temperature.buffer', [PATHS.BUFFER_TEMP_TOP], allowAll)).toBe(true);
    expect(featureMapper.isProduced('measure_temperature.buffer', [PATHS.HOT_WATER_TEMP], allowAll)).toBe(false);
    expect(featureMapper.isProduced('measure_compressor_active', [PATHS.COMPRESSOR], () => false)).toBe(false);
    expect(featureMapper.isProduced('not_a_capability', [PATHS.COMPRESSOR], allowAll)).toBe(false);
  });

  test('optionsFor adds the API\'s temperature limits and leaves the configured options alone', () => {
    const configured = config.getCapabilityOptions('target_temperature.hotWater');
    const options = featureMapper.optionsFor('target_temperature.hotWater', PATHS.HOT_WATER_TARGET, {
      [PATHS.HOT_WATER_TARGET]: { temperature: { min: 10, max: 55, stepping: 0.5 } },
    });

    expect(options).toEqual({
      ...configured, min: 10, max: 55, step: 0.5,
    });
    expect(configured.max).toBe(60);
    expect(featureMapper.optionsFor('target_temperature.heating', PATHS.HEATING_CIRCUIT_0_TARGET, {
      [PATHS.HEATING_CIRCUIT_0_TARGET]: { targetTemperature: { min: 3, max: 37 } },
    })).toMatchObject({ min: 3, max: 37, step: 1 });
    expect(featureMapper.optionsFor('measure_temperature.outside', PATHS.OUTSIDE_TEMP, undefined))
      .toEqual(config.getCapabilityOptions('measure_temperature.outside'));
    expect(() => featureMapper.optionsFor('unknown', 'x', {})).toThrow('No capability options found for: unknown');
  });

  test('readValues reads the main path before its fallback and marks unreported paths as gone', () => {
    const readings = featureMapper.readValues({
      data: [
        feature(PATHS.BUFFER_TEMP, { status: { value: 'notConnected' } }),
        feature(PATHS.BUFFER_TEMP_TOP, { value: { value: 41.2 } }),
        feature(PATHS.HOT_WATER_TEMP, { value: { value: 'garbage', extra: 1 } }),
        feature(PATHS.COMPRESSOR, { active: { value: true } }),
      ],
    }, []);

    expect(readings.get('measure_temperature.buffer')).toEqual({ value: 41.2, gone: false });
    expect(readings.get('measure_temperature.hotWater')).toEqual({ value: 'garbage', gone: false });
    expect(readings.get('measure_temperature.outside')).toEqual({ value: undefined, gone: true });
    // Without the heat pump role, the compressor is not read
    expect(readings.has('measure_compressor_active')).toBe(false);
  });

  test('a response without any mapped feature clears nothing', () => {
    const readings = featureMapper.readValues({ data: [feature('device.serial', { value: { value: 'x' } })] }, []);
    expect([...readings.values()].every((reading) => !reading.gone)).toBe(true);
  });

  test('displayValue maps API values only for capabilities with a valueMapping', () => {
    expect(featureMapper.displayValue('thermostat_mode.hotWaterOneTimeCharge', true)).toBe('activate');
    expect(featureMapper.displayValue('thermostat_mode.hotWaterOneTimeCharge', false)).toBe('deactivate');
    expect(featureMapper.displayValue('measure_temperature.outside', 3)).toBe(3);
    expect(featureMapper.displayValue('unknown', 3)).toBe(3);
  });

  test('displayValue shows a value that a partial valueMapping does not list as it is', () => {
    expect(featureMapper.displayValue('measure_spf_number.total', 0)).toBeNull();
    expect(featureMapper.displayValue('measure_spf_number.total', 3)).toBe(3);
  });

  test('commandTarget is the first path that produces the capability', () => {
    expect(featureMapper.commandTarget('measure_temperature.buffer').path).toBe(PATHS.BUFFER_TEMP);
    expect(featureMapper.commandTarget('target_temperature.heating')).toMatchObject({
      path: PATHS.HEATING_CIRCUIT_0_TARGET, capability: { command: { name: 'setTemperature' } },
    });
    expect(featureMapper.commandTarget('unknown')).toBeNull();
  });

  test('updatedCommands replaces reported commands and empties disabled features', () => {
    const previous = { a: { x: {} }, b: { y: {} }, c: { z: {} } };
    const commands = featureMapper.updatedCommands({
      data: [feature('a', {}, { commands: { setX: {} } }), feature('b', {}, { isEnabled: false }), feature('d', {})],
    }, previous);

    expect(commands).toEqual({ a: { setX: {} }, b: {}, c: { z: {} } });
    expect(previous.a).toEqual({ x: {} });
  });

  test('updatedCommands keeps known commands when a feature suddenly reports none', () => {
    const previous = { a: { setX: {} }, b: {} };
    const commands = featureMapper.updatedCommands({
      data: [feature('a', {}, { commands: {} }), feature('b', {}, { commands: {} }), feature('c', {}, { commands: {} })],
    }, previous);
    expect(commands).toEqual({ a: { setX: {} }, b: {}, c: {} });
  });

  test('newFeatures lists enabled, connected features that are not known yet', () => {
    expect(featureMapper.newFeatures({
      data: [
        feature('known', {}),
        feature('new', {}),
        feature('new', {}),
        feature('off', {}, { isEnabled: false }),
        feature('gone', { status: { value: 'notConnected' } }),
      ],
    }, ['known'])).toEqual(['new']);
    expect(featureMapper.newFeatures(undefined, [])).toEqual([]);
  });

  test('deviceMetadata reads features, constraints, commands and operating modes', () => {
    const metadata = featureMapper.deviceMetadata(fixture('vitocal_222_features.json'));

    expect(metadata.features).toContain(PATHS.HOT_WATER_TARGET);
    expect(metadata.constraints[PATHS.HOT_WATER_TARGET].temperature).toEqual(expect.objectContaining({ min: expect.any(Number) }));
    expect(Object.keys(metadata.commandMetadata[PATHS.HEATING_CIRCUIT_0_MODE])).toContain('setMode');
    expect(metadata.operatingModes.map((mode) => mode.id)).toEqual(expect.arrayContaining(['dhw', 'dhwAndHeating']));
    expect(metadata.operatingModes.find((mode) => mode.id === 'dhwAndHeating').title).toEqual({ en: 'DHW And Heating' });
  });

  test('deviceMetadata without readable operating modes has none', () => {
    const metadata = featureMapper.deviceMetadata({ data: [feature(PATHS.HEATING_CIRCUIT_0_MODE, { value: { value: 'dhw' } })] });
    expect(metadata).toEqual({
      features: [PATHS.HEATING_CIRCUIT_0_MODE], constraints: {}, commandMetadata: {}, operatingModes: [],
    });
  });

  test('a mapper can work on another configuration', () => {
    const custom = new FeatureMapper({
      PATHS: { X: 'x.y' },
      FEATURES: { 'x.y': { capabilities: [{ capabilityName: 'measure_x', propertyPath: 'value.value', capabilityOptions: {} }] } },
    });
    expect(custom.capabilitiesFor(['x.y'], []).map(({ capability }) => capability.capabilityName)).toEqual(['measure_x']);
    expect(custom.readValues({ data: [feature('x.y', { value: { value: 7 } })] }, []).get('measure_x').value).toBe(7);
  });
});

describe('a value shown twice', () => {
  const ROOM = 'measure_temperature.circuit0_room';
  const options = (capabilities) => featureMapper.optionsFor(ROOM, config.PATHS.HEATING_CIRCUIT_0_ROOM_TEMPERATURE, undefined, { capabilities });

  test('the circuit\'s room temperature is hidden from the device view where the standard one shows it', () => {
    expect(options(['measure_temperature', ROOM])).toMatchObject({ uiComponent: null, preventInsights: false, preventTag: false });
    // Without the standard room temperature it is shown as before
    expect(options([ROOM]).uiComponent).toBe('sensor');
    // Without the device's capabilities nothing is decided
    expect(featureMapper.optionsFor(ROOM, config.PATHS.HEATING_CIRCUIT_0_ROOM_TEMPERATURE, undefined, {})).not.toHaveProperty('uiComponent');
  });
});

test('a fallback path can title its value differently: the inverter\'s output is the compressor\'s power only', () => {
  expect(featureMapper.optionsFor('measure_power', config.PATHS.POWER_CONSUMPTION, undefined).title.en).toBe('Power consumption');
  expect(featureMapper.optionsFor('measure_power', config.PATHS.INVERTER_POWER, undefined).title).toMatchObject({
    en: 'Power consumption (compressor)', de: 'Leistungsaufnahme (Verdichter)',
  });
});

describe('the standard thermostat only for a room set point', () => {
  const NORMAL = config.PATHS.HEATING_CIRCUIT_0_TARGET;
  const NORMAL_E3 = config.PATHS.HEATING_CIRCUIT_0_TARGET_E3;
  const CURVE = config.PATHS.HEATING_CIRCUIT_0_CURVE;
  const ROOM = config.PATHS.HEATING_CIRCUIT_0_ROOM_TEMPERATURE;
  const limits = (path, max) => ({ [path]: { targetTemperature: { min: 3, max, stepping: 1 } } });
  const names = (features, constraints) => featureMapper.capabilitiesFor(features, [], [], constraints)
    .map(({ capability }) => capability.capabilityName);
  const produced = (features, constraints) => featureMapper.isProduced('target_temperature', features, () => true, constraints);

  test('a heating curve or a room sensor makes it a room set point, whatever its limits', () => {
    expect(isRoomSetPoint({ features: [NORMAL, CURVE], constraints: limits(NORMAL, 82) })).toBe(true);
    expect(isRoomSetPoint({ features: [NORMAL, ROOM], constraints: undefined })).toBe(true);
  });

  test('without either, the maximum decides: room temperatures up to 37 °C', () => {
    expect(isRoomSetPoint({ features: [NORMAL], constraints: limits(NORMAL, 37) })).toBe(true);
    expect(isRoomSetPoint({ features: [NORMAL], constraints: limits(NORMAL, 38) })).toBe(false);
    expect(isRoomSetPoint({ features: [NORMAL_E3], constraints: limits(NORMAL_E3, 82) })).toBe(false);
    // Limits of a program the device does not store count for nothing
    expect(isRoomSetPoint({ features: [NORMAL], constraints: limits(NORMAL_E3, 30) })).toBeUndefined();
    expect(isRoomSetPoint({ features: [NORMAL], constraints: {} })).toBeUndefined();
  });

  test('the heating set point always; the standard thermostat only where it is a room set point', () => {
    expect(names([NORMAL], limits(NORMAL, 30))).toEqual(expect.arrayContaining(['target_temperature', 'target_temperature.heating']));
    expect(names([NORMAL], limits(NORMAL, 82))).toContain('target_temperature.heating');
    expect(names([NORMAL], limits(NORMAL, 82))).not.toContain('target_temperature');
    expect(names([NORMAL, CURVE], limits(NORMAL, 82))).toContain('target_temperature');
  });

  test('unknown limits add it to no device and take it from none', () => {
    expect(names([NORMAL], undefined)).not.toContain('target_temperature');
    expect(produced([NORMAL], undefined)).toBe(true);
    expect(produced([NORMAL], limits(NORMAL, 30))).toBe(true);
    expect(produced([NORMAL], limits(NORMAL, 82))).toBe(false);
    expect(produced([], limits(NORMAL, 30))).toBe(false);
  });

  test('the heating set point is shown where the device has no standard thermostat, as a thermostat', () => {
    const options = (capabilities) => featureMapper.optionsFor('target_temperature.heating', NORMAL, limits(NORMAL, 82), { capabilities });
    expect(options(['target_temperature', 'target_temperature.heating']).uiComponent).toBeNull();
    expect(options(['target_temperature.heating'])).toMatchObject({ uiComponent: 'thermostat', min: 3, max: 82 });
  });
});

describe('mergeOperatingModes', () => {
  const mode = (id) => ({ id, title: { en: id } });

  test('keeps the supported current values in their order and adds the device\'s other modes', () => {
    expect(mergeOperatingModes([mode('dhw'), mode('heating'), mode('standby')], [mode('standby'), mode('dhw'), mode('forcedNormal')]))
      .toEqual([mode('dhw'), mode('standby'), mode('forcedNormal')]);
  });

  test('adds each device mode once', () => {
    expect(mergeOperatingModes([], [mode('dhw'), mode('dhw')])).toEqual([mode('dhw')]);
  });
});
