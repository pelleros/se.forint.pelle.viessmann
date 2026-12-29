/* eslint-env jest */

'use strict';

// Simulates the update from 2.0.2, the version in the App Store, for every fixture device (ours
// and PyViCare's): the ViCare device and its extra devices, as 2.0.2 paired and started them
// (test/release-2.0.2/devices.json), start on this version against the same installation.
// Nothing may be removed, every capability ID must be a registered one, what pairing stored is
// what 2.0.2 stored and is kept, and every device polls without errors. The updates from 1.0.14
// and 1.0.16 have their own simulations.

// eslint-disable-next-line global-require
jest.mock('homey-oauth2app', () => require('../../../test/helpers/fakeHomeyOAuth2App'));

const registry = require('./registry.json');
const { PATHS } = require('../config');
const { findFixtureDevice } = require('../../../test/helpers/fixtureDevices');
const {
  baseline, storeHash, listOf, startViCareDevice, startExtraDevices,
} = require('../../../test/helpers/upgradeFrom202');

const registered = (driverId) => (driverId === 'vicare' ? registry.capabilities : registry.drivers[driverId].capabilities);

beforeEach(() => {
  jest.spyOn(Math, 'random').mockReturnValue(0.5); // regular (filtered) polls only
});

afterEach(() => {
  jest.restoreAllMocks();
});

test('the 2.0.2 baseline has devices of every kind', () => {
  const entries = Object.values(baseline.devices);
  expect(entries.length).toBeGreaterThan(50);
  for (const driverId of ['heating-circuit', 'hot-water', 'room']) {
    expect(entries.filter((entry) => entry[driverId]?.length).length).toBeGreaterThan(0);
  }
});

describe.each(Object.entries(baseline.devices))('upgrade from 2.0.2: %s', (name, frozen) => {
  test('nothing is removed, IDs are registered, the store is kept and every device polls', async () => {
    const fixture = findFixtureDevice(name);
    const {
      setup, client, device, paired,
    } = await startViCareDevice(fixture, frozen.vicare);

    // Pairing stores what 2.0.2 stored, so the simulated device is a 2.0.2 device
    expect(storeHash(paired)).toBe(frozen.vicare.paired);
    const before = listOf(frozen.vicare.capabilities);
    expect(device.removeCapability).not.toHaveBeenCalled();
    const after = device.getCapabilities();
    expect(after).toEqual(expect.arrayContaining(before));
    after.forEach((id) => expect(registered('vicare')).toContain(id));
    // Viessmann's consumption figures for today so far come next to yesterday's
    const today = before.filter((id) => /^measure_(electricity|gas)_yesterday\./.test(id)).map((id) => id.replace('_yesterday.', '_today.'));
    expect(after).toEqual(expect.arrayContaining(today));
    // The solar yield comes on every device that stored its feature, and on no other
    const solar = paired.features.includes(PATHS.SOLAR_YIELD) ? ['measure_solar_today', 'measure_solar_yesterday'] : [];
    expect(after.filter((id) => id.startsWith('measure_solar_'))).toEqual(solar);
    // The store keeps the keys 2.0.2 used
    expect(Object.keys(device.getStore())).toEqual(expect.arrayContaining(baseline.storeKeys.vicare
      .filter((key) => key in paired || ['installationId', 'gatewaySerial', 'deviceId', 'roles', 'version', 'OAuth2SessionId'].includes(key))));
    expect(device.error).not.toHaveBeenCalled();
    expect(device.getAvailable()).toBe(true);

    const extras = await startExtraDevices(fixture, setup, client, frozen);
    // As many extra devices of each kind as 2.0.2 offered
    for (const [driverId, list] of Object.entries(frozen).filter(([key]) => key !== 'vicare')) {
      expect(extras.filter((extra) => extra.driverId === driverId)).toHaveLength(list.length);
    }
    for (const {
      driverId, entry, before: frozenExtra, device: extra,
    } of extras) {
      expect(frozenExtra).toBeDefined();
      expect(storeHash(entry.store)).toBe(frozenExtra.paired);
      expect(extra.removeCapability).not.toHaveBeenCalled();
      expect(extra.getCapabilities()).toEqual(expect.arrayContaining(listOf(frozenExtra.capabilities)));
      extra.getCapabilities().forEach((id) => expect(registered(driverId)).toContain(id));
      expect(Object.keys(extra.getStore())).toEqual(expect.arrayContaining(Object.keys(entry.store)));
      // Every key a started device stores is registered (the library's own login keys aside)
      Object.keys(extra.getStore()).filter((key) => !key.startsWith('OAuth2'))
        .forEach((key) => expect(registry.drivers[driverId].store).toContain(key));
      expect(extra.error).not.toHaveBeenCalled();
    }
  });
});

test('a Vitocal 222 that reports only how long its heating rod has run gets the rod last, without a full read', async () => {
  const frozen = baseline.devices.vitocal_222.vicare;
  const before = listOf(frozen.capabilities);
  expect(before).not.toContain('measure_heatingrod_active');

  const { client, device } = await startViCareDevice(findFixtureDevice('vitocal_222'), frozen);

  const added = device.getCapabilities().slice(before.length);
  expect(device.getCapabilities().slice(0, before.length)).toEqual(before);
  expect(added).toContain('measure_heatingrod_active');
  expect(device.getCapabilityOptions('measure_heatingrod_active').title.en).toBe('Heating rod running');
  expect(device.getCapabilityValue('measure_heatingrod_active')).toBe(false);
  expect(client.getFeatures.mock.calls.filter(([request]) => request.filter === undefined)).toEqual([]);
});
