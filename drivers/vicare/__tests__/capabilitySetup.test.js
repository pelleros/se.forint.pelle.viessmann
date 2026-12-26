/* eslint-env jest */

'use strict';

// capabilitySetup.js: the rules for which capabilities a device has and how they are set up. What
// each installation type gets in the end is in the capability matrix (capabilityMatrix.json); the
// upgrade simulations start devices paired on 1.0.14 with the same functions.

const { PATHS, getCapability } = require('../config');
const { MODE_TITLES } = require('../config/modes');
const { featureMapper } = require('../featureMapper');
const {
  initializeCapabilities, updateCapabilityOptions, initializeOperatingModes, registerCapabilityListeners, optionsPath, withModeTitles, commandOptionsChanged,
} = require('../capabilitySetup');

const HOT_WATER = getCapability(PATHS.HOT_WATER_TEMP).capabilityName;
const OUTSIDE = getCapability(PATHS.OUTSIDE_TEMP).capabilityName;
const COMPRESSOR = getCapability(PATHS.COMPRESSOR).capabilityName;
const MODE = getCapability(PATHS.HEATING_CIRCUIT_0_MODE).capabilityName;

// A device with the parts of the Homey SDK that the setup uses, in memory
function fakeDevice({
  features = [], roles = ['type:heatpump'], capabilities = [], operatingModes, options = {}, values = {},
} = {}) {
  const shown = new Map(capabilities.map((name) => [name, values[name] ?? null]));
  const capabilityOptions = { ...options };
  const listeners = new Map();
  return {
    _features: features,
    _roles: roles,
    _constraints: {},
    _operatingModes: operatingModes,
    listeners,
    capabilityOptions,
    log: jest.fn(),
    error: jest.fn(),
    getRoles: () => roles,
    getEnabledGroups: () => [],
    deviceContext: () => ({
      features, operatingModes: operatingModes || [], commandMetadata: undefined, language: 'en', currentValue: () => undefined,
    }),
    getCapabilities: () => [...shown.keys()],
    hasCapability: (name) => shown.has(name),
    addCapability: jest.fn(async (name) => {
      shown.set(name, null);
    }),
    removeCapability: jest.fn(async (name) => {
      shown.delete(name);
    }),
    getCapabilityValue: (name) => shown.get(name),
    getCapabilityOptions: (name) => capabilityOptions[name],
    setCapabilityOptions: jest.fn(async (name, value) => {
      capabilityOptions[name] = value;
    }),
    registerCapabilityListener: jest.fn((name, listener) => listeners.set(name, listener)),
    writeCapability: jest.fn(async () => true),
  };
}

describe('capabilities', () => {
  test('a stored feature adds its capability with its options first; a capability nothing produces stays and is logged', async () => {
    const device = fakeDevice({ features: [PATHS.HOT_WATER_TEMP], capabilities: [OUTSIDE] });
    await initializeCapabilities(device);

    expect(device.getCapabilities()).toContain(HOT_WATER);
    expect(device.getCapabilities()).toContain(OUTSIDE);
    expect(device.removeCapability).not.toHaveBeenCalled();
    expect(device.log).toHaveBeenCalledWith(`Kept capability: ${OUTSIDE} (no stored feature produces it)`);
    const optionsSet = device.setCapabilityOptions.mock.calls.findIndex(([name]) => name === HOT_WATER);
    const added = device.addCapability.mock.calls.findIndex(([name]) => name === HOT_WATER);
    expect(device.setCapabilityOptions.mock.invocationCallOrder[optionsSet]).toBeLessThan(device.addCapability.mock.invocationCallOrder[added]);
  });

  test('without a stored feature list nothing is added or removed', async () => {
    const device = fakeDevice({ features: undefined, capabilities: [OUTSIDE] });
    device._features = undefined;
    await initializeCapabilities(device);
    expect(device.getCapabilities()).toEqual([OUTSIDE]);
    expect(device.error).toHaveBeenCalledWith('No stored feature list, capabilities are left unchanged');
  });

  test('roles that say what the device is add only what they allow and remove nothing; inferred roles only ever add', async () => {
    const boiler = fakeDevice({ features: [PATHS.COMPRESSOR], roles: ['type:boiler'] });
    await initializeCapabilities(boiler);
    expect(boiler.getCapabilities()).not.toContain(COMPRESSOR);
    const keeps = fakeDevice({ features: [PATHS.COMPRESSOR], roles: ['type:boiler'], capabilities: [COMPRESSOR] });
    await initializeCapabilities(keeps);
    expect(keeps.getCapabilities()).toContain(COMPRESSOR);
    expect(keeps.removeCapability).not.toHaveBeenCalled();

    // No role tag of its own: the stored feature keeps the capability, whatever roles are inferred
    const unknown = fakeDevice({ features: [PATHS.COMPRESSOR], roles: [], capabilities: [COMPRESSOR] });
    await initializeCapabilities(unknown);
    expect(unknown.getCapabilities()).toContain(COMPRESSOR);
  });

  test('removed: what an optional group turned off, and a standard thermostat whose set point is no room temperature', async () => {
    const diagnostic = featureMapper.capabilitiesFor(Object.values(PATHS), ['type:heatpump'], ['diagnostic'])
      .find(({ path }) => !featureMapper.isInEnabledGroup(path, []));
    const off = fakeDevice({ features: [diagnostic.path], capabilities: [diagnostic.capability.capabilityName] });
    await initializeCapabilities(off);
    expect(off.removeCapability).toHaveBeenCalledWith(diagnostic.capability.capabilityName);
    expect(off.log).toHaveBeenCalledWith(`Removed capability: ${diagnostic.capability.capabilityName} (its group is off)`);

    // The normal program up to 80 °C without a heating curve or room sensor: boiler water
    const boilerWater = fakeDevice({ features: [PATHS.HEATING_CIRCUIT_0_TARGET], capabilities: ['target_temperature'] });
    boilerWater._constraints = { [PATHS.HEATING_CIRCUIT_0_TARGET]: { targetTemperature: { min: 20, max: 80 } } };
    boilerWater._listeners = ['target_temperature', 'target_temperature.heating'];
    await initializeCapabilities(boilerWater);
    expect(boilerWater.getCapabilities()).not.toContain('target_temperature');
    expect(boilerWater.getCapabilities()).toContain('target_temperature.heating');
    expect(boilerWater.log).toHaveBeenCalledWith('Removed capability: target_temperature (not for this device)');
    // Added again later, it gets its listener again
    expect(boilerWater._listeners).toEqual(['target_temperature.heating']);
  });

  test('a retired capability is removed', async () => {
    const device = fakeDevice({ features: [PATHS.COMPRESSOR], capabilities: ['measure_something_active.compressor'] });
    await initializeCapabilities(device);
    expect(device.getCapabilities()).not.toContain('measure_something_active.compressor');
    expect(device.log).toHaveBeenCalledWith('Removed capability: measure_something_active.compressor (retired)');
  });

  test('a capability Homey refuses to remove is logged; the start goes on', async () => {
    const diagnostic = featureMapper.capabilitiesFor(Object.values(PATHS), ['type:heatpump'], ['diagnostic'])
      .find(({ path }) => !featureMapper.isInEnabledGroup(path, []));
    const device = fakeDevice({ features: [diagnostic.path, PATHS.HOT_WATER_TEMP], capabilities: [diagnostic.capability.capabilityName] });
    device.removeCapability.mockRejectedValueOnce(new Error('refused'));
    await expect(initializeCapabilities(device)).resolves.toBeUndefined();
    expect(device.error).toHaveBeenCalledWith(`Could not remove capability ${diagnostic.capability.capabilityName}:`, expect.any(Error));
    expect(device.getCapabilities()).toContain(HOT_WATER);
  });

  test('a capability that cannot be added is logged and the others are still added', async () => {
    const device = fakeDevice({ features: [PATHS.HOT_WATER_TEMP, PATHS.OUTSIDE_TEMP] });
    device.addCapability.mockImplementationOnce(async () => {
      throw new Error('refused');
    });
    await initializeCapabilities(device);
    expect(device.error).toHaveBeenCalledWith(expect.stringContaining('Error handling capability'), expect.any(Error));
    expect(device.addCapability.mock.calls.length).toBeGreaterThan(1);
  });
});

describe('options', () => {
  test('a derived capability takes the options of its first source, a configured one those of the path it writes to', () => {
    expect(optionsPath('thermostat_mode', [])).toBe(featureMapper.derivedByName('thermostat_mode').sources[0]);
    expect(optionsPath('target_temperature', [PATHS.HEATING_CIRCUIT_0_TARGET_E3])).toBe(PATHS.HEATING_CIRCUIT_0_TARGET_E3);
    expect(optionsPath('target_temperature', [])).toBe(PATHS.HEATING_CIRCUIT_0_TARGET);
    expect(optionsPath('no_such_capability', [])).toBeUndefined();
  });

  test('every capability gets its options again; one that fails is logged', async () => {
    const device = fakeDevice({ features: [PATHS.HOT_WATER_TEMP], capabilities: [HOT_WATER, 'no_such_capability', OUTSIDE] });
    device.setCapabilityOptions.mockImplementationOnce(async () => {
      throw new Error('refused');
    });
    await updateCapabilityOptions(device);
    expect(device.setCapabilityOptions.mock.calls.map(([name]) => name)).toEqual([HOT_WATER, OUTSIDE]);
    expect(device.error).toHaveBeenCalledWith(`Could not update the options of ${HOT_WATER}:`, expect.any(Error));
  });
});

describe('operating modes', () => {
  test('modes the app knows get their translated titles; other modes keep theirs', () => {
    const quiet = { id: 'quiet', title: { en: 'Quiet' } };
    expect(withModeTitles([{ id: 'dhw', title: { en: 'Hot water only' } }, quiet])).toEqual([{ id: 'dhw', title: MODE_TITLES.dhw }, quiet]);
    expect(withModeTitles(undefined)).toEqual([]);
  });

  test('the mode capability offers the device\'s modes: the ones it had first, then the device\'s others', async () => {
    const current = ['dhw', 'dhwAndHeating', 'heating', 'standby'].map((id) => ({ id, title: MODE_TITLES[id] }));
    const quiet = { id: 'quiet', title: { en: 'Quiet' } };
    const device = fakeDevice({
      capabilities: [MODE], options: { [MODE]: { title: { en: 'Operating mode' }, values: current } }, operatingModes: [{ id: 'dhwAndHeating' }, { id: 'dhw' }, quiet],
    });
    await initializeOperatingModes(device);
    expect(device.capabilityOptions[MODE]).toEqual({ title: { en: 'Operating mode' }, values: [current[0], current[1], quiet] });
  });

  test('without known modes, or without the capability, nothing changes', async () => {
    const noModes = fakeDevice({ capabilities: [MODE], operatingModes: [] });
    await initializeOperatingModes(noModes);
    const noCapability = fakeDevice({ operatingModes: [{ id: 'dhw' }] });
    await initializeOperatingModes(noCapability);
    expect(noModes.setCapabilityOptions).not.toHaveBeenCalled();
    expect(noCapability.setCapabilityOptions).not.toHaveBeenCalled();
  });
});

describe('listeners', () => {
  test('one listener per writable capability the device has, registered once', async () => {
    const device = fakeDevice({ capabilities: ['target_temperature', HOT_WATER] });
    await registerCapabilityListeners(device);
    await registerCapabilityListeners(device);
    expect(device.registerCapabilityListener.mock.calls.map(([name]) => name)).toEqual(['target_temperature']);
    expect(device._listeners).toEqual(['target_temperature']);
  });

  test('a capability the device gets later gets its listener on the next run', async () => {
    const device = fakeDevice();
    await registerCapabilityListeners(device);
    expect(device.registerCapabilityListener).not.toHaveBeenCalled();
    await device.addCapability('target_temperature');
    await registerCapabilityListeners(device);
    expect(device.listeners.has('target_temperature')).toBe(true);
  });

  test('a value that equals the current one sends nothing while it is current; another value is written', async () => {
    const device = fakeDevice({ capabilities: ['target_temperature'], values: { target_temperature: 20 } });
    // A poll showed the values a moment ago
    const health = { lastUpdateAt: Date.now() - 30 * 1000 };
    device.getMonitor = () => ({ health });
    await registerCapabilityListeners(device);
    const listener = device.listeners.get('target_temperature');
    await listener(20);
    expect(device.writeCapability).not.toHaveBeenCalled();
    await listener(21);
    expect(device.writeCapability).toHaveBeenCalledWith('target_temperature', 21);
    // Homey's copy may be behind the heating system (changed in the ViCare app): sent
    health.lastUpdateAt = Date.now() - 5 * 60 * 1000;
    await listener(20);
    expect(device.writeCapability).toHaveBeenLastCalledWith('target_temperature', 20);
  });

  test('a listener that cannot be registered is logged and tried again on the next run', async () => {
    const device = fakeDevice({ capabilities: ['target_temperature'] });
    device.registerCapabilityListener.mockImplementationOnce(() => {
      throw new Error('refused');
    });
    await registerCapabilityListeners(device);
    expect(device.error).toHaveBeenCalledWith('Error setting up listener for target_temperature:', expect.any(Error));
    await registerCapabilityListeners(device);
    expect(device._listeners).toEqual(['target_temperature']);
  });
});

test('options that follow the commands are set again only when one of them changed', () => {
  expect(commandOptionsChanged(['setable'], { setable: true, values: [1] }, { setable: false, values: [1] })).toBe(true);
  expect(commandOptionsChanged(['setable'], { setable: true, values: [1] }, { setable: true, values: [2] })).toBe(false);
  // A device whose options never had it yet
  expect(commandOptionsChanged(['setable'], {}, { setable: true })).toBe(true);
  expect(commandOptionsChanged(['setable'], {}, {})).toBe(false);
  expect(commandOptionsChanged(undefined, {}, { setable: true })).toBe(false);
});

test('a list among them is compared by its content', () => {
  const entry = (id, title = { en: id, sv: id }) => ({ id, title });
  const changed = (shown, wanted) => commandOptionsChanged(['setable', 'values'], { setable: true, values: shown }, { setable: true, values: wanted });
  expect(changed([entry('normal'), entry('eco')], [entry('normal'), entry('eco')])).toBe(false);
  // As Homey may give them back: keys in another order, and more of them
  expect(changed([{ title: { sv: 'eco', en: 'eco' }, id: 'eco', extra: 1 }], [entry('eco')])).toBe(false);
  expect(changed([entry('normal')], [entry('normal'), entry('eco')])).toBe(true);
  expect(changed([entry('normal'), entry('eco')], [entry('normal')])).toBe(true);
  expect(changed([entry('eco'), entry('normal')], [entry('normal'), entry('eco')])).toBe(true);
  expect(changed([entry('eco', { en: 'Eco' })], [entry('eco', { en: 'Eco', sv: 'Spar' })])).toBe(true);
  for (const none of [undefined, null, 'eco', [null], ['eco']]) expect(changed(none, [entry('eco')])).toBe(true);
});
