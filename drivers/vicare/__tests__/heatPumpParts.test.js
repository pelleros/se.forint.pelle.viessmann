/* eslint-env jest */

'use strict';

// A heat pump that is several Viessmann devices, a Vitocal 200-A of the OBNG series: pairing lists
// its system controller and its outdoor unit as two ViCare devices, the heating circuit and the
// hot water come from the system controller, and each shows only what it knows. Of the values that
// are read for them, other models follow only the valve, and only heat pumps that do not report hot
// water charging (heatPumpHotWater.test.js).

// eslint-disable-next-line global-require
jest.mock('homey-oauth2app', () => require('../../../test/helpers/fakeHomeyOAuth2App'));

const { isDeepStrictEqual } = require('util');
const ViessmannDevice = require('../device');
const { PATHS } = require('../config');
const { heatingNow, operatingState, statusText } = require('../config/state');
const { featureMapper } = require('../featureMapper');
const { readDeviceMetadata } = require('../deviceMetadata');
const { inferRoles, effectiveRoles } = require('../roles');
const { deviceName } = require('../pairSession');
const { withinPlan } = require('../pollPlan');
const { isOutdoorUnit } = require('../heatPumpParts');
const { featureReader: reader } = require('../../../test/helpers/featureReader');
const { loadFixtureDevices, findFixtureDevice } = require('../../../test/helpers/fixtureDevices');
const {
  clone, respond, extraHomey, addExtraDevice,
} = require('../../../test/helpers/extraDevices');
const { APP_LANGUAGES } = require('../../../test/helpers/languages');

const INSTALLATION_ID = 900001;
const GATEWAY_SERIAL = '9999000000000001';
const KEY = `${INSTALLATION_ID}-${GATEWAY_SERIAL}`;
const CONTROLLER_FIXTURE = 'pyvicare/Vitocal200A_SystemController';
const OUTDOOR_FIXTURE = 'pyvicare/Vitocal200A_OutdoorUnit';

const DEVICES = {
  controller: {
    id: '0', deviceType: 'systemController', modelId: 'OBNG_SCU_02', roles: ['type:OBNG', 'type:product;SystemController'],
  },
  outdoor: {
    id: '1', deviceType: 'outdoorUnit', modelId: 'OBNG_OCU', roles: ['type:OBNG', 'type:product;OutdoorUnitMonoAir'],
  },
  indoor: {
    id: '2', deviceType: 'indoorUnit', modelId: 'OBNG_HIOU', roles: ['type:OBNG'],
  },
  hems: {
    id: 'HEMS', deviceType: 'hems', modelId: 'OBNG_HEMS_14', roles: ['type:OBNG'],
  },
  room: {
    id: 'RoomControl-1', deviceType: 'roomControl', modelId: 'OBNG_RoomControl_One_01', roles: [],
  },
  zigbee: {
    id: 'zigbee-1', deviceType: 'zigbee', modelId: 'OBNG_RadiatorActuator_00', roles: ['type:radiator'],
  },
};
const FIXTURES = { 0: CONTROLLER_FIXTURE, 1: OUTDOOR_FIXTURE, 'RoomControl-1': 'pyvicare/RoomControlOne' };

// A login whose account has these devices; `change` changes a device's features first
function accountClient(devices = Object.values(DEVICES), change = () => {}) {
  const dumps = Object.fromEntries(Object.entries(FIXTURES).map(([id, name]) => {
    const dump = clone(findFixtureDevice(name).features);
    change(id, (feature) => dump.data.find((item) => item.feature === feature));
    return [id, dump];
  }));
  return {
    getInstallations: jest.fn(async () => ({
      data: [{
        id: INSTALLATION_ID,
        gateways: [{
          serial: GATEWAY_SERIAL, installationId: INSTALLATION_ID, gatewayType: 'SCU_1000', devices: clone(devices),
        }],
      }],
    })),
    getFeatures: jest.fn(async ({ deviceId, filter }) => {
      if (!dumps[deviceId]) throw new Error(`Not read by the app: ${deviceId}`);
      return respond(dumps[deviceId], filter);
    }),
    executeCommand: jest.fn(async () => ({ data: { success: true } })),
  };
}

// Adds the ViCare devices of the account from their device list entries, as Homey does
async function addViCareDevices(setup, client) {
  const devices = [];
  setup.vicare.getDevices = () => devices;
  for (const entry of await setup.vicare.onPairListDevices({ oAuth2Client: client })) {
    const device = new ViessmannDevice();
    Object.assign(device, {
      driver: setup.vicare,
      homey: setup.homey,
      oAuth2Client: client,
      __store: clone({ ...entry.store, OAuth2SessionId: 'session-1' }),
      __data: clone(entry.data),
      __settings: { heatingCircuit: 'auto', pollInterval: 'auto', eventLog: 'off' },
      setWarning: jest.fn(async () => {}),
      unsetWarning: jest.fn(async () => {}),
      getName: () => entry.name,
    });
    for (const capability of entry.capabilities) await device.addCapability(capability);
    devices.push(device);
    await device.onOAuth2Init();
    await device._firstPoll;
  }
  return devices;
}

const shown = (device, names) => Object.fromEntries(names.map((name) => [name, device.getCapabilityValue(name)]));

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('pairing', () => {
  test('lists the system controller as the heat pump and the outdoor unit, and nothing else of the account', async () => {
    const { vicare } = extraHomey();
    const client = accountClient();
    const listed = await vicare.onPairListDevices({ oAuth2Client: client });
    expect(listed.map(({ name, data }) => [name, data])).toEqual([
      ['Viessmann heat pump', { id: `${KEY}-0` }],
      ['Outdoor unit', { id: `${KEY}-1` }],
    ]);
    // One read each; the indoor unit, the energy management and the radio devices are not read
    expect(client.getFeatures.mock.calls.map(([{ deviceId }]) => deviceId)).toEqual(['0', '1']);
    expect(Object.keys(listed[0].store)).toEqual([
      'installationId', 'gatewaySerial', 'deviceId', 'roles', 'features', 'constraints', 'operatingModes', 'heatingCircuitId', 'commandMetadata', 'version',
    ]);
    expect(listed.map(({ store }) => store.roles)).toEqual([DEVICES.controller.roles, DEVICES.outdoor.roles]);
    expect(listed[0].capabilities.length).toBeGreaterThan(35);
  });

  test('an account with only an indoor unit and energy management gets the message with what it has', async () => {
    const { vicare, extra } = extraHomey();
    const client = accountClient([DEVICES.indoor, DEVICES.hems, DEVICES.zigbee]);
    await expect(vicare.onPairListDevices({ oAuth2Client: client })).rejects.toThrow(
      'This Viessmann account has no heating device the app can add (found: indoorUnit OBNG_HIOU, hems OBNG_HEMS_14, zigbee OBNG_RadiatorActuator_00).',
    );
    await expect(extra.circuit.onPairListDevices({ oAuth2Client: client })).rejects.toThrow('no heating circuit the app can add');
    expect(client.getFeatures).not.toHaveBeenCalled();
  });

  test('the heating circuit and the hot water are listed from the system controller, with short names', async () => {
    const { extra } = extraHomey();
    const client = accountClient();
    const listed = {};
    for (const kind of ['circuit', 'hotWater', 'room']) listed[kind] = await extra[kind].onPairListDevices({ oAuth2Client: client });
    expect(listed.circuit.map(({ name, data }) => [name, data.id])).toEqual([['Heating circuit 1', `${KEY}-0-circuit-0`]]);
    expect(listed.hotWater.map(({ name, data }) => [name, data.id])).toEqual([['Hot water', `${KEY}-0-hotwater`]]);
    expect(listed.room.length).toBeGreaterThan(0);
    expect(client.getFeatures.mock.calls.map(([{ deviceId }]) => deviceId)).toEqual(['0', '0', 'RoomControl-1']);
  });

  test('both have a name of their own in every language; a product name or a role goes first', () => {
    const names = APP_LANGUAGES.map((language) => {
      // eslint-disable-next-line global-require, import/no-dynamic-require
      const locale = require(`../../../locales/${language}.json`);
      const t = (key) => key.split('.').reduce((node, part) => node[part], locale);
      const { heat_pump: heatPump, outdoor_unit: outdoorUnit } = locale.pair.device_name;
      expect([deviceName(DEVICES.controller, [], t), deviceName(DEVICES.outdoor, [], t)]).toEqual([heatPump, outdoorUnit]);
      return outdoorUnit;
    });
    expect(new Set(names).size).toBe(APP_LANGUAGES.length);
    expect(names).toContain('Utedel');
    const t = (key) => key;
    expect(deviceName({ ...DEVICES.controller, modelId: 'E3_Vitocal_200' }, [], t)).toBe('Viessmann Vitocal 200');
    expect(deviceName({ ...DEVICES.controller, roles: ['type:boiler'] }, [], t)).toBe('pair.device_name.boiler');
    expect(deviceName({ ...DEVICES.outdoor, roles: ['type:heatpump'] }, [], t)).toBe('pair.device_name.outdoor_unit');
    expect(deviceName(DEVICES.outdoor, ['pair.device_name.outdoor_unit'], t)).toBe('pair.device_name.outdoor_unit 2');
  });
});

describe('values', () => {
  test.each([
    [CONTROLLER_FIXTURE, DEVICES.controller.roles, []],
    [OUTDOOR_FIXTURE, DEVICES.outdoor.roles, ['type:heatpump']],
  ])('%s: the roles of the account give the same values as none', (name, roles, inferred) => {
    const { features: dump } = findFixtureDevice(name);
    const { features, constraints } = readDeviceMetadata(dump, 'auto');
    expect(inferRoles(features, dump.data)).toEqual(inferred);
    const capabilities = (stored) => featureMapper.capabilitiesFor(features, effectiveRoles(stored, inferred), ['diagnostic'], constraints)
      .map(({ capability }) => capability.capabilityName);
    expect(capabilities(roles)).toEqual(capabilities([]));
    // Nor would the heat pump's own role tag add one
    expect(capabilities([...roles, 'type:heatpump'])).toEqual(capabilities(roles));
  });

  test('the system controller shows the heating, the outdoor unit the compressor', async () => {
    const [controller, outdoor] = await addViCareDevices(extraHomey(), accountClient());
    expect(shown(controller, [
      'target_temperature', 'thermostat_mode.heating', 'target_temperature.hotWater', 'measure_temperature.hotWater', 'measure_temperature.outside',
      'measure_temperature.circuit0_supply', 'measure_power', 'measure_heating_active', 'measure_operating_state', 'alarm_problem',
    ])).toEqual({
      target_temperature: 20,
      'thermostat_mode.heating': 'heating',
      'target_temperature.hotWater': 50,
      'measure_temperature.hotWater': 51.4,
      'measure_temperature.outside': 17.7,
      'measure_temperature.circuit0_supply': 26.5,
      measure_power: 0,
      measure_heating_active: false,
      measure_operating_state: 'standby',
      alarm_problem: false,
    });
    expect(shown(outdoor, [
      'measure_compressor_active', 'measure_compressor_number.compressorStarts', 'measure_compressor_number.compressorHours',
      'measure_pressure.system', 'measure_heating_active', 'measure_operating_state',
    ])).toEqual({
      measure_compressor_active: false,
      'measure_compressor_number.compressorStarts': 2,
      'measure_compressor_number.compressorHours': 1,
      'measure_pressure.system': 1.2,
      measure_heating_active: false,
      measure_operating_state: 'standby',
    });
    for (const device of [controller, outdoor]) expect(device.removeCapability).not.toHaveBeenCalled();
  });

  test('only one of the two counts in Homey Energy: the system controller has the whole consumption', async () => {
    const [controller, outdoor] = await addViCareDevices(extraHomey(), accountClient());
    expect([controller, outdoor].map((device) => device.hasCapability('measure_power'))).toEqual([true, false]);
  });

  test('a hot water charge shows as hot water on the system controller; the outdoor unit does not say what it heats', async () => {
    const client = accountClient(undefined, (id, feature) => {
      if (id === '0') {
        Object.assign(feature(PATHS.HEAT_OUTPUT), { timestamp: new Date().toISOString() }).properties.value.value = 4.2;
        feature(PATHS.VALVE_POSITION).properties.value.value = 'domesticHotWater';
      } else if (id === '1') {
        const { active, phase } = feature(PATHS.COMPRESSOR).properties;
        [active.value, phase.value] = [true, 'heating'];
      }
    });
    const [controller, outdoor] = await addViCareDevices(extraHomey(), client);
    const names = ['measure_heating_active', 'measure_operating_state', 'measure_status_text'];
    expect(Object.values(shown(controller, names))).toEqual([true, 'hotWater', 'Hot water · 51.4 °C']);
    expect(Object.values(shown(outdoor, names))).toEqual([true, null, null]);
  });
});

describe('the operating state of a system controller', () => {
  const NORMAL = 'normalHeating';
  // [heating now, operating state] by its heat output (kW), valve, program and consumption (kW)
  const states = ({
    output = 0, valve = 'climateCircuitOne', program = NORMAL, power = 0, extra = {},
  }) => {
    const features = {
      [PATHS.HEATING_ROD]: { active: { value: false } },
      [PATHS.HEAT_OUTPUT]: { value: { value: output } },
      [PATHS.VALVE_POSITION]: { value: { value: valve } },
      [PATHS.HEATING_CIRCUIT_0_PROGRAM]: { value: { value: program } },
      [PATHS.POWER_CONSUMPTION]: { value: { value: power } },
      ...extra,
    };
    const context = { reports: (path) => path in features, features: Object.keys(features) };
    return [heatingNow(reader(features), context), operatingState(reader(features), context)];
  };

  test.each([
    ['heats the first circuit', { output: 3 }, [true, 'heating']],
    ['heats hot water', { output: 3, valve: 'domesticHotWater' }, [true, 'hotWater']],
    ['heats hot water while a cooling program is active', { output: 3, valve: 'domesticHotWater', program: 'normalCooling' }, [true, 'hotWater']],
    ['is on standby, the valve left on hot water', { valve: 'domesticHotWater', power: 0.02 }, [false, 'standby']],
    // The position of the second circuit is also the one of a defrost
    ['heats the second circuit or defrosts', { output: 3, valve: 'climatCircuitTwoDefrost' }, [true, null]],
    ['may defrost', { valve: 'climatCircuitTwoDefrost', power: 1.1 }, [false, null]],
    ['is on standby in that position: it uses no power', { valve: 'climatCircuitTwoDefrost' }, [false, 'standby']],
    ['is in a position the app does not know', { output: 3, valve: 'somethingNew' }, [true, null]],
    ['reports no position now', { output: 3, valve: null }, [true, null]],
    // The heat output may then be cooling
    ['may cool', { output: 3, program: 'comfortCooling' }, [null, null]],
    ['may cool, without an output', { power: 0.9, program: 'normalCooling' }, [false, null]],
    ['has a cooling program but uses no power', { program: 'normalCooling' }, [false, 'standby']],
    ['saves energy instead of cooling', { output: 3, program: 'normalCoolingEnergySaving' }, [true, 'heating']],
  ])('%s', (_, reported, expected) => {
    expect(states(reported)).toEqual(expected);
  });

  test('the status text leaves out a state it does not know', () => {
    const features = {
      [PATHS.HEATING_ROD]: { active: { value: false } },
      [PATHS.HEAT_OUTPUT]: { value: { value: 3 } },
      [PATHS.VALVE_POSITION]: { value: { value: 'climatCircuitTwoDefrost' } },
      [PATHS.HOT_WATER_TEMP]: { value: { value: 51.4 } },
    };
    expect(statusText(reader(features), { language: 'en', features: Object.keys(features) })).toBe('hot water 51.4 °C');
  });

  test('a device that reports a compressor, a burner or charging is no system controller: its state is never empty', () => {
    for (const [valve, state] of [['domesticHotWater', 'hotWater'], ['climatCircuitTwoDefrost', 'heating']]) {
      expect(states({ valve, output: 3, extra: { [PATHS.COMPRESSOR]: { active: { value: true }, phase: { value: 'heating' } } } })).toEqual([true, state]);
      expect(states({ valve, power: 1, extra: { [PATHS.COMPRESSOR]: { active: { value: false }, phase: { value: 'off' } } } })).toEqual([false, 'standby']);
      expect(states({ valve, extra: { [PATHS.BURNER]: { active: { value: true } } } })).toEqual([true, 'heating']);
      expect(states({ valve, output: 3, extra: { [PATHS.HOT_WATER_CHARGING]: { active: { value: false } } } })).toEqual([true, 'heating']);
    }
  });
});

describe('the other models', () => {
  const others = loadFixtureDevices().filter(({ name }) => ![CONTROLLER_FIXTURE, OUTDOOR_FIXTURE].includes(name));
  // The heat pumps whose operating state follows the valve: they report it, but no charging
  const FOLLOW_VALVE = ['Vitocal222S', 'Vitocal250A', 'Vitocal250A_NoiseReduction', 'Vitocal250A_TwoCircuits', 'Vitocal252A'].map((name) => `pyvicare/${name}`);
  const STATE_VALUES = ['measure_operating_state', 'measure_status_text'];
  // Every value of a fixture, with its compressor running or not
  function values({ features, identity }, running, change) {
    const dump = clone(features);
    const feature = (path) => dump.data.find((item) => item.feature === path && item.isEnabled);
    const compressor = feature(PATHS.COMPRESSOR);
    if (compressor?.properties?.active) compressor.properties.active.value = running;
    change(feature, dump);
    const metadata = readDeviceMetadata(dump, 'auto');
    const roles = effectiveRoles(identity.roles, inferRoles(metadata.features, dump.data));
    return featureMapper.readValues(dump, roles, { features: metadata.features, language: 'en' });
  }
  // The capabilities whose values differ
  const differing = (some, other) => [...new Set([...some.keys(), ...other.keys()])].filter((name) => !isDeepStrictEqual(some.get(name), other.get(name)));

  test('five report the valve, and none is an outdoor unit', () => {
    const reports = (path) => others.filter(({ features }) => features.data.some((item) => item.feature === path && item.isEnabled)).map(({ name }) => name);
    expect(reports(PATHS.VALVE_POSITION).sort()).toEqual(FOLLOW_VALVE);
    expect(reports(PATHS.SYSTEM_OUTSIDE_TEMP)).toEqual([]);
    expect(others.filter(({ features }) => isOutdoorUnit(readDeviceMetadata(features, 'auto').features))).toEqual([]);
    expect(isOutdoorUnit(undefined)).toBe(false);
  });

  test.each(others.map((fixture) => [fixture.name, fixture]))('%s: the valve changes nothing but the state while it heats hot water', (name, fixture) => {
    const followed = [];
    for (const running of [true, false]) {
      const without = values(fixture, running, (feature, dump) => {
        dump.data = dump.data.filter((item) => item.feature !== PATHS.VALVE_POSITION);
      });
      const heats = without.get('measure_heating_active').value;
      for (const position of ['domesticHotWater', 'climateCircuitOne', 'climatCircuitTwoDefrost']) {
        const shownValues = values(fixture, running, (feature) => {
          const valve = feature(PATHS.VALVE_POSITION);
          if (valve) valve.properties.value.value = position;
        });
        const follows = FOLLOW_VALVE.includes(name) && heats && position === 'domesticHotWater';
        expect(differing(shownValues, without)).toEqual(follows ? STATE_VALUES : []);
        if (!follows) continue;
        followed.push(running);
        expect([without, shownValues].map((shownBy) => shownBy.get('measure_operating_state').value)).toEqual(['heating', 'hotWater']);
        expect(shownValues.get('measure_status_text').value).toMatch(/^Hot water · /);
      }
    }
    // Each of them does while its compressor runs, and no other model does
    expect(followed.includes(true)).toBe(FOLLOW_VALVE.includes(name));
  });

  test('a heating system\'s own outside sensor goes first; the other one stands in for it', () => {
    const fixture = findFixtureDevice('pyvicare/Vitocal250A');
    const system = { feature: PATHS.SYSTEM_OUTSIDE_TEMP, isEnabled: true, properties: { status: { value: 'connected' }, value: { value: -40 } } };
    const outside = (change) => values(fixture, false, change).get('measure_temperature.outside').value;
    expect(outside((feature, dump) => dump.data.unshift(system))).toBe(12.2);
    expect(outside((feature, dump) => {
      feature(PATHS.OUTSIDE_TEMP).properties.status.value = 'notConnected';
      dump.data.push(system);
    })).toBe(-40);
  });
});

// Simulates a whole day with every device, which takes about 5 seconds in CI: Jest's usual limit
const WHOLE_DAY_TIMEOUT = 30 * 1000;

test('the heat pump, its outdoor unit, the add-ons and the rooms stay within the daily API calls', async () => {
  jest.useFakeTimers({ now: Date.parse('2026-12-27T00:00:00Z') });
  jest.spyOn(Math, 'random').mockReturnValue(0.5);
  const setup = extraHomey();
  Object.assign(setup.homey, { setTimeout, clearTimeout });
  const client = accountClient();
  const devices = await addViCareDevices(setup, client);
  for (const kind of ['circuit', 'hotWater', 'room']) {
    for (const entry of await setup.extra[kind].onPairListDevices({ oAuth2Client: client })) await addExtraDevice(setup, kind, entry, client);
  }

  // Automatic: every 4 minutes each, and the rooms every 15 minutes
  for (const device of devices) expect(setup.vicare._calculatePollInterval(device)).toBe(4 * 60 * 1000);
  const planned = setup.vicare.plannedCallsPerDay('session-1');
  expect(planned).toBe(2 * 360 + 96);
  expect(withinPlan(planned)).toBe(true);

  client.getFeatures.mockClear();
  await jest.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
  const calls = (deviceId) => client.getFeatures.mock.calls.filter(([request]) => request.deviceId === deviceId).length;
  // A little more than planned at most: an add-on that joins may bring the next poll forward once
  expect(client.getFeatures.mock.calls.length).toBeLessThanOrEqual(planned + 3);
  expect([calls('0') >= 355, calls('1') >= 355, calls('RoomControl-1') >= 95]).toEqual([true, true, true]);
}, WHOLE_DAY_TIMEOUT);
