'use strict';

// The capability matrix: for every fixture device, what a newly paired device gets on the
// current code (its capabilities in the order it gets them, their options and the Flow cards
// Homey offers on it), written as a compact, diff-friendly golden file.
//
// Needs the in-memory Homey fake; call this in the test file before requiring this helper:
//   jest.mock('homey-oauth2app', () => require('<path>/test/helpers/fakeHomeyOAuth2App'));

const fs = require('fs');
const path = require('path');

const ViessmannDriver = require('../../drivers/vicare/driver');
const ViessmannDevice = require('../../drivers/vicare/device');
const { getCapabilityOptions } = require('../../drivers/vicare/config');
const { GROUPS } = require('../../drivers/vicare/optionalGroups');
const { pairedCapabilities } = require('../../drivers/vicare/capabilitySetup');
const flowCompose = require('../../drivers/vicare/driver.flow.compose.json');
const { loadFixtureDevices } = require('./fixtureDevices');

const MATRIX_FILE = path.join(__dirname, '../../drivers/vicare/__tests__/capabilityMatrix.json');
const APP_VERSION = JSON.parse(fs.readFileSync(path.join(__dirname, '../../.homeycompose/app.json'), 'utf8')).version;

const clone = (value) => JSON.parse(JSON.stringify(value));

// Returns only the requested features, like the API does for ?filter=
function respond(dump, filter) {
  if (filter === undefined) return clone(dump);
  const requested = filter.split(',');
  return { ...clone(dump), data: dump.data.filter((feature) => requested.includes(feature.feature)).map(clone) };
}

/**
 * True when a device with these capabilities matches a Flow card's `$filter`
 * (`capabilities=a|b`: any of them; several keys joined with `&`: all of them).
 * @param {string | undefined} filter
 * @param {string[]} capabilities
 */
function matchesFilter(filter, capabilities) {
  if (!filter) return true;
  return [...new URLSearchParams(filter)].every(([key, value]) => {
    if (key !== 'capabilities') throw new Error(`Unsupported $filter key "${key}" in the capability matrix`);
    return value.split('|').some((capability) => capabilities.includes(capability));
  });
}

/**
 * The Flow cards Homey offers on a device with these capabilities, as "group/id". A deprecated
 * card is not offered for new Flows (it still runs in the Flows that use it).
 * @param {string[]} capabilities
 */
function flowCardsFor(capabilities) {
  return ['conditions', 'actions', 'triggers'].flatMap((group) => (flowCompose[group] || [])
    .filter((card) => !card.deprecated && matchesFilter(card.$filter, capabilities))
    .map((card) => `${group.replace(/s$/, '')}/${card.id}`));
}

/**
 * The option keys whose value on the device differs from the configured options (missing
 * keys included as null), or undefined when they are the same.
 */
function optionDifferences(actual, configured) {
  const keys = [...new Set([...Object.keys(configured), ...Object.keys(actual)])];
  const changed = keys.filter((key) => JSON.stringify(actual[key]) !== JSON.stringify(configured[key]));
  if (changed.length === 0) return undefined;
  return Object.fromEntries(changed.map((key) => [key, actual[key] === undefined ? null : actual[key]]));
}

/**
 * The titles that two or more of a capability's values share, as "language: title": a picker
 * would show such a choice twice. Some values share a title on purpose, on the condition that no
 * device offers both (a heat pump's hot water mode efficient is Eco, like eco on other devices).
 * @param {{ title?: Record<string, string> }[] | undefined} values
 * @returns {string[]}
 */
function sharedTitles(values) {
  const seen = new Set();
  const shared = [];
  for (const value of values || []) {
    for (const [language, title] of Object.entries(value.title || {})) {
      const shown = `${language}: ${title}`;
      if (seen.has(shown)) shared.push(shown);
      seen.add(shown);
    }
  }
  return shared;
}

/**
 * Pairs one fixture device the way pairing does today and starts it (including its first,
 * filtered poll), then reads what it has. With `fromList` (the default) Homey creates the device
 * with the capabilities and options of its device list entry, as pairing gives them; without, the
 * device starts empty and gets them on its first start (as devices added before 2.0.0 did).
 * @param {import('./fixtureDevices').FixtureDevice} fixture
 * @param {{ fromList?: boolean }} [options]
 */
async function pairFixture({ features, identity }, { fromList = true } = {}) {
  const driver = new ViessmannDriver();
  driver.homey.manifest = { version: APP_VERSION };
  const metadata = driver._readDeviceMetadata(clone(features));
  const device = new ViessmannDevice();
  device.driver = driver;
  device.__store = clone({
    installationId: identity.installationId,
    gatewaySerial: identity.gatewaySerial,
    deviceId: identity.deviceId,
    roles: identity.roles,
    ...metadata,
    version: APP_VERSION,
  });
  device.__data = { id: `${identity.installationId}-${identity.gatewaySerial}-${identity.deviceId}` };
  device.__settings = { heatingCircuit: 'auto' };
  if (fromList) {
    const { capabilities, capabilitiesOptions } = pairedCapabilities(device.__store);
    for (const capability of capabilities) {
      device.__values.set(capability, null);
      if (capabilitiesOptions[capability]) device.__options.set(capability, clone(capabilitiesOptions[capability]));
    }
  }
  device.oAuth2Client = {
    getFeatures: jest.fn(async ({ filter }) => respond(features, filter)),
    executeCommand: jest.fn(async () => ({ data: { success: true } })),
  };
  device.homey = { __: (key) => key };
  await device.onOAuth2Init();
  // Init does not wait for the first poll
  await device._firstPoll;
  await driver._stopPolling(device.getPollingKey());
  return device;
}

/**
 * The matrix entry of one fixture device.
 * @param {import('./fixtureDevices').FixtureDevice} fixture
 */
async function deviceEntry(fixture) {
  const device = await pairFixture(fixture);
  const capabilities = device.getCapabilities();
  const options = {};
  for (const capability of capabilities) {
    const differences = optionDifferences(device.getCapabilityOptions(capability), getCapabilityOptions(capability));
    if (differences) options[capability] = differences;
  }
  // What each optional group adds when the user turns it on (off for a new device)
  const groups = {};
  for (const group of Object.keys(GROUPS)) {
    await device.applyEnabledGroups([group]);
    const added = device.getCapabilities().filter((capability) => !capabilities.includes(capability));
    if (added.length > 0) groups[group] = added;
    await device.applyEnabledGroups([]);
  }
  return {
    circuit: device.getStoreValue('heatingCircuitId'),
    capabilities,
    options,
    flowCards: flowCardsFor(capabilities),
    ...(Object.keys(groups).length > 0 ? { groups } : {}),
  };
}

/**
 * The whole matrix: the configured options of every capability a fixture device gets, once,
 * and per fixture device what it gets.
 */
async function buildMatrix() {
  const random = jest.spyOn(Math, 'random').mockReturnValue(0.5); // never the extended poll
  try {
    const devices = {};
    for (const fixture of loadFixtureDevices()) devices[fixture.name] = await deviceEntry(fixture);
    const used = [...new Set(Object.values(devices)
      .flatMap((entry) => [...entry.capabilities, ...Object.values(entry.groups || {}).flat()]))].sort();
    return {
      configuredOptions: Object.fromEntries(used.map((capability) => [capability, getCapabilityOptions(capability)])),
      devices,
    };
  } finally {
    random.mockRestore();
  }
}

// One item per line, small objects on one line: a change shows up as a few lines in a diff
function formatMatrix({ configuredOptions, devices }) {
  const json = (value) => JSON.stringify(value);
  const list = (items, indent) => (items.length === 0 ? '[]'
    : `[\n${items.map((item) => `${indent}  ${json(item)}`).join(',\n')}\n${indent}]`);
  const map = (object, indent) => (Object.keys(object).length === 0 ? '{}'
    : `{\n${Object.entries(object).map(([key, value]) => `${indent}  ${json(key)}: ${json(value)}`).join(',\n')}\n${indent}}`);
  const lines = [
    '{',
    `  "_comment": ${list([
      'GENERATED by `npm run matrix` (scripts/updateCapabilityMatrix.js); do not edit by hand.',
      'Per fixture device: the heating circuit pairing picks, the capabilities a newly paired device gets (in the',
      'order it gets them), their options where they differ from configuredOptions, and the Flow cards Homey',
      'offers on it. Every fixture is paired as a heating device, also those the app would not list. "groups":',
      'what each optional group (device setting, off by default) would add.',
    ], '  ')},`,
    `  "configuredOptions": ${map(configuredOptions, '  ')},`,
    '  "devices": {',
    Object.entries(devices).map(([name, entry]) => [
      `    ${json(name)}: {`,
      `      "circuit": ${json(entry.circuit)},`,
      `      "capabilities": ${list(entry.capabilities, '      ')},`,
      `      "options": ${map(entry.options, '      ')},`,
      `      "flowCards": ${list(entry.flowCards, '      ')}${entry.groups ? ',' : ''}`,
      ...(entry.groups ? [`      "groups": ${map(entry.groups, '      ')}`] : []),
      '    }',
    ].join('\n')).join(',\n'),
    '  }',
    '}',
    '',
  ];
  return lines.join('\n');
}

module.exports = {
  MATRIX_FILE, buildMatrix, formatMatrix, matchesFilter, flowCardsFor, optionDifferences, pairFixture, sharedTitles,
};
