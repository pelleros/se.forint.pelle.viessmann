'use strict';

// Simulates the update from 2.0.2 (commit 46fe47c): a ViCare device and its extra devices as
// 2.0.2 paired and started them start on the current code. What 2.0.2 gave each fixture device
// is frozen in test/release-2.0.2/devices.json (generated from the 2.0.2 code): the capabilities,
// a hash of what pairing stored and the store keys. The store itself is paired again here; the
// hash shows that it is what 2.0.2 stored.
//
// Needs the in-memory Homey fake; call this in the test file before requiring this helper:
//   jest.mock('homey-oauth2app', () => require('<path>/test/helpers/fakeHomeyOAuth2App'));

const crypto = require('crypto');
const ViessmannDevice = require('../../drivers/vicare/device');
const { extraEntries } = require('../../drivers/vicare/extraPairing');
const { translate } = require('../../lib/errorMessages');
const {
  clone, extraHomey, addExtraDevice, fixtureClient,
} = require('./extraDevices');
const baseline = require('../release-2.0.2/devices.json');

const RELEASE_202 = baseline.release;
const KINDS = [['circuit', 'heating-circuit'], ['hotWater', 'hot-water'], ['room', 'room']];
const t = (key, tags) => translate(undefined, key, tags);

// A JSON text with the keys sorted, so that the hash does not depend on their order
const canonical = (value) => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
};
const storeHash = (value) => crypto.createHash('sha256').update(canonical(value)).digest('hex').slice(0, 16);
const listOf = (text) => (text ? text.split(' ') : []);

/**
 * The ViCare device of a fixture as 2.0.2 left it, started on the current code.
 * @param {{ name: string, features: { data: any[] }, identity: any }} fixture
 * @param {{ capabilities: string }} frozen the device's entry in devices.json
 */
async function startViCareDevice({ name, features, identity }, frozen) {
  const setup = extraHomey();
  const client = fixtureClient(features);
  const paired = setup.vicare._readDeviceMetadata(clone(features));
  const device = new ViessmannDevice();
  device.driver = setup.vicare;
  device.homey = setup.homey;
  device.__store = clone({
    ...identity, ...paired, version: RELEASE_202, OAuth2SessionId: 'session-1',
  });
  device.__data = { id: `${identity.installationId}-${identity.gatewaySerial}-${identity.deviceId}` };
  device.__settings = { heatingCircuit: 'auto' };
  for (const capability of listOf(frozen.capabilities)) device.__values.set(capability, null);
  device.setWarning = jest.fn(async () => {});
  device.unsetWarning = jest.fn(async () => {});
  device.getName = () => name;
  setup.vicare.getDevices = () => [device];
  device.oAuth2Client = client;
  await device.onOAuth2Init();
  await device._firstPoll;
  return {
    setup, client, device, paired,
  };
}

/**
 * The extra devices of a fixture as 2.0.2 paired them (with the capabilities it gave them),
 * started on the current code next to the ViCare device.
 * @param {{ features: { data: any[] }, identity: any }} fixture
 * @param {ReturnType<typeof extraHomey>} setup
 * @param {any} client
 * @param {Record<string, { paired: string, capabilities: string }[]>} frozen the fixture's entry
 */
async function startExtraDevices({ features, identity }, setup, client, frozen) {
  const source = {
    gateway: { installationId: identity.installationId, serial: identity.gatewaySerial },
    device: { id: identity.deviceId, modelId: 'model', roles: identity.roles },
  };
  const started = [];
  for (const [kind, driverId] of KINDS) {
    const entries = extraEntries(kind, source, clone(features), { t, version: RELEASE_202 });
    for (const [index, entry] of entries.entries()) {
      const before = frozen[driverId]?.[index];
      const capabilities = listOf(before?.capabilities);
      const device = await addExtraDevice(setup, kind, {
        ...entry,
        capabilities,
        capabilitiesOptions: Object.fromEntries(capabilities.map((name) => [name, entry.capabilitiesOptions?.[name] || {}])),
      }, client);
      started.push({
        kind, driverId, entry, before, device,
      });
    }
  }
  return started;
}

module.exports = {
  RELEASE_202, KINDS, baseline, storeHash, listOf, startViCareDevice, startExtraDevices,
};
