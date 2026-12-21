/* eslint-env jest */

'use strict';

// capabilityWrites.js: where a capability write goes and what it shows afterwards.

// lib/errorMessages.js (translations) loads homey-oauth2app through lib/apiError.js
// eslint-disable-next-line global-require
jest.mock('homey-oauth2app', () => require('../../../test/helpers/fakeHomeyOAuth2App'));

const { PATHS, getCapability, getAllCapabilities } = require('../config');
const {
  capabilitiesShowing, writtenProperty, showWrittenValues, showOnSharingDevices, writeCapability, executeCommand, checkOperatingMode,
} = require('../capabilityWrites');
const { featureMapper } = require('../featureMapper');
const { recordFeatures, knownFeatures } = require('../featureCards');
const en = require('../../../locales/en.json');

const HEATING_TARGET = getCapability(PATHS.HEATING_CIRCUIT_0_TARGET);
const CHARGE = getCapability(PATHS.HOT_WATER_CHARGE);
const ECO_PROGRAM = 'heating.circuits.0.operating.programs.eco';

// A device that records what it sends and shows
function device({ features = [], operatingModes = [], current = {} } = {}) {
  const shown = {};
  const remembered = [];
  return {
    shown,
    remembered,
    _features: features,
    _commands: undefined,
    _installationId: 'installation',
    _gatewaySerial: 'gateway',
    _deviceId: '0',
    _heatingCircuitId: '0',
    homey: { __: () => undefined },
    oAuth2Client: { executeCommand: jest.fn(async () => ({ data: { success: true } })) },
    error: jest.fn(),
    getMonitor: () => ({ rememberWrite: (...args) => remembered.push(args) }),
    deviceContext: () => ({ features, operatingModes, currentValue: (name) => current[name] }),
    executeCommand: jest.fn(async () => true),
    checkOperatingMode: jest.fn(),
    setCapabilityValueIfPossible: jest.fn(async (name, value) => {
      shown[name] = value;
    }),
    readCapabilityValues: (response) => featureMapper.readValues(response, ['type:heatpump'], { language: 'en', features }),
  };
}

// A feature as a poll reports it
const reported = (path, properties) => ({ feature: path, isEnabled: true, properties });

const sent = (target) => target.oAuth2Client.executeCommand.mock.calls.map(([request]) => [request.feature, request.command, request.body]);

test('a value written through a capability shows on the capabilities of the same property', () => {
  expect(getAllCapabilities(PATHS.HEATING_CIRCUIT_0_TARGET).map((capability) => capability.capabilityName))
    .toEqual(['target_temperature.heating', 'target_temperature']);
  expect(capabilitiesShowing(PATHS.HEATING_CIRCUIT_0_TARGET, HEATING_TARGET)).toEqual(['target_temperature.heating', 'target_temperature']);
  expect(capabilitiesShowing(PATHS.HOT_WATER_CHARGE, CHARGE)).toEqual(['thermostat_mode.hotWaterOneTimeCharge']);
});

test('a configured capability writes on the feature path the device has', async () => {
  const newer = device({ features: [PATHS.HEATING_CIRCUIT_0_TARGET_E3] });
  await writeCapability(newer, 'target_temperature', 20);
  expect(newer.executeCommand).toHaveBeenCalledWith(PATHS.HEATING_CIRCUIT_0_TARGET_E3, expect.objectContaining({ capabilityName: 'target_temperature' }), 20);

  const older = device({ features: [] });
  await writeCapability(older, 'target_temperature', 20);
  expect(older.executeCommand).toHaveBeenCalledWith(PATHS.HEATING_CIRCUIT_0_TARGET, expect.objectContaining({ capabilityName: 'target_temperature' }), 20);

  await expect(writeCapability(older, 'measure_status_text', 'x')).rejects.toThrow('measure_status_text cannot be changed');
  await expect(writeCapability(older, 'measure_temperature.outside', 1)).rejects.toThrow('measure_temperature.outside cannot be changed');
});

test('a derived capability sends its commands in order, then shows its values and has them confirmed', async () => {
  const target = device({ operatingModes: [{ id: 'dhw' }, { id: 'dhwAndHeating' }], current: { 'thermostat_mode.heating': 'dhwAndHeating' } });
  await expect(writeCapability(target, 'thermostat_mode', 'off')).resolves.toBe(true);

  expect(sent(target)).toEqual([[PATHS.HEATING_CIRCUIT_0_MODE, 'setMode', { mode: 'dhw' }]]);
  expect(target.checkOperatingMode).toHaveBeenCalledWith(PATHS.HEATING_CIRCUIT_0_MODE, 'dhw');
  expect(target.shown).toEqual({ thermostat_mode: 'off', 'thermostat_mode.heating': 'dhw' });
  expect(target.remembered).toEqual([['thermostat_mode', 'off'], ['thermostat_mode.heating', 'dhw']]);
  expect(target.executeCommand).not.toHaveBeenCalled();
});

test('a value the device cannot take is refused in the user\'s language, and nothing is sent', async () => {
  const target = device({ features: [PATHS.HEATING_CIRCUIT_0_COMFORT], current: { 'thermostat_mode.heatingProgram': 'normal' } });
  await expect(writeCapability(target, 'thermostat_mode.heatingProgram', 'reduced'))
    .rejects.toMatchObject({ code: 'program_follows_schedule', message: en.flow.program_follows_schedule });
  await expect(writeCapability(target, 'thermostat_mode.heatingProgram', 'eco'))
    .rejects.toMatchObject({ code: 'program_not_available', message: en.flow.program_not_available });
  // An error without a text of its own stays as it is
  await expect(writeCapability(target, 'thermostat_mode.heatingProgram', 'party')).rejects.toThrow('Unknown program: party');
  expect(sent(target)).toEqual([]);
  expect(target.shown).toEqual({});
});

test('a refused command stops the write: nothing after it is sent or shown', async () => {
  const target = device({ features: [PATHS.HEATING_CIRCUIT_0_COMFORT, ECO_PROGRAM], current: { 'thermostat_mode.heatingProgram': 'comfort' } });
  target.checkOperatingMode.mockImplementation(() => {});
  target.oAuth2Client.executeCommand.mockResolvedValueOnce({ data: { success: false, reason: 'busy' } });
  await expect(writeCapability(target, 'thermostat_mode.heatingProgram', 'eco')).rejects.toThrow('busy');
  expect(sent(target)).toEqual([[PATHS.HEATING_CIRCUIT_0_COMFORT, 'deactivate', {}]]);
  expect(target.shown).toEqual({});
  expect(target.remembered).toEqual([]);
});

describe('showing written values at once', () => {
  test('a written value is a property value only for a configured capability without mapping', () => {
    expect(writtenProperty('thermostat_mode.heating', 'dhw', [])).toEqual({ path: PATHS.HEATING_CIRCUIT_0_MODE, propertyPath: 'value.value', value: 'dhw' });
    expect(writtenProperty('target_temperature', 21, [PATHS.HEATING_CIRCUIT_0_TARGET_E3]))
      .toEqual({ path: PATHS.HEATING_CIRCUIT_0_TARGET_E3, propertyPath: 'temperature.value', value: 21 });
    expect(writtenProperty('thermostat_mode', 'off', [])).toBeNull();
    expect(writtenProperty('thermostat_mode.hotWaterOneTimeCharge', 'activate', [])).toBeNull();
    expect(writtenProperty('measure_power', 900, [])).toBeNull();
  });

  test('the derived capabilities follow the written value as the next poll will show them', async () => {
    const target = device();
    recordFeatures(target, { data: [reported(PATHS.HEATING_CIRCUIT_0_MODE, { value: { type: 'string', value: 'dhwAndHeating' } })] });
    await showWrittenValues(target, { 'thermostat_mode.heating': 'dhw' });
    expect(target.shown).toEqual({ 'thermostat_mode.heating': 'dhw', thermostat_mode: 'off' });
    expect(target.oAuth2Client.executeCommand).not.toHaveBeenCalled();
  });

  test('a derived capability that was written keeps its written value', async () => {
    const target = device();
    recordFeatures(target, { data: [reported(PATHS.HEATING_CIRCUIT_0_MODE, { value: { type: 'string', value: 'dhwAndHeating' } })] });
    await showWrittenValues(target, { 'thermostat_mode.heating': 'standby', thermostat_mode: 'off' });
    expect(target.setCapabilityValueIfPossible.mock.calls).toEqual([['thermostat_mode.heating', 'standby'], ['thermostat_mode', 'off']]);
  });

  test('without known features, or without a property written, only the written values are shown', async () => {
    const unknown = device();
    await showWrittenValues(unknown, { 'thermostat_mode.heating': 'dhw' });
    expect(unknown.shown).toEqual({ 'thermostat_mode.heating': 'dhw' });

    const charge = device();
    charge.readCapabilityValues = jest.fn();
    await showWrittenValues(charge, { 'thermostat_mode.hotWaterOneTimeCharge': 'activate' });
    expect(charge.readCapabilityValues).not.toHaveBeenCalled();
  });
});

describe('a program switch stays in the features the device last heard of, until the next poll', () => {
  const PROGRAM = 'thermostat_mode.heatingProgram';
  const FEATURES = [PATHS.HEATING_CIRCUIT_0_PROGRAM, PATHS.HEATING_CIRCUIT_0_TARGET, PATHS.HEATING_CIRCUIT_0_REDUCED, PATHS.HEATING_CIRCUIT_0_COMFORT, ECO_PROGRAM];

  // A device after a poll that reported `active` as the active program, comfort and eco on or
  // off, and the program the picker showed for it
  function polled({ active = 'normal', comfort = false, eco = false } = {}) {
    const current = {};
    const target = device({ features: FEATURES, current });
    recordFeatures(target, {
      data: [
        reported(PATHS.HEATING_CIRCUIT_0_PROGRAM, { value: { type: 'string', value: active } }),
        reported(PATHS.HEATING_CIRCUIT_0_TARGET, { temperature: { type: 'number', value: 20 } }),
        reported(PATHS.HEATING_CIRCUIT_0_COMFORT, { active: { type: 'boolean', value: comfort } }),
        reported(ECO_PROGRAM, { active: { type: 'boolean', value: eco } }),
      ],
    });
    current[PROGRAM] = target.readCapabilityValues({ data: knownFeatures(target) }).get(PROGRAM).value;
    // The picker's value follows what the device shows
    target.setCapabilityValueIfPossible.mockImplementation(async (name, value) => {
      target.shown[name] = value;
      current[name] = value;
    });
    return target;
  }
  const isOn = (target, path) => knownFeatures(target).find((feature) => feature.feature === path).properties.active.value;
  const programsShown = (target) => target.setCapabilityValueIfPossible.mock.calls.filter(([name]) => name === PROGRAM).map(([, value]) => value);
  // The program a later write of the set point shows, before the next poll
  async function programAfterSetPoint(target) {
    target.setCapabilityValueIfPossible.mockClear();
    await showWrittenValues(target, { target_temperature: 22 });
    return programsShown(target);
  }

  test('eco switched on still shows when a set point is written after it, not the program before', async () => {
    const target = polled({ active: 'reduced' });
    expect(target.deviceContext().currentValue(PROGRAM)).toBe('reduced');
    await writeCapability(target, PROGRAM, 'eco');
    expect(sent(target)).toEqual([[ECO_PROGRAM, 'activate', {}]]);
    expect(isOn(target, ECO_PROGRAM)).toBe(true);
    // Unchanged, so set again without a change (and without a trigger)
    expect(await programAfterSetPoint(target)).toEqual(['eco']);
  });

  test('switching from comfort to eco keeps both: comfort off, eco on', async () => {
    const target = polled({ comfort: true });
    await writeCapability(target, PROGRAM, 'eco');
    expect(sent(target)).toEqual([[PATHS.HEATING_CIRCUIT_0_COMFORT, 'deactivate', {}], [ECO_PROGRAM, 'activate', {}]]);
    expect([isOn(target, PATHS.HEATING_CIRCUIT_0_COMFORT), isOn(target, ECO_PROGRAM)]).toEqual([false, true]);
    expect(await programAfterSetPoint(target)).toEqual(['eco']);
  });

  test('normal or reduced ends eco: eco is kept off, and the active program as last polled shows at once', async () => {
    // As a Vitocal 222-S, whose active program names the time program's level while eco is on
    const timeProgram = polled({ active: 'reduced', eco: true });
    expect(timeProgram.deviceContext().currentValue(PROGRAM)).toBe('eco');
    await writeCapability(timeProgram, PROGRAM, 'normal');
    expect(sent(timeProgram)).toEqual([[ECO_PROGRAM, 'deactivate', {}]]);
    expect(isOn(timeProgram, ECO_PROGRAM)).toBe(false);
    expect(programsShown(timeProgram)).toEqual(['reduced']);
    expect(await programAfterSetPoint(timeProgram)).toEqual(['reduced']);

    // A device whose active program names eco while it is on: eco shows until the next poll
    const namesEco = polled({ active: 'eco', eco: true });
    await writeCapability(namesEco, PROGRAM, 'reduced');
    expect(sent(namesEco)).toEqual([[ECO_PROGRAM, 'deactivate', {}]]);
    expect(isOn(namesEco, ECO_PROGRAM)).toBe(false);
    expect(programsShown(namesEco)).toEqual(['eco']);
  });

  test('a switch that stops halfway keeps only what went through, and shows the program as unknown', async () => {
    const target = polled({ comfort: true });
    target.oAuth2Client.executeCommand
      .mockResolvedValueOnce({ data: { success: true } })
      .mockRejectedValueOnce(Object.assign(new Error('Internal Server Error'), { status: 500 }));
    await expect(writeCapability(target, PROGRAM, 'eco')).rejects.toMatchObject({ code: 'command_partly_done' });
    expect(target.shown[PROGRAM]).toBeNull();
    // Comfort was ended; whether eco started only a poll tells
    expect([isOn(target, PATHS.HEATING_CIRCUIT_0_COMFORT), isOn(target, ECO_PROGRAM)]).toEqual([false, false]);
    // A later write no longer shows the program that was ended
    expect(await programAfterSetPoint(target)).toEqual(['normal']);
  });

  test('a program that fails at its only command keeps nothing', async () => {
    const target = polled({ active: 'reduced' });
    target.oAuth2Client.executeCommand.mockRejectedValueOnce(Object.assign(new Error('Internal Server Error'), { status: 500 }));
    await expect(writeCapability(target, PROGRAM, 'eco')).rejects.toThrow();
    expect(isOn(target, ECO_PROGRAM)).toBe(false);
    expect(await programAfterSetPoint(target)).toEqual(['reduced']);
  });

  test('a write that finishes while an earlier one still shows its values wins: the earlier one shows the program from it', async () => {
    const target = polled({ active: 'reduced', eco: true });
    recordFeatures(target, { data: [reported(PATHS.HEATING_CIRCUIT_0_MODE, { value: { type: 'string', value: 'dhwAndHeating' } })] });
    // Homey is slow to take the standard mode the first write derives, before its program
    let release;
    let paused;
    const reached = new Promise((resolve) => {
      paused = resolve;
    });
    const showing = target.setCapabilityValueIfPossible.getMockImplementation();
    target.setCapabilityValueIfPossible.mockImplementationOnce(async (name, value) => {
      expect(name).toBe('thermostat_mode');
      paused();
      await new Promise((resolve) => {
        release = resolve;
      });
      return showing(name, value);
    });

    // Normal ends eco; meanwhile a Flow chooses comfort, which finishes first
    const endingEco = writeCapability(target, PROGRAM, 'normal');
    await reached;
    await writeCapability(target, PROGRAM, 'comfort');
    expect(target.shown[PROGRAM]).toBe('comfort');
    release();
    await endingEco;

    expect(sent(target)).toEqual([
      [ECO_PROGRAM, 'deactivate', {}],
      [ECO_PROGRAM, 'deactivate', {}],
      [PATHS.HEATING_CIRCUIT_0_COMFORT, 'activate', {}],
    ]);
    expect(target.shown[PROGRAM]).toBe('comfort');
    expect(programsShown(target).at(-1)).toBe('comfort');
  });

  test('a write that finishes while an earlier one still shows its own value keeps what it changed', async () => {
    const target = polled({ active: 'reduced' });
    // Homey takes the program at once but is slow to answer
    let release;
    let paused;
    const reached = new Promise((resolve) => {
      paused = resolve;
    });
    const showing = target.setCapabilityValueIfPossible.getMockImplementation();
    target.setCapabilityValueIfPossible.mockImplementationOnce(async (name, value) => {
      await showing(name, value);
      paused();
      await new Promise((resolve) => {
        release = resolve;
      });
    });

    // Eco is switched on; meanwhile a Flow chooses normal, which ends it and finishes first
    const switchingOn = writeCapability(target, PROGRAM, 'eco');
    await reached;
    await writeCapability(target, PROGRAM, 'normal');
    release();
    await switchingOn;

    expect(sent(target)).toEqual([[ECO_PROGRAM, 'activate', {}], [ECO_PROGRAM, 'deactivate', {}]]);
    expect(isOn(target, ECO_PROGRAM)).toBe(false);
    expect(target.shown[PROGRAM]).toBe('reduced');
    // A set point before the next poll does not bring eco back
    expect(await programAfterSetPoint(target)).toEqual(['reduced']);
  });

  test('the devices sharing the poll keep it too, on the same heating circuit only', async () => {
    const target = polled({ active: 'reduced' });
    const other = (circuit) => ({ _heatingCircuitId: circuit, showWrittenValues: jest.fn(async () => {}), error: jest.fn() });
    const sameCircuit = other('0');
    const otherCircuit = other('1');
    const hotWater = other(undefined);
    target.sharingDevices = () => [target, sameCircuit, otherCircuit, hotWater];
    await writeCapability(target, PROGRAM, 'eco');
    const eco = [{ path: ECO_PROGRAM, propertyPath: 'active.value', value: true }];
    expect(sameCircuit.showWrittenValues.mock.calls).toEqual([[{ [PROGRAM]: 'eco' }, eco]]);
    expect(otherCircuit.showWrittenValues).not.toHaveBeenCalled();
    expect(hotWater.showWrittenValues).not.toHaveBeenCalled();

    // Ending it shows no value, and keeps eco off there as well
    sameCircuit.showWrittenValues.mockClear();
    await writeCapability(target, PROGRAM, 'normal');
    expect(sameCircuit.showWrittenValues.mock.calls).toEqual([[{}, [{ path: ECO_PROGRAM, propertyPath: 'active.value', value: false }]]]);

    // A value written elsewhere than on the heating circuit still shows on every device
    sameCircuit.showWrittenValues.mockClear();
    await showOnSharingDevices(target, { 'target_temperature.hotWater': 50 });
    for (const shown of [sameCircuit, otherCircuit, hotWater]) {
      expect(shown.showWrittenValues.mock.calls).toEqual([[{ 'target_temperature.hotWater': 50 }, []]]);
    }
  });
});

describe('a configured capability', () => {
  test('is sent with its command, then shows on every capability of the same property', async () => {
    const target = device();
    target.showWrittenValues = jest.fn(async () => {});
    await expect(executeCommand(target, PATHS.HEATING_CIRCUIT_0_TARGET, HEATING_TARGET, 21)).resolves.toBe(true);
    expect(sent(target)).toEqual([[PATHS.HEATING_CIRCUIT_0_TARGET, 'setTemperature', { targetTemperature: 21 }]]);
    expect(target.checkOperatingMode).toHaveBeenCalledWith(PATHS.HEATING_CIRCUIT_0_TARGET, 21);
    expect(target.showWrittenValues).toHaveBeenCalledWith({ 'target_temperature.heating': 21, target_temperature: 21 });
    expect(target.remembered).toEqual([['target_temperature.heating', 21]]);
  });

  test('a refused check sends and shows nothing', async () => {
    const target = device();
    target.showWrittenValues = jest.fn(async () => {});
    target.checkOperatingMode.mockImplementation(() => {
      throw new Error('refused');
    });
    await expect(executeCommand(target, PATHS.HEATING_CIRCUIT_0_TARGET, HEATING_TARGET, 21)).rejects.toThrow('refused');
    expect(sent(target)).toEqual([]);
    expect(target.showWrittenValues).not.toHaveBeenCalled();
  });
});

test('an operating mode the heating circuit does not have is refused in the user\'s language', () => {
  const target = { homey: { __: () => undefined }, _operatingModes: [{ id: 'dhw' }, { id: 'dhwAndHeating' }] };
  expect(() => checkOperatingMode(target, PATHS.HEATING_CIRCUIT_0_MODE, 'forcedReduced'))
    .toThrow(expect.objectContaining({ code: 'mode_not_supported' }));
  expect(() => checkOperatingMode(target, PATHS.HEATING_CIRCUIT_0_MODE, 'dhw')).not.toThrow();
  // Other writes, and devices whose modes are not known, are not checked
  expect(() => checkOperatingMode(target, PATHS.HEATING_CIRCUIT_0_TARGET, 'forcedReduced')).not.toThrow();
  expect(() => checkOperatingMode({ _operatingModes: [] }, PATHS.HEATING_CIRCUIT_0_MODE, 'forcedReduced')).not.toThrow();
});
