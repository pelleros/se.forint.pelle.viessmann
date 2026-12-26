/* eslint-env jest */

'use strict';

// The standard thermostat, the program picker, holiday, hot water settings, what the device is
// doing now (heating now, operating state, status text) and that writes count against the
// account's allowance: per fixture
// device, through the real driver, device and config. The modules have their own tests
// (config.modes, config.program, config.state, derivedCapabilities, capabilityWrites, holiday,
// commands, flowHandlers).

// eslint-disable-next-line global-require
jest.mock('homey-oauth2app', () => require('../../../test/helpers/fakeHomeyOAuth2App'));

const ViessmannDriver = require('../driver');
const ViessmannDevice = require('../device');
const config = require('../config');
const { programsFor, PROGRAMS, ECO_PROGRAM } = require('../config/program');
const { featureMapper } = require('../featureMapper');
const { resolveCircuitPath } = require('../heatingCircuit');
const { MODE_TITLES } = require('../config/modes');
const { findFixtureDevice } = require('../../../test/helpers/fixtureDevices');
const { APP_LANGUAGES } = require('../../../test/helpers/languages');
const { pickerSteps } = require('../../../test/helpers/pickerSteps');
const en = require('../../../locales/en.json');
const APP_MANIFEST = require('../../../app.json');
const { WRITE_BURST_LIMIT } = require('../../../lib/apiQuota');

const { PATHS } = config;
const clone = (value) => JSON.parse(JSON.stringify(value));

// Returns only the requested features, like the API does for ?filter=
function respond(dump, filter) {
  if (filter === undefined) return clone(dump);
  const requested = filter.split(',');
  return { ...clone(dump), data: dump.data.filter((item) => requested.includes(item.feature)).map(clone) };
}

// A translation lookup like Homey's, from the English locale file
const translate = (key) => key.split('.').reduce((node, part) => node?.[part], en) ?? key;

/*
  Pairs a fixture device the way pairing does and starts it (including its first, filtered poll),
  with a driver whose Flow cards record their calls.
*/
async function pairedDevice(name, { language = 'en', change } = {}) {
  const { features, identity } = findFixtureDevice(name);
  const dump = clone(features);
  if (change) change(dump);
  const driver = new ViessmannDriver();
  driver.homey.manifest = { version: '2.0.0' };
  const cards = {};
  const listeners = {};
  const card = (id) => {
    cards[id] = {
      trigger: jest.fn(async () => {}),
      registerRunListener: (listener) => {
        listeners[id] = listener;
      },
      registerArgumentAutocompleteListener: (arg, listener) => {
        listeners[`${id}:${arg}`] = listener;
      },
    };
    return cards[id];
  };
  driver.homey.flow = { getDeviceTriggerCard: card, getConditionCard: card, getActionCard: card };
  await driver._registerTriggerCards();
  driver._registerFlowCards();

  const device = new ViessmannDevice();
  device.driver = driver;
  device.__store = {
    installationId: identity.installationId,
    gatewaySerial: identity.gatewaySerial,
    deviceId: identity.deviceId,
    roles: identity.roles,
    ...driver._readDeviceMetadata(clone(dump)),
    version: '2.0.0',
  };
  device.__data = { id: `${identity.installationId}-${identity.gatewaySerial}-${identity.deviceId}` };
  device.__settings = { heatingCircuit: 'auto' };
  device.oAuth2Client = {
    getFeatures: jest.fn(async ({ filter }) => respond(dump, filter)),
    executeCommand: jest.fn(async () => ({ data: { success: true } })),
  };
  // As on Homey: the app's manifest holds its own capabilities (the operating state's titles)
  device.homey = { __: translate, i18n: { getLanguage: () => language }, manifest: APP_MANIFEST };
  await device.onOAuth2Init();
  await device._firstPoll;
  await driver._stopPolling(device.getPollingKey());
  return {
    driver, device, cards, listeners, dump,
  };
}

const commandsSent = (device) => device.oAuth2Client.executeCommand.mock.calls.map(([call]) => [call.feature, call.command, call.body]);

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('standard thermostat mode', () => {
  test('off keeps hot water on where the device can, and is standby only where it cannot', async () => {
    const { device } = await pairedDevice('vitocal_222');
    expect(device.getCapabilityValue('thermostat_mode')).toBe('heat');
    expect(device.getCapabilityOptions('thermostat_mode').values.map((value) => value.id)).toEqual(['heat', 'off']);
    expect(device.getCapabilityOptions('thermostat_mode').uiComponent).toBeNull();

    await device.__listeners.get('thermostat_mode')('off');

    expect(commandsSent(device)).toEqual([['heating.circuits.0.operating.modes.active', 'setMode', { mode: 'dhw' }]]);
    expect(device.getCapabilityValue('thermostat_mode')).toBe('off');
    expect(device.getCapabilityValue('thermostat_mode.heating')).toBe('dhw');

    const { device: boiler } = await pairedDevice('vitodens_200_e3');
    await boiler.__listeners.get('thermostat_mode')('off');
    expect(commandsSent(boiler)).toEqual([['heating.circuits.0.operating.modes.active', 'setMode', { mode: 'standby' }]]);
  });

  test('heat sets hot water and heating, and keeps a mode that already heats', async () => {
    const { device } = await pairedDevice('vitocal_222');
    await device.writeCapability('thermostat_mode', 'heat');
    expect(commandsSent(device)).toEqual([]);

    device.__values.set('thermostat_mode.heating', 'dhw');
    device.__values.set('thermostat_mode', 'off');
    await device.__listeners.get('thermostat_mode')('heat');
    expect(commandsSent(device)).toEqual([['heating.circuits.0.operating.modes.active', 'setMode', { mode: 'dhwAndHeating' }]]);
  });

  test('a mode the device does not have is refused in the user\'s language, and nothing is sent', async () => {
    const { device } = await pairedDevice('vitocal_222');
    await expect(device.writeCapability('thermostat_mode', 'cool')).rejects.toThrow(en.flow.mode_not_available);
    await expect(device.writeCapability('thermostat_mode', 'party')).rejects.toThrow(en.flow.mode_not_available);
    expect(commandsSent(device)).toEqual([]);
  });

  test('setting the operating mode shows the standard mode at once, without an API call', async () => {
    const { device, listeners } = await pairedDevice('vitocal_222');
    device.oAuth2Client.getFeatures.mockClear();

    await listeners['set-operating-mode']({ device, mode: 'dhw' });
    expect(device.getCapabilityValue('thermostat_mode.heating')).toBe('dhw');
    expect(device.getCapabilityValue('thermostat_mode')).toBe('off');
    expect(device.getCapabilityValue('measure_status_text')).toBe('Heating · compressor 42 % · hot water 49.4 °C');

    await device.__listeners.get('thermostat_mode.heating')('dhwAndHeating');
    expect(device.getCapabilityValue('thermostat_mode')).toBe('heat');
    expect(device.oAuth2Client.getFeatures).not.toHaveBeenCalled();
  });

  test('setting the standard mode shows the operating mode at once, and keeps one that already fits', async () => {
    const { device } = await pairedDevice('vitocal_222');
    await device.writeCapability('thermostat_mode', 'off');
    expect(device.getCapabilityValue('thermostat_mode.heating')).toBe('dhw');

    device.__values.set('thermostat_mode.heating', 'standby');
    await device.writeCapability('thermostat_mode', 'off');
    expect(device.getCapabilityValue('thermostat_mode.heating')).toBe('standby');
    expect(commandsSent(device)).toHaveLength(1);
  });

  test('a mode without a standard equivalent shows the standard mode the next poll will show', async () => {
    const { device, listeners, dump } = await pairedDevice('vitocal_222', {
      change: (features) => {
        const mode = features.data.find((item) => item.feature === PATHS.HEATING_CIRCUIT_0_MODE);
        mode.commands.setMode.params.mode.constraints.enum.push('quiet');
      },
    });
    await listeners['set-operating-mode']({ device, mode: 'quiet' });
    expect(device.getCapabilityValue('thermostat_mode.heating')).toBe('quiet');
    const shownAtOnce = device.getCapabilityValue('thermostat_mode');

    const polled = clone(dump);
    polled.data.find((item) => item.feature === PATHS.HEATING_CIRCUIT_0_MODE).properties.value.value = 'quiet';
    await device.onFeaturesUpdated(polled, false);
    expect(device.getCapabilityValue('thermostat_mode')).toBe(shownAtOnce);
    expect(shownAtOnce).toBeNull();
  });
});

describe('standard thermostat set point and room temperature', () => {
  test('mirror the heating set point (with the API\'s limits) and the room sensor; the room value logs no Insights', async () => {
    const { device } = await pairedDevice('vitodens_200_e3');
    expect(device.getCapabilityValue('target_temperature')).toBe(device.getCapabilityValue('target_temperature.heating'));
    expect(device.getCapabilityOptions('target_temperature')).toMatchObject({ min: 3, max: 37, step: 1 });
    expect(device.getCapabilityValue('measure_temperature')).toBe(device.getCapabilityValue('measure_temperature.circuit0_room'));
    expect(device.getCapabilityOptions('measure_temperature')).toMatchObject({ preventInsights: true, preventTag: true });

    await device.__listeners.get('target_temperature')(19);
    expect(commandsSent(device)).toEqual([['heating.circuits.0.operating.programs.normal', 'setTemperature', { targetTemperature: 19 }]]);
    // Both show the new set point right away
    expect(device.getCapabilityValue('target_temperature')).toBe(19);
    expect(device.getCapabilityValue('target_temperature.heating')).toBe(19);
  });

  test('a device without a room sensor gets no room temperature (never a supply or outside temperature)', async () => {
    const { device } = await pairedDevice('vitocal_222');
    expect(device.hasCapability('target_temperature')).toBe(true);
    expect(device.hasCapability('measure_temperature')).toBe(false);
  });

  test('newer devices write the set point to their own program', async () => {
    jest.useFakeTimers();
    const { device, listeners } = await pairedDevice('pyvicare/Vitocal250A');
    expect(device.getCapabilityValue('target_temperature.heating')).toBe(20);
    expect(device.getCapabilityOptions('target_temperature.heating')).toMatchObject({ min: 3, max: 37 });

    await device.__listeners.get('target_temperature')(21);
    // The same command again: sent 10 seconds after the first (see "write limits")
    const flow = listeners['set-heating-thermostat']({ device, temperature: 22 });
    await jest.advanceTimersByTimeAsync(10 * 1000);
    await flow;

    expect(commandsSent(device)).toEqual([
      ['heating.circuits.0.operating.programs.normalHeating', 'setTemperature', { targetTemperature: 21 }],
      ['heating.circuits.0.operating.programs.normalHeating', 'setTemperature', { targetTemperature: 22 }],
    ]);
  });

  test('a write that does not change the value sends nothing (e.g. a voice assistant repeating it)', async () => {
    const { device } = await pairedDevice('vitocal_222');
    await device.__listeners.get('target_temperature')(device.getCapabilityValue('target_temperature'));
    await device.__listeners.get('target_temperature.hotWater')(device.getCapabilityValue('target_temperature.hotWater'));
    expect(commandsSent(device)).toEqual([]);
  });
});

describe('program picker', () => {
  test('offers only the programs the device has', async () => {
    expect(programsFor([PATHS.HEATING_CIRCUIT_0_TARGET_E3, PATHS.HEATING_CIRCUIT_0_COMFORT_E3]).map((program) => program.id))
      .toEqual(['normal', 'comfort']);
    expect(programsFor([])).toEqual([]);
    const { device } = await pairedDevice('vitocal_222');
    expect(device.getCapabilityOptions('thermostat_mode.heatingProgram').values.map((value) => value.id))
      .toEqual(['normal', 'reduced', 'comfort', 'eco']);
    expect(device.getCapabilityValue('thermostat_mode.heatingProgram')).toBe('normal');
    for (const program of PROGRAMS) expect(Object.keys(program.title).sort()).toEqual(APP_LANGUAGES);
  });

  test('switching to comfort ends eco first, and back to normal ends comfort', async () => {
    const { device, listeners } = await pairedDevice('vitocal_222');
    device.__values.set('thermostat_mode.heatingProgram', 'eco');

    await device.__listeners.get('thermostat_mode.heatingProgram')('comfort');
    expect(device.getCapabilityValue('thermostat_mode.heatingProgram')).toBe('comfort');
    await listeners['set-device-program']({ device, program: { id: 'normal', name: 'Normal' } });

    expect(commandsSent(device)).toEqual([
      [ECO_PROGRAM, 'deactivate', {}],
      ['heating.circuits.0.operating.programs.comfort', 'activate', {}],
      ['heating.circuits.0.operating.programs.comfort', 'deactivate', {}],
    ]);
    // The time program decides what follows: until the next poll, the active program as last polled
    expect(device.getCapabilityValue('thermostat_mode.heatingProgram')).toBe('normal');
  });

  test('normal and reduced cannot be chosen while the time program runs', async () => {
    const { device } = await pairedDevice('vitocal_222');
    await expect(device.writeCapability('thermostat_mode.heatingProgram', 'reduced')).rejects.toThrow(en.flow.program_follows_schedule);
    await expect(device.writeCapability('thermostat_mode.heatingProgram', 'nap')).rejects.toThrow('Unknown program: nap');
    expect(commandsSent(device)).toEqual([]);
  });

  test('a Flow card asking for the program shown: nothing to do while it is current, refused once it may be behind', async () => {
    jest.useFakeTimers({ now: Date.parse('2026-11-26T12:00:00Z') });
    const { device, listeners } = await pairedDevice('vitocal_222');
    expect(device.getCapabilityValue('thermostat_mode.heatingProgram')).toBe('normal');
    await listeners['set-device-program']({ device, program: { id: 'normal', name: 'Normal' } });
    expect(commandsSent(device)).toEqual([]);
    // Five minutes after the last poll, comfort may have been switched on in the ViCare app
    jest.setSystemTime(Date.parse('2026-11-26T12:05:00Z'));
    await expect(listeners['set-device-program']({ device, program: { id: 'normal', name: 'Normal' } }))
      .rejects.toThrow(en.flow.program_follows_schedule);
    expect(commandsSent(device)).toEqual([]);
  });

  test('a Flow card writing a value the device shows sends it once that may be behind (standard mode)', async () => {
    jest.useFakeTimers({ now: Date.parse('2026-11-26T12:00:00Z') });
    const { device } = await pairedDevice('vitocal_222');
    expect(device.getCapabilityValue('thermostat_mode')).toBe('heat');
    await device.writeCapability('thermostat_mode', 'heat');
    expect(commandsSent(device)).toEqual([]);
    jest.setSystemTime(Date.parse('2026-11-26T12:05:00Z'));
    await device.writeCapability('thermostat_mode', 'heat');
    expect(commandsSent(device)).toEqual([['heating.circuits.0.operating.modes.active', 'setMode', { mode: device.getCapabilityValue('thermostat_mode.heating') }]]);
  });

  test('a program the device does not have, or cannot switch on now, is refused with the user\'s text', async () => {
    const { device } = await pairedDevice('pyvicare/Vitocal250A');
    await expect(device.writeCapability('thermostat_mode.heatingProgram', 'eco')).rejects.toThrow(en.flow.program_not_available);
    // comfortHeating lists activate, but not as executable
    await expect(device.writeCapability('thermostat_mode.heatingProgram', 'comfort')).rejects.toThrow(en.flow.command_not_executable);
    expect(commandsSent(device)).toEqual([]);
  });

  test('the picker offers programs to choose only while comfort or eco can be switched', async () => {
    const options = async (fixture) => {
      const { device } = await pairedDevice(fixture);
      const { values, setable } = device.getCapabilityOptions('thermostat_mode.heatingProgram');
      return { values: values.map((value) => value.id), setable };
    };
    expect(await options('vitocal_222')).toEqual({ values: ['normal', 'reduced', 'comfort', 'eco'], setable: true });
    // Hot water only: standby runs; eco cannot run now, comfort can still be switched on
    expect(await options('pyvicare/Vitodens300W')).toEqual({ values: ['normal', 'reduced', 'comfort', 'eco', 'standby'], setable: true });
    // Comfort follows the time program and eco has no commands: the picker shows the program running
    expect(await options('vitodens_200_e3')).toEqual({ values: ['normal', 'reduced', 'comfort'], setable: false });
    expect(await options('pyvicare/Vitocal250A')).toEqual({ values: ['normal', 'reduced', 'comfort'], setable: false });
  });

  test('the picker follows the commands of each poll: in a forced mode it only shows the program', async () => {
    const { device, dump } = await pairedDevice('vitocal_222');
    const blocked = (isExecutable) => {
      for (const path of [PATHS.HEATING_CIRCUIT_0_COMFORT, ECO_PROGRAM]) {
        const feature = dump.data.find((entry) => entry.feature === path);
        feature.commands.activate.isExecutable = isExecutable;
        feature.commands.deactivate.isExecutable = isExecutable;
      }
    };
    blocked(false);
    await device.onFeaturesUpdated(clone(dump), false);
    expect(device.getCapabilityOptions('thermostat_mode.heatingProgram')).toMatchObject({ setable: false });
    expect(device.getCapabilityOptions('thermostat_mode.heatingProgram').values).toHaveLength(4);
    const setOptions = device.setCapabilityOptions;
    setOptions.mockClear();
    await device.onFeaturesUpdated(clone(dump), false);
    // Unchanged: not set again
    expect(setOptions).not.toHaveBeenCalled();
    blocked(true);
    await device.onFeaturesUpdated(clone(dump), false);
    expect(device.getCapabilityOptions('thermostat_mode.heatingProgram').setable).toBe(true);
    expect(setOptions.mock.calls.map(([name]) => name)).toEqual(['thermostat_mode.heatingProgram']);
  });

  test('the program set points read and write their own program', async () => {
    const { device, listeners } = await pairedDevice('vitocal_222');
    expect(device.getCapabilityValue('target_temperature.heatingReduced')).toBe(16);
    expect(device.getCapabilityValue('target_temperature.heatingComfort')).toBe(20);

    await listeners['set-heating-reduced-thermostat']({ device, temperature: 17 });
    await listeners['set-heating-comfort-thermostat']({ device, temperature: 22 });

    expect(commandsSent(device)).toEqual([
      ['heating.circuits.0.operating.programs.reduced', 'setTemperature', { targetTemperature: 17 }],
      ['heating.circuits.0.operating.programs.comfort', 'setTemperature', { targetTemperature: 22 }],
    ]);
  });

  describe('eco switched on, and the active program later naming the reduced level (#51)', () => {
    // The device's features on heating circuit `circuit`, with eco on (the commands as the API
    // lists them then) while the active program says reduced
    const ecoOnWhileReduced = (circuit) => (dump) => {
      for (const entry of dump.data) entry.feature = entry.feature.replace(/^heating\.circuits\.0\./, `heating.circuits.${circuit}.`);
      dump.data.find((entry) => entry.feature === 'heating.circuits').properties.enabled.value = [circuit];
      const own = (path) => dump.data.find((entry) => entry.feature === resolveCircuitPath(path, circuit));
      own(PATHS.HEATING_CIRCUIT_0_PROGRAM).properties.value.value = 'reduced';
      const eco = own(ECO_PROGRAM);
      eco.properties.active.value = true;
      eco.commands.activate.isExecutable = false;
      eco.commands.deactivate.isExecutable = true;
    };

    test.each(['0', '1'])('eco shows, its condition holds and normal ends it, on heating circuit %s', async (circuit) => {
      // A regular (filtered) first poll: with a ViCare device, about 3 % of polls ask for every
      // feature instead (pollPlan.isExtendedPoll), and this test reads the poll's filter
      jest.spyOn(Math, 'random').mockReturnValue(0.5);
      const { device, listeners } = await pairedDevice('vitocal_222', { change: ecoOnWhileReduced(circuit) });
      const [{ filter }] = device.oAuth2Client.getFeatures.mock.calls.map(([request]) => request).filter((request) => request.filter);
      expect(filter.split(',')).toContain(`heating.circuits.${circuit}.operating.programs.eco`);
      expect(device.getCapabilityValue('thermostat_mode.heatingProgram')).toBe('eco');
      expect(await listeners['device-program-is']({ device, program: { id: 'eco', name: 'Eco' } })).toBe(true);
      expect(await listeners['device-program-is']({ device, program: { id: 'reduced', name: 'Reduced' } })).toBe(false);

      await listeners['set-device-program']({ device, program: { id: 'normal', name: 'Normal' } });
      expect(commandsSent(device)).toEqual([[`heating.circuits.${circuit}.operating.programs.eco`, 'deactivate', {}]]);
    });

    test('reduced from the device view ends eco too; once eco is off, the active program shows and its trigger fires', async () => {
      const { device, cards, dump } = await pairedDevice('vitocal_222', { change: ecoOnWhileReduced('0') });
      await device.__listeners.get('thermostat_mode.heatingProgram')('reduced');
      expect(commandsSent(device)).toEqual([[ECO_PROGRAM, 'deactivate', {}]]);

      await device.onFeaturesUpdated(clone(dump), false);
      expect(device.getCapabilityValue('thermostat_mode.heatingProgram')).toBe('eco');
      cards['heating-program-changed'].trigger.mockClear();
      dump.data.find((entry) => entry.feature === ECO_PROGRAM).properties.active.value = false;
      await device.onFeaturesUpdated(clone(dump), false);
      expect(device.getCapabilityValue('thermostat_mode.heatingProgram')).toBe('reduced');
      expect(cards['heating-program-changed'].trigger.mock.calls).toEqual([[device, { program: 'reduced', programText: 'Reduced' }, {}]]);
    });
  });

  describe('a program switched by the app stays shown when another write follows before the next poll', () => {
    const PROGRAM = 'thermostat_mode.heatingProgram';
    // The device's features on heating circuit `circuit`, with the active program, comfort and
    // eco as given (the program commands as the API lists them then)
    const programsOn = (circuit, { active = 'normal', comfort = false, eco = false } = {}) => (dump) => {
      for (const entry of dump.data) entry.feature = entry.feature.replace(/^heating\.circuits\.0\./, `heating.circuits.${circuit}.`);
      dump.data.find((entry) => entry.feature === 'heating.circuits').properties.enabled.value = [circuit];
      const own = (path) => dump.data.find((entry) => entry.feature === resolveCircuitPath(path, circuit));
      own(PATHS.HEATING_CIRCUIT_0_PROGRAM).properties.value.value = active;
      for (const [path, on] of [[PATHS.HEATING_CIRCUIT_0_COMFORT, comfort], [ECO_PROGRAM, eco]]) {
        own(path).properties.active.value = on;
        own(path).commands.activate.isExecutable = !on;
        own(path).commands.deactivate.isExecutable = on;
      }
    };
    const programTriggers = (cards) => cards['heating-program-changed'].trigger.mock.calls.map(([, tokens]) => tokens.program);

    test.each(['0', '1'])('eco, then a set point, on heating circuit %s: eco still shows, no program trigger, and normal ends eco', async (circuit) => {
      const { device, cards, listeners } = await pairedDevice('vitocal_222', { change: programsOn(circuit) });
      const own = (path) => resolveCircuitPath(path, circuit);
      expect(device.getCapabilityValue(PROGRAM)).toBe('normal');
      await listeners['set-device-program']({ device, program: { id: 'eco', name: 'Eco' } });
      expect(device.getCapabilityValue(PROGRAM)).toBe('eco');
      cards['heating-program-changed'].trigger.mockClear();

      await listeners['set-heating-thermostat']({ device, temperature: 22 });
      expect(device.getCapabilityValue(PROGRAM)).toBe('eco');
      expect(programTriggers(cards)).toEqual([]);
      expect(await listeners['device-program-is']({ device, program: { id: 'eco', name: 'Eco' } })).toBe(true);

      await listeners['set-device-program']({ device, program: { id: 'normal', name: 'Normal' } });
      expect(commandsSent(device)).toEqual([
        [own(ECO_PROGRAM), 'activate', {}],
        [own(PATHS.HEATING_CIRCUIT_0_TARGET), 'setTemperature', { targetTemperature: 22 }],
        [own(ECO_PROGRAM), 'deactivate', {}],
      ]);
    });

    test('comfort switched to eco from the device view, then a set point: eco shows, comfort does not come back', async () => {
      const { device, cards, listeners } = await pairedDevice('vitocal_222', { change: programsOn('0', { comfort: true }) });
      expect(device.getCapabilityValue(PROGRAM)).toBe('comfort');
      await device.__listeners.get(PROGRAM)('eco');
      cards['heating-program-changed'].trigger.mockClear();
      await device.__listeners.get('target_temperature')(22);
      expect(device.getCapabilityValue(PROGRAM)).toBe('eco');
      expect(programTriggers(cards)).toEqual([]);
      await listeners['set-device-program']({ device, program: { id: 'reduced', name: 'Reduced' } });
      expect(commandsSent(device).map(([path, command]) => [path, command])).toEqual([
        [PATHS.HEATING_CIRCUIT_0_COMFORT, 'deactivate'],
        [ECO_PROGRAM, 'activate'],
        [PATHS.HEATING_CIRCUIT_0_TARGET, 'setTemperature'],
        [ECO_PROGRAM, 'deactivate'],
      ]);
    });

    test('normal ends eco and shows the active program as last polled: reduced where it names the time program\'s level (Vitocal 222-S)', async () => {
      const {
        device, cards, listeners, dump,
      } = await pairedDevice('vitocal_222', { change: programsOn('0', { active: 'reduced', eco: true }) });
      expect(device.getCapabilityValue(PROGRAM)).toBe('eco');
      cards['heating-program-changed'].trigger.mockClear();
      await listeners['set-device-program']({ device, program: { id: 'normal', name: 'Normal' } });
      expect(commandsSent(device)).toEqual([[ECO_PROGRAM, 'deactivate', {}]]);
      expect(device.getCapabilityValue(PROGRAM)).toBe('reduced');
      expect(programTriggers(cards)).toEqual(['reduced']);
      // A set point before the next poll does not bring eco back
      await listeners['set-heating-thermostat']({ device, temperature: 22 });
      expect(device.getCapabilityValue(PROGRAM)).toBe('reduced');
      // The next poll shows eco off and the same level: no second trigger
      programsOn('0', { active: 'reduced' })(dump);
      await device.onFeaturesUpdated(clone(dump), false);
      expect(device.getCapabilityValue(PROGRAM)).toBe('reduced');
      expect(programTriggers(cards)).toEqual(['reduced']);
    });

    test('normal ends eco where the active program names eco: eco shows until the next poll tells the program', async () => {
      const {
        device, cards, listeners, dump,
      } = await pairedDevice('vitocal_222', { change: programsOn('0', { active: 'eco', eco: true }) });
      expect(device.getCapabilityValue(PROGRAM)).toBe('eco');
      cards['heating-program-changed'].trigger.mockClear();
      await listeners['set-device-program']({ device, program: { id: 'normal', name: 'Normal' } });
      expect(commandsSent(device)).toEqual([[ECO_PROGRAM, 'deactivate', {}]]);
      expect(device.getCapabilityValue(PROGRAM)).toBe('eco');
      expect(programTriggers(cards)).toEqual([]);
      programsOn('0', { active: 'normal' })(dump);
      await device.onFeaturesUpdated(clone(dump), false);
      expect(device.getCapabilityValue(PROGRAM)).toBe('normal');
      expect(programTriggers(cards)).toEqual(['normal']);
    });

    test('a switch that stops halfway keeps only the step that went through: a set point after it does not show the program ended', async () => {
      const { device, listeners } = await pairedDevice('vitocal_222', { change: programsOn('0', { comfort: true }) });
      expect(device.getCapabilityValue(PROGRAM)).toBe('comfort');
      device.oAuth2Client.executeCommand
        .mockResolvedValueOnce({ data: { success: true } })
        .mockRejectedValueOnce(Object.assign(new Error('Internal Server Error'), { status: 500 }));
      await expect(listeners['set-device-program']({ device, program: { id: 'eco', name: 'Eco' } }))
        .rejects.toMatchObject({ code: 'command_partly_done' });
      expect(device.getCapabilityValue(PROGRAM)).toBeNull();

      await listeners['set-heating-thermostat']({ device, temperature: 22 });
      // Comfort was ended; eco is as last polled (off) until a poll tells whether it started
      expect(device.getCapabilityValue(PROGRAM)).toBe('normal');
    });
  });

  describe('while another program than those four runs', () => {
    const PROGRAM = 'thermostat_mode.heatingProgram';
    const FOUR = ['normal', 'reduced', 'comfort', 'eco'];
    const COMFORT = PATHS.HEATING_CIRCUIT_0_COMFORT;
    // The programs as the device reports them: the active one, whether comfort is on, and whether
    // comfort and eco can be switched on and off now
    const NORMAL = { active: 'normal', comfort: [true, false], eco: [true, false] };
    const HOLIDAY = { active: 'holiday', comfort: [true, true], eco: [false, true] };
    const STANDBY = { active: 'standby', comfort: [true, true], eco: [false, true] };
    const runs = ({
      active, comfort, eco, comfortOn = false,
    }) => (dump) => {
      const own = (path) => dump.data.find((entry) => entry.feature === path);
      own(PATHS.HEATING_CIRCUIT_0_PROGRAM).properties.value.value = active;
      own(COMFORT).properties.active.value = comfortOn;
      own(ECO_PROGRAM).properties.active.value = false;
      for (const [path, [activate, deactivate]] of [[COMFORT, comfort], [ECO_PROGRAM, eco]]) {
        own(path).commands.activate.isExecutable = activate;
        own(path).commands.deactivate.isExecutable = deactivate;
      }
    };
    // A device on which `state` runs, its picker's steps from then on, and `poll(state)`
    async function running(state, options = {}) {
      const paired = await pairedDevice('vitocal_222', { ...options, change: runs(state) });
      const { device, dump, cards } = paired;
      cards['heating-program-changed'].trigger.mockClear();
      const steps = pickerSteps(device, PROGRAM);
      const poll = async (next) => {
        steps.length = 0;
        runs(next)(dump);
        await device.onFeaturesUpdated(clone(dump), false);
        return [...steps];
      };
      const triggered = () => cards['heating-program-changed'].trigger.mock.calls.map(([, tokens]) => tokens);
      return {
        ...paired, steps, poll, triggered,
      };
    }
    const entries = (device) => device.getCapabilityOptions(PROGRAM).values.map((value) => value.id);

    test('the holiday program shows while it runs: its entry before the value, gone after it, one trigger each way', async () => {
      const { device, poll, triggered } = await running(NORMAL);
      expect(await poll(NORMAL)).toEqual([]);

      expect(await poll(HOLIDAY)).toEqual([[...FOUR, 'holiday'], 'holiday']);
      expect(device.getCapabilityOptions(PROGRAM).values.at(-1).title).toMatchObject({ en: 'Holiday', sv: 'Semester' });
      expect(triggered()).toEqual([{ program: 'holiday', programText: 'Holiday' }]);
      // Nothing changed: nothing is set
      expect(await poll(HOLIDAY)).toEqual([]);
      expect(await poll(HOLIDAY)).toEqual([]);

      expect(await poll(NORMAL)).toEqual(['normal', FOUR]);
      expect(await poll(NORMAL)).toEqual([]);
      expect(triggered().map(({ program }) => program)).toEqual(['holiday', 'normal']);
    });

    test('from one to another: both entries until the value has moved on', async () => {
      const { poll, triggered } = await running(HOLIDAY);
      expect(await poll(STANDBY)).toEqual([[...FOUR, 'holiday', 'standby'], 'standby', [...FOUR, 'standby']]);
      expect(await poll({ ...STANDBY, active: 'holidayAtHome' }))
        .toEqual([[...FOUR, 'holidayAtHome', 'standby'], 'holidayAtHome', [...FOUR, 'holidayAtHome']]);
      expect(triggered().map(({ program }) => program)).toEqual(['standby', 'holidayAtHome']);
    });

    test('a program without an entry of its own shows as other; from one such to another nothing changes', async () => {
      const { device, poll, triggered } = await running(NORMAL, { language: 'sv' });
      expect(await poll({ ...HOLIDAY, active: 'fixed' })).toEqual([[...FOUR, 'other'], 'other']);
      expect(await poll({ ...HOLIDAY, active: 'summerEco' })).toEqual([]);
      expect(device.getCapabilityValue(PROGRAM)).toBe('other');
      expect(triggered()).toEqual([{ program: 'other', programText: 'Annat program' }]);
    });

    test('a device that starts while it runs has its entry, and keeps it over a restart', async () => {
      const { device, steps, triggered } = await running(HOLIDAY);
      expect(device.getCapabilityValue(PROGRAM)).toBe('holiday');
      expect(entries(device)).toEqual([...FOUR, 'holiday']);
      await device.updateCapabilityOptions();
      expect(steps.every((ids) => ids.includes('holiday'))).toBe(true);
      expect(entries(device)).toEqual([...FOUR, 'holiday']);
      expect(triggered()).toEqual([]);
    });

    test('after an upgrade from a version that showed nothing, the first poll shows it without a trigger', async () => {
      const {
        device, steps, poll, triggered,
      } = await running(HOLIDAY);
      // As the earlier version left it: no value, and the four programs
      device.__values.set(PROGRAM, null);
      device.__options.set(PROGRAM, { ...device.getCapabilityOptions(PROGRAM), values: device.getCapabilityOptions(PROGRAM).values.slice(0, 4) });
      await device.updateCapabilityOptions();
      expect(steps.flat()).not.toContain('holiday');
      expect(await poll(HOLIDAY)).toEqual([[...FOUR, 'holiday'], 'holiday']);
      expect(triggered()).toEqual([]);
      await poll(NORMAL);
      expect(triggered().map(({ program }) => program)).toEqual(['normal']);
    });

    test('options Homey does not take leave the last program shown; the next poll tries again', async () => {
      const { device, poll, triggered } = await running(NORMAL);
      const { setCapabilityOptions } = device;
      device.setCapabilityOptions = jest.fn(async () => {
        throw new Error('Timeout');
      });
      expect(await poll(HOLIDAY)).toEqual([]);
      expect(device.getCapabilityValue(PROGRAM)).toBe('normal');
      expect(device.error).toHaveBeenCalled();
      device.setCapabilityOptions = setCapabilityOptions;
      expect(await poll(HOLIDAY)).toEqual([[...FOUR, 'holiday'], 'holiday']);
      expect(triggered()).toHaveLength(1);
    });

    test('its entry, chosen while it shows, sends nothing; normal and reduced say what runs', async () => {
      const { device, listeners, poll } = await running(HOLIDAY);
      await device.__listeners.get(PROGRAM)('holiday');
      await listeners['set-device-program']({ device, program: { id: 'holiday', name: 'Holiday' } });
      await expect(device.__listeners.get(PROGRAM)('normal')).rejects.toThrow(en.flow.program_holiday_running);
      // A Flow saved earlier
      await expect(listeners['set-device-program']({ device, program: { id: 'reduced', name: 'Reduced' } })).rejects.toThrow(en.flow.program_holiday_running);
      expect(device.getCapabilityValue(PROGRAM)).toBe('holiday');

      await poll(STANDBY);
      await expect(device.__listeners.get(PROGRAM)('normal')).rejects.toThrow(en.flow.program_standby_running);
      await expect(device.__listeners.get(PROGRAM)('holiday')).rejects.toThrow(en.flow.program_not_switchable);
      await poll({ ...HOLIDAY, active: 'external' });
      await expect(device.__listeners.get(PROGRAM)('reduced')).rejects.toThrow(en.flow.program_other_running);
      expect(commandsSent(device)).toEqual([]);
    });

    test('the Flow action offers only what can be chosen, never the program running; with nothing, it says why', async () => {
      const { device, listeners, poll } = await running(HOLIDAY);
      const offered = () => listeners['set-device-program:program']('', { device });
      expect((await offered()).map(({ id }) => id)).toEqual(['comfort']);

      await poll({ ...HOLIDAY, comfort: [false, false] });
      const [only, ...others] = await offered();
      expect(others).toEqual([]);
      expect(only).toEqual({ id: 'none', name: en.flow.program_holiday_running });
      await expect(listeners['set-device-program']({ device, program: only })).rejects.toThrow(en.flow.program_holiday_running);
      // The same choice in standby, and once there is something to choose
      await poll({ ...STANDBY, comfort: [false, false] });
      await expect(listeners['set-device-program']({ device, program: only })).rejects.toThrow(en.flow.program_standby_running);
      await poll(NORMAL);
      await expect(listeners['set-device-program']({ device, program: only })).rejects.toThrow(en.flow.choose_from_list);
      expect((await offered()).map(({ id }) => id)).toEqual(FOUR);
      expect(commandsSent(device)).toEqual([]);
    });

    test('the condition answers for it, and lists it while it runs', async () => {
      const { device, listeners } = await running(STANDBY, { language: 'sv' });
      const programIs = (id) => listeners['device-program-is']({ device, program: { id, name: id } });
      expect(await programIs('standby')).toBe(true);
      expect(await programIs('normal')).toBe(false);
      expect(await listeners['device-program-is:program']('stand', { device })).toEqual([{ id: 'standby', name: MODE_TITLES.standby.sv }]);
    });

    test('comfort during the holiday program shows as comfort; normal ends it, and the holiday program shows again', async () => {
      const {
        device, listeners, steps, poll, triggered,
      } = await running(HOLIDAY);
      await listeners['set-device-program']({ device, program: { id: 'comfort', name: 'Comfort' } });
      expect(steps).toEqual(['comfort', FOUR]);
      // The active program may name either
      const comfortOn = { ...HOLIDAY, comfort: [false, true], comfortOn: true };
      expect(await poll(comfortOn)).toEqual([]);
      expect(await poll({ ...comfortOn, active: 'comfort' })).toEqual([]);
      expect(await poll(comfortOn)).toEqual([]);
      expect((await listeners['set-device-program:program']('', { device })).map(({ id }) => id)).toEqual(['normal', 'reduced', 'comfort']);

      steps.length = 0;
      await listeners['set-device-program']({ device, program: { id: 'normal', name: 'Normal' } });
      expect(steps).toEqual([[...FOUR, 'holiday'], 'holiday']);
      expect(await poll(HOLIDAY)).toEqual([]);
      expect(commandsSent(device)).toEqual([[COMFORT, 'activate', {}], [COMFORT, 'deactivate', {}]]);
      expect(triggered().map(({ program }) => program)).toEqual(['comfort', 'holiday']);
    });

    test('holiday, comfort, normal, holiday: with comfort as the active program, all four can be chosen, and it shows until a poll after it ended', async () => {
      const {
        device, listeners, steps, poll, triggered,
      } = await running(HOLIDAY);
      const offered = async () => (await listeners['set-device-program:program']('', { device })).map(({ id }) => id);
      const comfortOn = {
        active: 'comfort', comfort: [false, true], eco: [true, false], comfortOn: true,
      };
      await device.__listeners.get(PROGRAM)('comfort');
      expect(await poll(comfortOn)).toEqual([]);
      expect(await offered()).toEqual(FOUR);

      steps.length = 0;
      await device.__listeners.get(PROGRAM)('normal');
      expect(commandsSent(device)).toEqual([[COMFORT, 'activate', {}], [COMFORT, 'deactivate', {}]]);
      // The active program as last polled, until the next poll
      expect(steps).toEqual([]);
      expect(device.getCapabilityValue(PROGRAM)).toBe('comfort');
      expect(await poll(HOLIDAY)).toEqual([[...FOUR, 'holiday'], 'holiday']);
      expect(await poll(HOLIDAY)).toEqual([]);
      expect(triggered().map(({ program }) => program)).toEqual(['comfort', 'holiday']);
      // Refused with the holiday program's text again
      expect(await offered()).toEqual(['comfort']);
      await expect(device.__listeners.get(PROGRAM)('normal')).rejects.toThrow(en.flow.program_holiday_running);
    });

    test('comfort on that cannot be ended: the Flow action offers nothing and says that the change is not possible now', async () => {
      const stuck = {
        active: 'comfort', comfort: [false, false], eco: [true, false], comfortOn: true,
      };
      const { device, listeners, poll } = await running(stuck);
      const offered = () => listeners['set-device-program:program']('', { device });
      const [only, ...others] = await offered();
      expect(others).toEqual([]);
      expect(only).toEqual({ id: 'none', name: en.flow.command_not_executable });
      await expect(listeners['set-device-program']({ device, program: only })).rejects.toThrow(en.flow.command_not_executable);
      // What a Flow saved earlier gets
      await expect(listeners['set-device-program']({ device, program: { id: 'eco', name: 'Eco' } })).rejects.toThrow(en.flow.command_not_executable);
      expect(commandsSent(device)).toEqual([]);
      await poll({ ...stuck, comfort: [false, true] });
      expect((await offered()).map(({ id }) => id)).toEqual(FOUR);
    });

    test('right after a switch from Homey, before a poll, every program stays offered and can be chosen', async () => {
      const { device, listeners, poll } = await running(NORMAL);
      const offered = async () => (await listeners['set-device-program:program']('', { device })).map(({ id }) => id);
      const choose = (id) => listeners['set-device-program']({ device, program: { id, name: id } });
      await choose('comfort');
      expect(device.getCapabilityValue(PROGRAM)).toBe('comfort');
      expect(await offered()).toEqual(FOUR);
      // Its commands now say that it is on; to eco, whose commands then are from before the switch
      await poll({
        active: 'comfort', comfort: [false, true], eco: [true, false], comfortOn: true,
      });
      expect(await offered()).toEqual(FOUR);
      await choose('eco');
      expect(device.getCapabilityValue(PROGRAM)).toBe('eco');
      expect(await offered()).toEqual(FOUR);
      await choose('normal');
      expect(commandsSent(device).map(([path, command]) => [path, command])).toEqual([
        [COMFORT, 'activate'], [COMFORT, 'deactivate'], [ECO_PROGRAM, 'activate'], [ECO_PROGRAM, 'deactivate'],
      ]);
      // A poll that says comfort is on and can be switched neither off nor on
      await poll({
        active: 'comfort', comfort: [false, false], eco: [true, false], comfortOn: true,
      });
      expect(await offered()).toEqual(['none']);
    });

    test('a program the app cannot switch on has its entry while it runs', async () => {
      const activeProgram = (value) => (dump) => {
        dump.data.find((entry) => entry.feature === PATHS.HEATING_CIRCUIT_0_PROGRAM).properties.value.value = value;
        dump.data.find((entry) => entry.feature === COMFORT).properties.active.value = false;
      };
      const { device, dump } = await pairedDevice('vitodens_200_e3', { change: activeProgram('eco') });
      expect(device.getCapabilityValue(PROGRAM)).toBe('eco');
      expect(entries(device)).toEqual(FOUR);
      await device.__listeners.get(PROGRAM)('eco');
      activeProgram('normal')(dump);
      await device.onFeaturesUpdated(clone(dump), false);
      expect(entries(device)).toEqual(['normal', 'reduced', 'comfort']);
      await expect(device.writeCapability(PROGRAM, 'eco')).rejects.toThrow(en.flow.program_not_switchable);
      expect(commandsSent(device)).toEqual([]);
    });
  });

  test('a program change fires its trigger with the program, but no trigger for an unknown program', async () => {
    const { device, cards } = await pairedDevice('vitocal_222');
    cards['heating-program-changed'].trigger.mockClear();
    await device.setCapabilityValueIfPossible('thermostat_mode.heatingProgram', 'comfort');
    await device.setCapabilityValueIfPossible('thermostat_mode.heatingProgram', null);
    expect(cards['heating-program-changed'].trigger.mock.calls).toEqual([[device, { program: 'comfort', programText: 'Comfort' }, {}]]);
  });

  test('the mode and program triggers give the title in Homey\'s language too', async () => {
    const { device, cards } = await pairedDevice('vitocal_222', { language: 'sv' });
    await device.setCapabilityValueIfPossible('thermostat_mode.heatingProgram', 'comfort');
    await device.setCapabilityValueIfPossible('thermostat_mode.heating', 'dhw');
    expect(cards['heating-program-changed'].trigger).toHaveBeenLastCalledWith(device, { program: 'comfort', programText: 'Komfortdrift' }, {});
    expect(cards['heating-mode-changed'].trigger).toHaveBeenLastCalledWith(device, { mode: 'dhw', modeText: 'Varmvatten' }, {});
  });
});

describe('holiday program', () => {
  test('starts from date to date (Homey\'s date format) and ends', async () => {
    const { device, listeners } = await pairedDevice('vitodens_200_e3');
    expect(device.getCapabilityValue('measure_holiday_active')).toBe(false);

    await listeners['start-holiday']({ device, start: '24-12-2026', end: '02-01-2027' });
    device.__values.set('measure_holiday_active', true);
    await listeners['end-holiday']({ device });

    expect(commandsSent(device)).toEqual([
      [PATHS.HOLIDAY, 'schedule', { start: '2026-12-24', end: '2027-01-02' }],
      [PATHS.HOLIDAY, 'unschedule', {}],
    ]);
    expect(device.getCapabilityValue('measure_holiday_active')).toBe(false);
  });

  test('refuses dates that are no dates, an end before the start, and the same day where the device does not allow it', async () => {
    const { device, listeners } = await pairedDevice('vitocal_222');
    const start = (from, to) => listeners['start-holiday']({ device, start: from, end: to });
    await expect(start('31-02-2026', '03-03-2026')).rejects.toThrow(en.flow.holiday_invalid_date);
    await expect(start('soon', '03-03-2026')).rejects.toThrow(en.flow.holiday_invalid_date);
    await expect(start('10-03-2026', '03-03-2026')).rejects.toThrow(en.flow.holiday_end_before_start);
    // sameDayAllowed is false on this heat pump
    await expect(start('2026-03-10', '2026-03-10')).rejects.toThrow(en.flow.holiday_end_before_start);
    expect(commandsSent(device)).toEqual([]);

    const { device: boiler, listeners: boilerListeners } = await pairedDevice('vitodens_200_e3');
    await boilerListeners['start-holiday']({ device: boiler, start: '2026-03-10', end: '2026-03-10' });
    expect(commandsSent(boiler)).toEqual([[PATHS.HOLIDAY, 'schedule', { start: '2026-03-10', end: '2026-03-10' }]]);
  });

  test('ending the holiday program takes it out of the status text at once', async () => {
    const { device, listeners } = await pairedDevice('vitodens_200_e3', {
      change: (features) => {
        features.data.find((item) => item.feature === PATHS.HOLIDAY).properties.active.value = true;
      },
    });
    expect(device.getCapabilityValue('measure_status_text')).toMatch(/ · holiday$/);
    await listeners['end-holiday']({ device });
    expect(device.getCapabilityValue('measure_holiday_active')).toBe(false);
    expect(device.getCapabilityValue('measure_status_text')).not.toMatch(/holiday/);
  });

  test('the condition reads whether the holiday program is active', async () => {
    const { device, listeners } = await pairedDevice('vitodens_200_e3');
    expect(await listeners['holiday-is-active']({ device })).toBe(false);
  });
});

describe('hot water mode and hysteresis', () => {
  test('the mode offers only what the device accepts and is set per device', async () => {
    const { device, listeners } = await pairedDevice('pyvicare/Vitocal250A', { language: 'de' });
    expect(device.getCapabilityOptions('thermostat_mode.hotWater').values.map((value) => value.id))
      .toEqual(['efficientWithMinComfort', 'efficient', 'off']);
    // Titled as the ViCare app names them, found by title or by id
    expect(await listeners['set-device-hot-water-mode:mode']('eff', { device })).toEqual([
      { id: 'efficientWithMinComfort', name: 'Komfort' },
      { id: 'efficient', name: 'Eco' },
    ]);
    expect(await listeners['set-device-hot-water-mode:mode']('komf', { device })).toEqual([
      { id: 'efficientWithMinComfort', name: 'Komfort' },
    ]);

    await listeners['set-device-hot-water-mode']({ device, mode: { id: 'off', name: 'Aus' } });
    expect(commandsSent(device)).toEqual([[PATHS.HOT_WATER_MODE, 'setMode', { mode: 'off' }]]);
  });

  test('a mode the API lists but the app does not know gets a title from its id', () => {
    const constraints = { [PATHS.HOT_WATER_MODE]: { mode: { enum: ['balanced', 'turbo'] } } };
    expect(featureMapper.optionsFor('thermostat_mode.hotWater', PATHS.HOT_WATER_MODE, constraints).values.map((value) => value.title.en))
      .toEqual(['Balanced', 'Turbo']);
  });

  test('the hysteresis takes the limits of its own command and is written with it', async () => {
    const { device, listeners } = await pairedDevice('pyvicare/Vitocal250A');
    expect(device.getCapabilityOptions('target_hysteresis.hotWater')).toMatchObject({ min: 1, max: 10, step: 0.5 });
    expect(device.getCapabilityValue('target_hysteresis.hotWater')).toBe(5);

    await listeners['set-hot-water-hysteresis']({ device, hysteresis: 6.5 });
    expect(commandsSent(device)).toEqual([[PATHS.HOT_WATER_HYSTERESIS, 'setHysteresis', { hysteresis: 6.5 }]]);
  });
});

describe('operating modes per device', () => {
  test('the autocomplete card offers the device\'s modes in Homey\'s language and sets one', async () => {
    const { device, listeners } = await pairedDevice('vitocal_222', { language: 'sv' });
    expect(await listeners['set-device-operating-mode:mode']('', { device })).toEqual([
      { id: 'dhw', name: 'Varmvatten' },
      { id: 'dhwAndHeating', name: 'Varmvatten och värme' },
      { id: 'standby', name: 'Standby' },
    ]);
    expect(await listeners['set-device-operating-mode:mode']('var', { device })).toHaveLength(2);
    expect(await listeners['set-device-operating-mode:mode']('', { device: undefined })).toEqual([]);

    await listeners['set-device-operating-mode']({ device, mode: { id: 'standby', name: 'Standby' } });
    expect(commandsSent(device)).toEqual([['heating.circuits.0.operating.modes.active', 'setMode', { mode: 'standby' }]]);
    // The existing card is unchanged
    await expect(listeners['set-operating-mode']({ device, mode: 'heating' })).rejects.toThrow('not supported by this heating circuit');
  });

  test('forced normal and forced reduced where the circuit\'s mode command takes them; the old card works on, hidden', async () => {
    const { device, listeners } = await pairedDevice('vitodens_200_2016', { language: 'sv' });
    const offered = (await listeners['set-device-operating-mode:mode']('', { device })).map((mode) => mode.id);
    expect(offered).toEqual(['dhw', 'dhwAndHeating', 'standby', 'forcedNormal', 'forcedReduced']);
    await listeners['set-device-operating-mode']({ device, mode: { id: 'forcedReduced', name: 'Tvingad sänkt' } });
    expect(commandsSent(device)).toEqual([['heating.circuits.0.operating.modes.active', 'setMode', { mode: 'forcedReduced' }]]);
    // The card with the fixed list still runs in the Flows that use it, but is no longer offered
    await listeners['set-operating-mode']({ device, mode: 'forcedNormal' });
    expect(commandsSent(device)[1]).toEqual(['heating.circuits.0.operating.modes.active', 'setMode', { mode: 'forcedNormal' }]);
    // eslint-disable-next-line global-require
    const { actions } = require('../driver.flow.compose.json');
    expect(actions.find((card) => card.id === 'set-operating-mode').deprecated).toBe(true);

    // A heat pump whose forced modes have no command does not offer them
    const heatPump = await pairedDevice('vitocal_222');
    expect((await heatPump.listeners['set-device-operating-mode:mode']('', { device: heatPump.device })).map((mode) => mode.id))
      .toEqual(['dhw', 'dhwAndHeating', 'standby']);
  });

  test('"Operating mode is …" offers the device\'s own modes and answers from its operating mode, read-only', async () => {
    const { device, listeners } = await pairedDevice('vitocal_222', { language: 'sv' });
    expect(await listeners['device-operating-mode-is:mode']('', { device })).toEqual([
      { id: 'dhw', name: 'Varmvatten' },
      { id: 'dhwAndHeating', name: 'Varmvatten och värme' },
      { id: 'standby', name: 'Standby' },
    ]);
    const now = device.getCapabilityValue('thermostat_mode.heating');
    expect(await listeners['device-operating-mode-is']({ device, mode: { id: now, name: now } })).toBe(true);
    expect(await listeners['device-operating-mode-is']({ device, mode: { id: 'standby', name: 'Standby' } })).toBe(now === 'standby');
    await expect(listeners['device-operating-mode-is']({ device, mode: 'standby' })).rejects.toThrow(en.flow.choose_from_list);
    expect(commandsSent(device)).toEqual([]);
    // A mode set through the action answers at once
    await listeners['set-device-operating-mode']({ device, mode: { id: 'standby', name: 'Standby' } });
    expect(await listeners['device-operating-mode-is']({ device, mode: { id: 'standby', name: 'Standby' } })).toBe(true);
  });
});

describe('program cards of the device', () => {
  const ids = (choices) => choices.map((choice) => choice.id);

  test('offer the programs the device can switch to and show its own', async () => {
    const { device, listeners } = await pairedDevice('vitocal_222', { language: 'sv' });
    expect(ids(await listeners['set-device-program:program']('', { device }))).toEqual(['normal', 'reduced', 'comfort', 'eco']);
    // Named as the Swedish ViCare app names them
    expect(await listeners['device-program-is:program']('kom', { device })).toEqual([{ id: 'comfort', name: 'Komfortdrift' }]);
    expect(await listeners['device-program-is:program']('spar', { device })).toEqual([{ id: 'eco', name: 'Spardrift' }]);

    await listeners['set-device-program']({ device, program: { id: 'comfort', name: 'Komfortdrift' } });
    expect(commandsSent(device)).toEqual([['heating.circuits.0.operating.programs.comfort', 'activate', {}]]);
    expect(await listeners['device-program-is']({ device, program: { id: 'comfort', name: 'Komfortdrift' } })).toBe(true);
  });

  test('a device whose program only follows the time program offers no program to switch to, and says why', async () => {
    const { device, listeners } = await pairedDevice('pyvicare/Vitocal250A');
    const [only] = await listeners['set-device-program:program']('', { device });
    expect(only).toEqual({ id: 'none', name: en.flow.no_program_to_choose });
    await expect(listeners['set-device-program']({ device, program: only })).rejects.toThrow(en.flow.no_program_to_choose);
    expect(commandsSent(device)).toEqual([]);
    // The condition still shows the programs it can run
    expect(ids(await listeners['device-program-is:program']('', { device }))).toEqual(['normal', 'reduced', 'comfort']);
  });
});

describe('heating now, operating state and status text', () => {
  test('on a device: values, the tile state, triggers and the condition', async () => {
    const { device, cards, listeners } = await pairedDevice('vitocal_222', { language: 'sv' });
    expect(device.getCapabilityValue('measure_heating_active')).toBe(true);
    expect(device.getCapabilityValue('measure_operating_state')).toBe('heating');
    expect(device.getCapabilityValue('measure_status_text')).toBe('Värmer · kompressor 42 % · varmvatten 49,4 °C');
    expect(await listeners['heating-is-active']({ device })).toBe(true);
    expect(await listeners['operating-state-is']({ device, state: 'heating' })).toBe(true);
    expect(await listeners['device-program-is']({ device, program: { id: 'comfort', name: 'Komfortdrift' } })).toBe(false);
    // The first values after pairing are no change
    expect(cards['heating-started'].trigger).not.toHaveBeenCalled();
    expect(cards['operating-state-changed'].trigger).not.toHaveBeenCalled();

    await device.setCapabilityValueIfPossible('measure_heating_active', false);
    await device.setCapabilityValueIfPossible('measure_operating_state', 'standby');
    expect(cards['heating-stopped'].trigger).toHaveBeenCalledTimes(1);
    expect(cards['operating-state-changed'].trigger).toHaveBeenCalledWith(device, { state: 'standby', stateText: 'Standby' }, {});
    await device.setCapabilityValueIfPossible('measure_heating_active', true);
    expect(cards['heating-started'].trigger).toHaveBeenCalledTimes(1);
    expect(cards['heating-stopped'].trigger).toHaveBeenCalledTimes(1);
  });

  test('the conditions fail while the value is unknown instead of answering no', async () => {
    const { device, listeners } = await pairedDevice('vitocal_222');
    device.__values.set('measure_heating_active', null);
    device.__values.set('measure_operating_state', null);
    await expect(listeners['heating-is-active']({ device })).rejects.toThrow(en.flow.value_unknown);
    await expect(listeners['operating-state-is']({ device, state: 'heating' })).rejects.toThrow(en.flow.value_unknown);
  });

  test('a response without the compressor and burner keeps the last state; when they are gone it is cleared', async () => {
    const { device, dump } = await pairedDevice('vitocal_222');
    const without = { data: dump.data.filter((item) => item.feature !== PATHS.COMPRESSOR) };
    await device.onFeaturesUpdated(without, false);
    expect(device.getCapabilityValue('measure_heating_active')).toBeNull();
    expect(device.getCapabilityValue('measure_operating_state')).toBeNull();
  });
});

describe('writes and the account\'s allowance', () => {
  test('every write counts against the account: a burst of changes is refused in the user\'s language', async () => {
    const { device } = await pairedDevice('vitocal_222');
    for (let i = 0; i < WRITE_BURST_LIMIT; i++) await device.writeCapability('target_temperature.heating', 10 + (i % 20));
    await expect(device.writeCapability('target_temperature', 25)).rejects.toMatchObject({ code: 'write_burst' });
    await expect(device.writeCapability('thermostat_mode', 'off')).rejects.toMatchObject({ code: 'write_burst' });
    expect(commandsSent(device)).toHaveLength(WRITE_BURST_LIMIT);
    expect(device.getCapabilityValue('target_temperature')).toBe(10 + ((WRITE_BURST_LIMIT - 1) % 20));
  });

  test('a program switch of two commands is refused whole when the account can spare only one write', async () => {
    const { device } = await pairedDevice('vitocal_222');
    for (let i = 0; i < WRITE_BURST_LIMIT - 1; i++) await device.writeCapability('target_temperature.heating', 10 + (i % 20));
    device.__values.set('thermostat_mode.heatingProgram', 'comfort');

    await expect(device.writeCapability('thermostat_mode.heatingProgram', 'eco')).rejects.toMatchObject({ code: 'write_burst' });
    expect(commandsSent(device)).toHaveLength(WRITE_BURST_LIMIT - 1);
    expect(device.getCapabilityValue('thermostat_mode.heatingProgram')).toBe('comfort');

    // Ending comfort is one command: the write left is enough
    await device.writeCapability('thermostat_mode.heatingProgram', 'normal');
    expect(commandsSent(device).at(-1)).toEqual(['heating.circuits.0.operating.programs.comfort', 'deactivate', {}]);
  });

  test('a program switch that stops after ending the program says so', async () => {
    const { device } = await pairedDevice('vitocal_222');
    device.__values.set('thermostat_mode.heatingProgram', 'comfort');
    device.oAuth2Client.executeCommand
      .mockResolvedValueOnce({ data: { success: true } })
      .mockRejectedValueOnce(Object.assign(new Error('Viessmann HTTP 503'), { status: 503 }));

    await expect(device.writeCapability('thermostat_mode.heatingProgram', 'eco')).rejects.toMatchObject({
      code: 'command_partly_done', cause: expect.objectContaining({ code: 'command_failed_temporarily' }),
    });
    expect(commandsSent(device)).toEqual([
      ['heating.circuits.0.operating.programs.comfort', 'deactivate', {}],
      [ECO_PROGRAM, 'activate', {}],
    ]);
    // The program shows as unknown until a poll shows the one in effect; the device then finishes
    // the switch (boost.js)
    expect(device.getCapabilityValue('thermostat_mode.heatingProgram')).toBeNull();
    expect(device.getStoreValue('boostRestores')).toEqual({ programSwitch: expect.objectContaining({ previous: 'comfort', boosted: 'eco', finish: true }) });
  });
});

describe('capability order of new devices', () => {
  test('puts the controls first, then every temperature, then status, each component, pumps and energy', async () => {
    const { device } = await pairedDevice('vitodens_200_e3');
    const order = device.getCapabilities();
    const position = (id) => order.indexOf(id);
    // The room's set point before the hot water's, so the thermostat shows it first
    expect(order.slice(0, 2)).toEqual(['target_temperature', 'thermostat_mode']);
    expect(position('thermostat_mode.heatingProgram')).toBeLessThan(position('target_temperature.hotWater'));
    // Every temperature right after the controls, the room's first, together
    const temperatures = order.filter((id) => id.startsWith('measure_temperature'));
    expect(temperatures[0]).toBe('measure_temperature');
    const first = position(temperatures[0]);
    expect(order.slice(first, first + temperatures.length)).toEqual(temperatures);
    expect(order.slice(0, first).every((id) => !id.startsWith('measure_'))).toBe(true);
    expect(position('measure_temperature.hotWater')).toBeLessThan(position('measure_temperature.outside'));
    // Then the rest in its order: holiday, hot water charging, status, the burner, pumps, energy
    expect(position(temperatures[temperatures.length - 1])).toBeLessThan(position('measure_holiday_active'));
    expect(position('measure_dhw_active.charging')).toBeLessThan(position('measure_heating_active'));
    expect(position('measure_frost_active.circuit0')).toBeLessThan(position('measure_burner_active'));
    const burner = order.filter((id) => id.startsWith('measure_burner_'));
    expect(burner).toEqual([
      'measure_burner_active', 'measure_burner_number.burnerModulation', 'measure_burner_number.burnerStartsToday',
      'measure_burner_number.burnerStartsYesterday', 'measure_burner_number.burnerStartsLastHour',
      'measure_burner_number.burnerRuntimePerStartYesterday', 'measure_burner_number.burnerHours', 'measure_burner_number.burnerStarts',
    ]);
    expect(order.slice(position(burner[0]), position(burner[0]) + burner.length)).toEqual(burner);
    expect(position('measure_burner_number.burnerStarts')).toBeLessThan(position('measure_pump_active.circuit0'));
    expect(position('measure_pump_active.circuit0')).toBeLessThan(position('measure_gas_yesterday.total'));
    expect(order.slice(-2)).toEqual(['button.refreshFeatures', 'button.sortCapabilities']);
  });

  test('a heat pump\'s compressor values are together', async () => {
    const { device } = await pairedDevice('vitocal_222');
    const order = device.getCapabilities();
    const compressor = order.filter((id) => id.startsWith('measure_compressor_'));
    const start = order.indexOf(compressor[0]);
    expect(order.slice(start, start + compressor.length)).toEqual(compressor);
    expect(compressor.slice(0, 2)).toEqual(['measure_compressor_active', 'measure_compressor_number.compressorModulation']);
    expect(compressor.slice(-2)).toEqual(['measure_compressor_number.compressorHours', 'measure_compressor_number.compressorStarts']);
  });

  test('an existing device keeps its order and gets the new capabilities after its own', async () => {
    const { device } = await pairedDevice('vitocal_222');
    const existing = ['measure_temperature.hotWater', 'target_temperature.hotWater', 'target_temperature.heating', 'thermostat_mode.heating'];
    const upgraded = new ViessmannDevice();
    Object.assign(upgraded, { driver: device.driver, oAuth2Client: device.oAuth2Client, homey: device.homey });
    upgraded.__store = clone(device.__store);
    for (const id of existing) upgraded.__values.set(id, null);
    await upgraded.onOAuth2Init();
    await device.driver._stopPolling(upgraded.getPollingKey());
    expect(upgraded.getCapabilities().slice(0, existing.length)).toEqual(existing);
    expect(upgraded.getCapabilities()).toContain('target_temperature');
    expect(upgraded.removeCapability).not.toHaveBeenCalled();
  });
});
