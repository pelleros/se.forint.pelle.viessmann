/* eslint-env jest */

'use strict';

// Simulates the update from 1.0.14 for every installation type in test/fixtures/ (and, when
// present, the local raw dumps in documentation/json-example-files/): a device store built the
// way 1.0.14 paired it, with the capabilities 1.0.14 gave it, starts on this version against the
// installation as it reports itself today. Nothing may be removed, every capability ID must be
// a registered one, and the device must reach polling even when the upgrade refresh fails.

const fs = require('fs');
const path = require('path');

// eslint-disable-next-line global-require
jest.mock('homey-oauth2app', () => require('../../../test/helpers/fakeHomeyOAuth2App'));

const ViessmannDriver = require('../driver');
const ViessmannDevice = require('../device');
const { apiError } = require('../../../lib/apiError');
const { PATHS, DERIVED, getAllCapabilities } = require('../config');
const { effectiveRoles, inferRoles } = require('../roles');
const registry = require('./registry.json');

const FIXTURES_DIR = path.join(__dirname, '../../../test/fixtures');
const DOCUMENTATION_DIR = path.join(__dirname, '../../../documentation/json-example-files');
const OLD_API = 'before api endpoint change';

const readJson = (dir, file) => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
const clone = (value) => JSON.parse(JSON.stringify(value));

// The 1.0.14 versions of the code that shaped a paired device, frozen here so that the
// simulation keeps describing what is installed on users' Homeys.

// drivers/vicare/driver.js _getEnabledFeaturesAndOpModes in 1.0.14
function pairedStore1014(response) {
  const features = [];
  const constraints = {};
  for (const feature of response.data) {
    if (feature.isEnabled && feature.properties?.status?.value !== 'notConnected') {
      features.push(feature.feature);
      if (feature.commands) {
        constraints[feature.feature] = {};
        Object.values(feature.commands).forEach((command) => {
          Object.entries(command.params || {}).forEach(([paramName, param]) => {
            if (param.constraints) constraints[feature.feature][paramName] = param.constraints;
          });
        });
      }
    }
  }
  const operatingModes = [];
  try {
    const mainOpMode = response.data.find((item) => item.feature === 'heating.circuits.0.operating.modes.active');
    if (mainOpMode?.isEnabled) {
      const formatString = (str) => str.replace(/([A-Z])/g, ' $1')
        .replace(/^./, (char) => char.toUpperCase())
        .replace(/Dhw/g, 'DHW')
        .trim();
      for (const mode of mainOpMode.commands.setMode.params.mode.constraints.enum) {
        operatingModes.push({ id: mode, title: { en: formatString(mode) } });
      }
    }
  } catch (err) {
    // not critical in 1.0.14 either
  }
  return { features, constraints, operatingModes };
}

// The feature paths config.js mapped in 1.0.14. Their capabilities and roles have not changed
// since; paths added later must not count as capabilities a 1.0.14 device had.
const PATHS_1014 = [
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
  'heating.sensors.temperature.return',
  'heating.primaryCircuit.sensors.temperature.supply',
  'heating.primaryCircuit.sensors.temperature.return',
  'heating.secondaryCircuit.sensors.temperature.supply',
  'heating.boiler.sensors.temperature.main',
  'heating.boiler.sensors.temperature.commonSupply',
  'heating.compressors.0',
  'heating.compressors.0.statistics',
  'heating.burners.0',
  'heating.burners.0.modulation',
  'heating.burners.0.statistics',
  'fuelCell.sensors.temperature.return',
  'fuelCell.sensors.temperature.supply',
  'fuelCell.statistics',
  'fuelCell.operating.phase',
  'fuelCell.operating.modes.active',
];

// The capabilities of every stored feature that passes the role check: what
// initializeCapabilities gives the device, with the given feature paths mapped. The current
// code checks the roles from roles.js (aliases, and roles inferred from the features when the
// device reports no role tag); 1.0.14 checked the stored roles as they are. `storedRolesOnly` is
// 1.0.14: it had no computed capabilities and none that every device gets (alwaysAdd). With
// `derived`, the derived capabilities (2.0.0) whose source is stored and allowed are added.
function capabilitiesFor({ features, roles }, featurePaths = Object.values(PATHS), { storedRolesOnly = false, derived = true } = {}) {
  const allowed = storedRolesOnly ? roles : effectiveRoles(roles, inferRoles(features));
  const passes = (featurePath) => {
    const { requireRole } = ViessmannDevice.FEATURES[featurePath];
    return features.includes(featurePath) && (!requireRole || allowed.includes(requireRole));
  };
  const capabilities = new Set();
  for (const featurePath of featurePaths) {
    const capabilityConfigs = getAllCapabilities(featurePath).filter((capability) => !(storedRolesOnly && capability.computed));
    const { requireRole, alwaysAdd, group } = ViessmannDevice.FEATURES[featurePath];
    const available = features.includes(featurePath) || (alwaysAdd && !storedRolesOnly);
    // Optional groups (diagnostic values) are off until the user turns them on
    if (available && !group && (!requireRole || allowed.includes(requireRole))) {
      capabilityConfigs.forEach((capability) => capabilities.add(capability.capabilityName));
    }
  }
  // Derived capabilities (2.0.0): added when one of their sources is stored and allowed
  for (const capability of derived ? DERIVED : []) {
    if ((!capability.available || capability.available(features)) && capability.sources.some(passes)) {
      capabilities.add(capability.capabilityName);
    }
  }
  return [...capabilities].sort();
}

// drivers/vicare/device.js initializeCapabilities in 1.0.14
// Capabilities that later releases added to feature paths 1.0.14 already mapped
const ADDED_TO_1014_PATHS = ['target_temperature'];
const capabilitiesFor1014 = (store) => capabilitiesFor(store, PATHS_1014, { storedRolesOnly: true, derived: false })
  .filter((id) => !ADDED_TO_1014_PATHS.includes(id));

// Installation id, gateway serial and device id from the feature URIs, roles from the
// installations dump (the gateway with that serial, else the first heating device)
function deviceIdentity(featuresDump, installationsDump) {
  const uri = featuresDump.data.find((feature) => feature.uri)?.uri || '';
  const [, installationId, gatewaySerial, deviceId] = uri.match(/installations\/(\d+)\/gateways\/(\w+)\/devices\/(\w+)/) || [];
  const gateways = [];
  const collect = (value) => {
    if (Array.isArray(value)) value.forEach(collect);
    else if (value && typeof value === 'object') {
      if (Array.isArray(value.devices) && value.serial) gateways.push(value);
      Object.values(value).forEach(collect);
    }
  };
  collect(installationsDump);
  const heatingDevices = gateways.flatMap((gateway) => gateway.devices
    .filter((device) => device.deviceType === 'heating')
    .map((device) => ({ gateway, device })));
  const match = heatingDevices.find(({ gateway, device }) => gateway.serial === gatewaySerial && String(device.id) === deviceId)
    || heatingDevices[0];
  return {
    installationId: Number(installationId) || match.gateway.installationId,
    gatewaySerial: gatewaySerial || match.gateway.serial,
    deviceId: deviceId || String(match.device.id),
    roles: match.device.roles,
  };
}

// An installation that only has heating circuit 1, like some Vitoconnect Optolink setups
function onlyCircuitOne(dump) {
  const result = clone(dump);
  result.data = result.data
    .filter((feature) => !/^heating\.circuits\.[1-9]/.test(feature.feature))
    .map((feature) => {
      const renamed = {
        ...feature,
        feature: feature.feature.replace(/^heating\.circuits\.0(\.|$)/, 'heating.circuits.1$1'),
        uri: feature.uri?.replace(/heating\.circuits\.0(\.|\/|$)/, 'heating.circuits.1$1'),
      };
      if (feature.feature === 'heating.circuits') {
        renamed.properties = { ...feature.properties, enabled: { type: 'array', value: ['1'] } };
      }
      return renamed;
    });
  return result;
}

// Returns only the requested features, like the API does for ?filter=
function respond(dump, filter) {
  if (filter === undefined) return clone(dump);
  const requested = filter.split(',');
  return { ...clone(dump), data: dump.data.filter((feature) => requested.includes(feature.feature)).map(clone) };
}

function fixtureScenarios() {
  const fixture = (name) => readJson(FIXTURES_DIR, name);
  const boiler2016 = fixture('vitodens_200_2016_features.json');
  return [
    {
      name: 'fixtures: Vitocal 222 heat pump, 2024 dump to 2026 dump',
      before: fixture('vitocal_222_2024_features.json'),
      after: fixture('vitocal_222_features.json'),
      installations: fixture('vitocal_222_installations.json'),
      // connected in 2024, notConnected in 2026
      keeps: ['measure_temperature.buffer'],
    },
    {
      name: 'fixtures: Vitodens 200 E3 gas boiler',
      before: fixture('vitodens_200_e3_features.json'),
      after: fixture('vitodens_200_e3_features.json'),
      installations: fixture('vitodens_200_e3_installations.json'),
    },
    {
      name: 'fixtures: Vitodens 200 gas boiler (2016, Optolink)',
      before: boiler2016,
      after: boiler2016,
      installations: fixture('vitodens_200_2016_installations.json'),
    },
    {
      name: 'fixtures: Vitodens 200 E3 gas boiler (TCU)',
      before: fixture('vitodens_200_dh_features.json'),
      after: fixture('vitodens_200_dh_features.json'),
      installations: fixture('vitodens_200_dh_installations.json'),
    },
    {
      name: 'fixtures: Vitovalor PT2 fuel cell',
      before: fixture('vitovalor_pt2_features.json'),
      after: fixture('vitovalor_pt2_features.json'),
      installations: fixture('vitovalor_pt2_installations.json'),
    },
    {
      name: 'fixtures: gas boiler with only heating circuit 1',
      before: onlyCircuitOne(boiler2016),
      after: onlyCircuitOne(boiler2016),
      installations: fixture('vitodens_200_2016_installations.json'),
      circuit: '1',
    },
  ];
}

// Raw dumps are local only (never committed). A scenario whose dumps are not there is skipped,
// so this runs with whatever subset of documentation/json-example-files/ exists.
function documentationScenarios() {
  const exists = (file) => fs.existsSync(path.join(DOCUMENTATION_DIR, file));
  const dump = (file) => readJson(DOCUMENTATION_DIR, file);
  const sameDump = (name, features, installations) => ({
    name, files: [features, installations], before: features, after: features, installations,
  });
  const candidates = [
    {
      name: 'documentation: Vitocal 222 heat pump, 2024 dump to 2026-11-25 dump',
      files: [`${OLD_API}/vitocal_222_features.json`, 'vitocal_222_2026-11-25_features.json', 'vitocal_222_2026-11-25_installations.json'],
      before: `${OLD_API}/vitocal_222_features.json`,
      after: 'vitocal_222_2026-11-25_features.json',
      installations: 'vitocal_222_2026-11-25_installations.json',
      keeps: ['measure_temperature.buffer'],
    },
    sameDump('documentation: Vitodens 200 E3 gas boiler', `${OLD_API}/vitodens_200_e3_features.json`, `${OLD_API}/vitodens_200_e3_installations.json`),
    sameDump('documentation: Vitodens 200 gas boiler (2016, Optolink)', `${OLD_API}/vitodens_200_2016_features.json`, `${OLD_API}/vitodens_200_2016_installations.json`),
    sameDump('documentation: Vitodens 200 E3 gas boiler (TCU)', `${OLD_API}/vitodens_200_DH_features.json`, `${OLD_API}/vitodens_200_Vitovalor_PT2_installations.json`),
    sameDump('documentation: Vitovalor PT2 fuel cell', `${OLD_API}/vitovalor_PT2_features.json`, `${OLD_API}/vitodens_200_Vitovalor_PT2_installations.json`),
  ];
  const scenariosFound = candidates
    .filter((candidate) => candidate.files.every(exists))
    .map(({ files, ...candidate }) => ({
      ...candidate, before: dump(candidate.before), after: dump(candidate.after), installations: dump(candidate.installations),
    }));

  // Only circuit 1: from the Optolink boiler dump, else from the current heat pump dump
  const [circuitSource] = [
    [`${OLD_API}/vitodens_200_2016_features.json`, `${OLD_API}/vitodens_200_2016_installations.json`],
    ['vitocal_222_2026-11-25_features.json', 'vitocal_222_2026-11-25_installations.json'],
  ].filter((files) => files.every(exists));
  if (circuitSource) {
    const source = dump(circuitSource[0]);
    scenariosFound.push({
      name: `documentation: only heating circuit 1 (from ${path.basename(circuitSource[0])})`,
      before: onlyCircuitOne(source),
      after: onlyCircuitOne(source),
      installations: dump(circuitSource[1]),
      circuit: '1',
    });
  }
  return scenariosFound;
}

const scenarios = [...fixtureScenarios(), ...documentationScenarios()];

// Pairs the device the 1.0.14 way, then starts it on this version
async function upgrade(scenario, { refreshFails = false } = {}) {
  const identity = deviceIdentity(scenario.before, scenario.installations);
  const store = { ...identity, ...pairedStore1014(scenario.before), version: '1.0.14' };
  const capabilitiesBefore = capabilitiesFor1014(store);
  const data = { id: `${identity.installationId}-${identity.gatewaySerial}-${identity.deviceId}` };

  const driver = new ViessmannDriver();
  const device = new ViessmannDevice();
  device.driver = driver;
  device.__store = clone(store);
  device.__data = clone(data);
  device.__settings = { heatingCircuit: 'auto' };
  capabilitiesBefore.forEach((id) => device.__values.set(id, null));
  device.oAuth2Client = {
    getFeatures: jest.fn(async ({ filter }) => {
      if (filter === undefined && refreshFails) throw apiError({ status: 503, statusText: 'Service Unavailable' });
      return respond(scenario.after, filter);
    }),
    executeCommand: jest.fn(async () => ({ data: { success: true } })),
  };

  await device.onOAuth2Init();
  await device._firstPoll;
  return {
    driver, device, store, data, capabilitiesBefore, pollingKey: data.id,
  };
}

beforeEach(() => {
  jest.spyOn(Math, 'random').mockReturnValue(0.5); // regular (filtered) polls only
});

afterEach(() => {
  jest.restoreAllMocks();
});

test('test/fixtures provides the installation types to simulate', () => {
  expect(fixtureScenarios().length).toBeGreaterThanOrEqual(6);
});

describe.each(scenarios.map((scenario) => [scenario.name, scenario]))('upgrade from 1.0.14: %s', (_, scenario) => {
  test('the 1.0.14 device has capabilities to lose', () => {
    const store = { ...deviceIdentity(scenario.before, scenario.installations), ...pairedStore1014(scenario.before) };
    expect(capabilitiesFor1014(store).length).toBeGreaterThan(0);
  });

  test.each([
    ['the refresh succeeds', false],
    ['the refresh call throws', true],
  ])('when %s: nothing is removed, IDs are registered and polling starts', async (__, refreshFails) => {
    const {
      driver, device, store, data, capabilitiesBefore, pollingKey,
    } = await upgrade(scenario, { refreshFails });

    // No capability removed, every ID one that this app has always shipped
    expect(device.removeCapability).not.toHaveBeenCalled();
    const capabilitiesAfter = device.getCapabilities().sort();
    expect(capabilitiesAfter).toEqual(expect.arrayContaining(capabilitiesBefore));
    capabilitiesAfter.forEach((id) => expect(registry.capabilities).toContain(id));
    // Exactly the capabilities of the stored (merged) features
    expect(capabilitiesAfter).toEqual(capabilitiesFor(device.getStore()));
    (scenario.keeps || []).forEach((id) => expect(capabilitiesAfter).toContain(id));

    // Identity and stored features: unchanged or grown
    expect(device.getData()).toEqual(data);
    for (const key of ['installationId', 'gatewaySerial', 'deviceId', 'roles']) {
      expect(device.getStoreValue(key)).toEqual(store[key]);
    }
    expect(device.getStoreValue('features')).toEqual(expect.arrayContaining(store.features));

    // The device polls and is available
    expect(driver._devicePollers.has(pollingKey)).toBe(true);
    const polls = device.oAuth2Client.getFeatures.mock.calls.filter(([request]) => request.filter !== undefined);
    expect(polls).toHaveLength(1);
    expect(device.setUnavailable).not.toHaveBeenCalled();
    expect(device.getAvailable()).toBe(true);

    if (refreshFails) {
      // The stored features unchanged; features mapped after 1.0.14 can add capabilities
      expect(device.getStoreValue('features')).toEqual(store.features);
      expect(capabilitiesAfter).toEqual(capabilitiesFor(store));
      expect(device.getStoreValue('heatingCircuitId')).toBeUndefined();
      expect(device.error).toHaveBeenCalledWith(expect.stringContaining('retrying on the next start'), expect.any(Error));
    } else {
      expect(device.getStoreValue('heatingCircuitId')).toBe(scenario.circuit || '0');
      expect(device.getStoreValue('commandMetadata')).toEqual(expect.any(Object));
      if (!scenario.circuit) expect(polls[0][0].filter).toBe(Object.values(PATHS).join(','));
    }
  });

  if (scenario.circuit) {
    test('circuit 1 gets the circuit-0 capability IDs, and commands and polls go to circuit 1', async () => {
      const { device, capabilitiesBefore } = await upgrade(scenario);

      // 1.0.14 only looked at circuit 0, so these are new for this installation
      for (const id of ['thermostat_mode.heating', 'target_temperature.heating']) {
        expect(capabilitiesBefore).not.toContain(id);
        expect(device.hasCapability(id)).toBe(true);
      }
      expect(device.getCapabilities().filter((id) => /circuit[1-9]/.test(id))).toEqual([]);

      const [[poll]] = device.oAuth2Client.getFeatures.mock.calls.filter(([request]) => request.filter !== undefined);
      expect(poll.filter).toContain('heating.circuits.1.operating.modes.active');
      expect(poll.filter).not.toContain('heating.circuits.0.');
      expect(device.getCapabilityValue('thermostat_mode.heating')).not.toBeNull();

      // A mode other than the current one: writing the current value sends nothing
      const modes = device.getStoreValue('operatingModes');
      const mode = modes.find(({ id }) => id !== device.getCapabilityValue('thermostat_mode.heating')) || modes[0];
      await device.__listeners.get('thermostat_mode.heating')(mode.id);
      expect(device.oAuth2Client.executeCommand).toHaveBeenCalledWith(expect.objectContaining({
        feature: 'heating.circuits.1.operating.modes.active', command: 'setMode', body: { mode: mode.id },
      }));
    });
  }
});

// The installation from issue #7: paired on 1.0.14 while the main buffer sensor was connected,
// and the top sensor took over later
describe('upgrade from 1.0.14: Vitocal 222 paired with only the main buffer sensor', () => {
  const withoutTop = (dump) => ({ ...clone(dump), data: dump.data.filter((feature) => feature.feature !== PATHS.BUFFER_TEMP_TOP) });
  const scenario = {
    before: withoutTop(readJson(FIXTURES_DIR, 'vitocal_222_2024_features.json')),
    after: readJson(FIXTURES_DIR, 'vitocal_222_features.json'),
    installations: readJson(FIXTURES_DIR, 'vitocal_222_installations.json'),
  };
  const ADDED = [
    'measure_compressor_number.compressorModulation',
    'measure_cop_number.dhw',
    'measure_cop_number.heating',
    'measure_cop_number.total',
    'measure_heatingrod_active',
  ];
  // Values 2.0.0 reads from features the device already stored at pairing: among them the daily
  // compressor figures, the problem alarm and maintenance action that every device gets, and the
  // standard thermostat, programs and what the device is doing
  const NEW_FROM_STORED_FEATURES = [
    'alarm_problem',
    'button.refreshFeatures',
    'button.sortCapabilities',
    'measure_compressor_number.compressorRuntimePerStartYesterday',
    'measure_compressor_number.compressorStartsLastHour',
    'measure_compressor_number.compressorStartsToday',
    'measure_compressor_number.compressorStartsYesterday',
    'measure_curve_number.circuit0Shift',
    'measure_curve_number.circuit0Slope',
    'measure_dhw_active.charging',
    'measure_frost_active.circuit0',
    'measure_heating_active',
    'measure_holiday_active',
    'measure_operating_state',
    'measure_pump_active.circuit0',
    'measure_pump_active.dhwCirculation',
    'measure_status_text',
    'target_hysteresis.hotWater',
    'target_temperature',
    'target_temperature.heatingComfort',
    'target_temperature.heatingReduced',
    'thermostat_mode',
    'thermostat_mode.heatingProgram',
  ];

  test('the 1.0.14 device has the buffer capability from the main sensor and no COP', async () => {
    const { store, capabilitiesBefore } = await upgrade(scenario);
    expect(store.features).toContain(PATHS.BUFFER_TEMP);
    expect(store.features).not.toContain(PATHS.BUFFER_TEMP_TOP);
    expect(capabilitiesBefore).toContain('measure_temperature.buffer');
    ADDED.forEach((id) => expect(capabilitiesBefore).not.toContain(id));
  });

  test('after the upgrade refresh the buffer reads the top sensor and COP and compressor load are added', async () => {
    const { device, capabilitiesBefore } = await upgrade(scenario);

    expect(device.removeCapability).not.toHaveBeenCalled();
    expect(device.getCapabilities().sort()).toEqual([...capabilitiesBefore, ...ADDED, ...NEW_FROM_STORED_FEATURES].sort());
    expect(device.getStoreValue('features')).toEqual(expect.arrayContaining([
      PATHS.BUFFER_TEMP, PATHS.BUFFER_TEMP_TOP, PATHS.COMPRESSOR_POWER, PATHS.COP_TOTAL, PATHS.COP_HEATING, PATHS.COP_DHW,
    ]));
    expect(device.getCapabilityValue('measure_temperature.buffer')).toBe(34.5);
    expect(ADDED.map((id) => device.getCapabilityValue(id))).toEqual([42, 3, 3.4, 3.3, false]);
  });

  test('when the refresh fails the buffer still reads the top sensor, nothing is removed and only the stored features add values', async () => {
    const { device, capabilitiesBefore } = await upgrade(scenario, { refreshFails: true });

    expect(device.removeCapability).not.toHaveBeenCalled();
    expect(device.getCapabilities().sort()).toEqual([...capabilitiesBefore, ...NEW_FROM_STORED_FEATURES].sort());
    expect(device.getCapabilityValue('measure_temperature.buffer')).toBe(34.5);
  });
});
