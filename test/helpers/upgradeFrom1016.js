'use strict';

// Simulates the update from 1.0.16 (commit 7acde3d), as upgradeFrom1014.js does from 1.0.14: a
// device store built the way 1.0.16 paired a device, with the capabilities 1.0.16 gave it, starts
// on the current code. 1.0.16's configuration, roles and heating circuit modules are frozen in
// test/release-1.0.16/ (verbatim copies, checked against the commit where git has it), and the
// pairing and capability code of its driver and device below, so the simulation keeps describing
// what is installed on users' Homeys.
//
// Needs the in-memory Homey fake; call this in the test file before requiring this helper:
//   jest.mock('homey-oauth2app', () => require('<path>/test/helpers/fakeHomeyOAuth2App'));

const ViessmannDriver = require('../../drivers/vicare/driver');
const ViessmannDevice = require('../../drivers/vicare/device');
const { respond } = require('./upgradeFrom1014');
const config1016 = require('../release-1.0.16/config');
const roles1016 = require('../release-1.0.16/roles');
const heatingCircuit1016 = require('../release-1.0.16/heatingCircuit');

const RELEASE_1016 = '7acde3d';
const clone = (value) => JSON.parse(JSON.stringify(value));

// drivers/vicare/driver.js _readDeviceMetadata in 1.0.16
function pairedStore1016(rawResponse, selectedCircuit = 'auto') {
  const heatingCircuitId = heatingCircuit1016.detectHeatingCircuit(rawResponse.data, selectedCircuit);
  const response = heatingCircuit1016.normalizeCircuitFeatures(rawResponse, heatingCircuitId);
  const features = [];
  const constraints = {};
  const commandMetadata = {};
  for (const feature of response.data) {
    if (feature.isEnabled && feature.properties?.status?.value !== 'notConnected') {
      features.push(feature.feature);
      if (feature.commands && typeof feature.commands === 'object') {
        commandMetadata[feature.feature] = feature.commands;
        constraints[feature.feature] = {};
        Object.values(feature.commands).forEach((command) => {
          Object.entries(command?.params || {}).forEach(([paramName, param]) => {
            if (param?.constraints) constraints[feature.feature][paramName] = param.constraints;
          });
        });
      }
    }
  }
  const operatingModes = [];
  try {
    const mainOpMode = response.data.find((item) => item.feature === config1016.PATHS.HEATING_CIRCUIT_0_MODE);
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
    // not critical in 1.0.16 either
  }
  return {
    features, constraints, operatingModes, heatingCircuitId, commandMetadata,
  };
}

// drivers/vicare/device.js initializeCapabilities in 1.0.16: every capability of a stored feature
// whose required role the device has (getRoles: the stored roles, their aliases, and roles
// inferred from the features when the stored ones say nothing)
function capabilitiesFor1016({ features, roles }) {
  const effective = roles1016.effectiveRoles(roles, roles1016.inferRoles(features));
  const capabilities = new Set();
  for (const path of Object.values(config1016.PATHS)) {
    const feature = config1016.FEATURES[path];
    if ((feature?.requireRole && !effective.includes(feature.requireRole)) || !features.includes(path)) continue;
    for (const { capabilityName } of feature?.capabilities || []) capabilities.add(capabilityName);
  }
  return [...capabilities].sort();
}

/**
 * Pairs a device the 1.0.16 way from `before`, then starts it on the current code against an
 * API that reports `after`.
 * @param {object} options
 * @param {{ installationId: number, gatewaySerial: string, deviceId: string, roles: string[] }} options.identity
 * @param {{ data: object[] }} options.before features response at pairing time
 * @param {{ data: object[] }} [options.after] features response today (default: `before`)
 */
async function upgradeFrom1016({ identity, before, after = before }) {
  const store = { ...identity, ...pairedStore1016(before), version: '1.0.16' };
  const capabilitiesBefore = capabilitiesFor1016(store);
  const data = { id: `${identity.installationId}-${identity.gatewaySerial}-${identity.deviceId}` };

  const driver = new ViessmannDriver();
  const device = new ViessmannDevice();
  device.driver = driver;
  device.__store = clone(store);
  device.__data = clone(data);
  // The settings 1.0.16 had; the update interval, event log and optional groups are new
  device.__settings = { heatingCircuit: 'auto' };
  capabilitiesBefore.forEach((id) => device.__values.set(id, null));
  device.oAuth2Client = {
    getFeatures: jest.fn(async ({ filter }) => respond(after, filter)),
    executeCommand: jest.fn(async () => ({ data: { success: true } })),
  };

  await device.onOAuth2Init();
  // Init does not wait for the first poll
  await device._firstPoll;
  return {
    driver, device, store, data, capabilitiesBefore, pollingKey: data.id,
  };
}

module.exports = {
  RELEASE_1016, pairedStore1016, capabilitiesFor1016, upgradeFrom1016,
};
