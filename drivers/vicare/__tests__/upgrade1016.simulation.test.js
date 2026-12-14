/* eslint-env jest */

'use strict';

// Simulates the update from 1.0.16, the version in the App Store review, for every fixture device
// (ours and PyViCare's): a device paired on 1.0.16 starts on this version against the same
// installation. Nothing may be removed, every capability ID must be a registered one, the store
// keeps what 1.0.16 stored, and the device polls without the one-time refresh that older
// pairings need. The update from 1.0.14, which most users still run, has its own simulations
// (upgrade.simulation.test.js, pyvicare.upgrade.test.js).

// eslint-disable-next-line global-require
jest.mock('homey-oauth2app', () => require('../../../test/helpers/fakeHomeyOAuth2App'));

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const registry = require('./registry.json');
const { loadFixtureDevices } = require('../../../test/helpers/fixtureDevices');
const { capabilitiesFor, respond, filteredPolls } = require('../../../test/helpers/upgradeFrom1014');
const { RELEASE_1016, capabilitiesFor1016, upgradeFrom1016 } = require('../../../test/helpers/upgradeFrom1016');

const REPO_ROOT = path.join(__dirname, '../../..');
const FROZEN_DIR = path.join(REPO_ROOT, 'test/release-1.0.16');
const devices = loadFixtureDevices();

beforeEach(() => {
  jest.spyOn(Math, 'random').mockReturnValue(0.5); // regular (filtered) polls only
});

afterEach(() => {
  jest.restoreAllMocks();
});

const hasRelease = spawnSync('git', ['cat-file', '-e', `${RELEASE_1016}^{commit}`], { cwd: REPO_ROOT }).status === 0;
// CI fetches the whole history (ci.yml): there a missing commit fails instead of skipping
(hasRelease || process.env.CI ? test : test.skip)('the frozen 1.0.16 modules are verbatim copies of the 1.0.16 commit', () => {
  for (const file of fs.readdirSync(FROZEN_DIR)) {
    const original = spawnSync('git', ['show', `${RELEASE_1016}:drivers/vicare/${file}`], { cwd: REPO_ROOT, encoding: 'utf8' });
    expect(original.status).toBe(0);
    expect(fs.readFileSync(path.join(FROZEN_DIR, file), 'utf8')).toBe(original.stdout);
  }
});

test('the fixtures give 1.0.16 devices of every kind', () => {
  const capabilities = devices.map(({ features, identity }) => capabilitiesFor1016({ features: features.data.map((feature) => feature.feature), roles: identity.roles }));
  expect(devices.length).toBeGreaterThan(50);
  expect(capabilities.filter((list) => list.includes('measure_compressor_active')).length).toBeGreaterThan(5);
  expect(capabilities.filter((list) => list.includes('measure_burner_active')).length).toBeGreaterThan(5);
});

describe.each(devices.map(({ name, features, identity }) => [name, features, identity]))('upgrade from 1.0.16: %s', (name, dump, identity) => {
  test('nothing is removed, IDs are registered, the store is kept and polling starts', async () => {
    const {
      driver, device, store, data, capabilitiesBefore, pollingKey,
    } = await upgradeFrom1016({ identity, before: dump });

    // No capability removed, every ID one that this app has always shipped
    expect(device.removeCapability).not.toHaveBeenCalled();
    const capabilitiesAfter = device.getCapabilities().sort();
    expect(capabilitiesAfter).toEqual(expect.arrayContaining(capabilitiesBefore));
    capabilitiesAfter.forEach((id) => expect(registry.capabilities).toContain(id));
    // Exactly the capabilities of the stored features on the current code
    expect(capabilitiesAfter).toEqual(capabilitiesFor(device.getStore()));

    // Identity and what 1.0.16 stored: unchanged (the feature list only grows)
    expect(device.getData()).toEqual(data);
    for (const key of ['installationId', 'gatewaySerial', 'deviceId', 'roles', 'heatingCircuitId', 'constraints', 'operatingModes']) {
      expect(device.getStoreValue(key)).toEqual(store[key]);
    }
    expect(device.getStoreValue('features')).toEqual(expect.arrayContaining(store.features));

    // A 1.0.16 pairing has its circuit and command metadata: no unfiltered refresh, one poll
    expect(device.oAuth2Client.getFeatures.mock.calls.filter(([request]) => request.filter === undefined)).toEqual([]);
    expect(driver._devicePollers.has(pollingKey)).toBe(true);
    expect(filteredPolls(device)).toHaveLength(1);
    expect(device.setUnavailable).not.toHaveBeenCalled();
    expect(device.getAvailable()).toBe(true);
    expect(device.error).not.toHaveBeenCalled();
  });

  test('a later unfiltered poll removes nothing and is processed without errors', async () => {
    const { device } = await upgradeFrom1016({ identity, before: dump });
    const capabilities = device.getCapabilities().sort();

    await device.onFeaturesUpdated(respond(dump), true);

    expect(device.removeCapability).not.toHaveBeenCalled();
    expect(device.getCapabilities().sort()).toEqual(capabilities);
    expect(device.error).not.toHaveBeenCalled();
    expect(device.getAvailable()).toBe(true);
  });
});
