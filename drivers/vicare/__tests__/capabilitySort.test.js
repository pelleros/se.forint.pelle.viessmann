/* eslint-env jest */

'use strict';

// "Sort values" (capabilitySort.js, deviceMonitor.js): a device added on an older version gets
// the order of a newly added device, with the options, values and listeners it had; nothing
// happens when the order is right, a second press starts nothing, and a sort that stops halfway
// loses nothing after the next start.

// eslint-disable-next-line global-require
jest.mock('homey-oauth2app', () => require('../../../test/helpers/fakeHomeyOAuth2App'));

const ViessmannDriver = require('../driver');
const ViessmannDevice = require('../device');
const { featureMapper } = require('../featureMapper');
const { targetOrder, sortPlan, moveCapabilities } = require('../capabilitySort');
const { findFixtureDevice } = require('../../../test/helpers/fixtureDevices');
const { respond } = require('../../../test/helpers/extraDevices');

const clone = (value) => JSON.parse(JSON.stringify(value));
const translate = (key) => key;

// The capabilities a device added on 1.0.x had first, in that order (its hot water set point
// before the standard thermostat, which 2.0.0 adds)
const OLD_ORDER = [
  'measure_temperature.hotWater', 'target_temperature.hotWater', 'target_temperature.heating', 'thermostat_mode.heating',
  'measure_temperature.outside', 'measure_compressor_active', 'measure_compressor_number.compressorHours',
];

/**
 * A ViCare device of a fixture on the in-memory Homey: newly added, or added on an older version
 * (it had `existing` before this version added the rest after them).
 * @param {string} fixture
 * @param {string[]} [existing]
 */
async function deviceOf(fixture, existing = []) {
  const { features, identity } = findFixtureDevice(fixture);
  const driver = new ViessmannDriver();
  driver.homey.manifest = { version: '2.0.0' };
  const card = () => ({ trigger: jest.fn(), registerRunListener: jest.fn(), registerArgumentAutocompleteListener: jest.fn() });
  driver.homey.flow = { getDeviceTriggerCard: card, getConditionCard: card, getActionCard: card };
  const device = new ViessmannDevice();
  device.driver = driver;
  device.__store = {
    installationId: identity.installationId,
    gatewaySerial: identity.gatewaySerial,
    deviceId: identity.deviceId,
    roles: identity.roles,
    ...driver._readDeviceMetadata(clone(features)),
    version: '2.0.0',
  };
  device.__data = { id: `${identity.installationId}-${identity.gatewaySerial}-${identity.deviceId}` };
  device.__settings = { heatingCircuit: 'auto' };
  for (const id of existing) device.__values.set(id, null);
  device.oAuth2Client = {
    getFeatures: jest.fn(async ({ filter }) => respond(clone(features), filter)),
    executeCommand: jest.fn(async () => ({ data: { success: true } })),
  };
  device.homey = {
    __: translate,
    i18n: { getLanguage: () => 'en' },
    notifications: { createNotification: jest.fn(async () => {}) },
  };
  device.getName = () => 'Heat pump';
  await device.onOAuth2Init();
  await driver._stopPolling(device.getPollingKey());
  await device.onFeaturesUpdated(clone(features), false);
  return device;
}

const notifications = (device) => device.homey.notifications.createNotification.mock.calls.map(([{ excerpt }]) => excerpt);
const snapshot = (device) => Object.fromEntries(device.getCapabilities().map((name) => [name, {
  options: device.getCapabilityOptions(name), value: device.getCapabilityValue(name),
}]));

async function sort(device) {
  await device.getMonitor().sortInBackground({ pause: 0 });
  await device.driver._stopPolling(device.getPollingKey());
}

describe('the order wanted', () => {
  test('is the order of new devices; a capability no stored feature gives goes by its place in the order', () => {
    const order = ['a', 'b*', 'c'];
    expect(targetOrder(['c', 'b.2', 'a', 'b.1'], ['a', 'b.1', 'b.2', 'c'], order)).toEqual(['a', 'b.1', 'b.2', 'c']);
    // Not produced: after those of its place, before the next place
    expect(targetOrder(['c', 'b.x', 'a', 'b.1'], ['a', 'b.1', 'c'], order)).toEqual(['a', 'b.1', 'b.x', 'c']);
    // Matching nothing: last, in its order now
    expect(targetOrder(['z', 'a', 'y'], ['a'], order)).toEqual(['a', 'z', 'y']);
  });

  test('moves only from the first capability out of place on', () => {
    expect(sortPlan(['a', 'b', 'c'], ['a', 'b', 'c'])).toEqual([]);
    expect(sortPlan(['a', 'c', 'b', 'd'], ['a', 'b', 'c', 'd'])).toEqual(['b', 'c', 'd']);
    expect(sortPlan(['d', 'a', 'b', 'c'], ['a', 'b', 'c', 'd'])).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('Sort values on a device added on an older version', () => {
  test('gives it the order of a newly added device, with its options, values and listeners', async () => {
    const wanted = (await deviceOf('vitocal_222')).getCapabilities();
    const device = await deviceOf('vitocal_222', OLD_ORDER);
    expect(device.getCapabilities()).not.toEqual(wanted);
    expect(device.getCapabilities().indexOf('target_temperature.hotWater')).toBeLessThan(device.getCapabilities().indexOf('target_temperature'));
    const before = snapshot(device);
    const firstOutOfPlace = device.getCapabilities().findIndex((name, index) => name !== wanted[index]);
    const pause = jest.spyOn(device.driver, '_pausePolling');
    device.removeCapability.mockClear();
    device.addCapability.mockClear();

    await sort(device);

    expect(device.getCapabilities()).toEqual(wanted);
    expect(snapshot(device)).toEqual(before);
    expect(pause).toHaveBeenCalledTimes(1);
    // Moved one at a time, from the first one out of place on, in the order wanted
    const moved = wanted.length - firstOutOfPlace;
    expect(device.removeCapability.mock.calls.map(([name]) => name)).toEqual(wanted.slice(firstOutOfPlace));
    expect(device.addCapability.mock.calls.map(([name]) => name)).toEqual(wanted.slice(firstOutOfPlace));
    // With the hint that the tile's value may have to be chosen again
    expect(notifications(device)).toEqual([
      `Heat pump: the values have been sorted. Moved: ${moved}. If the tile stops showing a value, choose it again in the device's settings.`,
    ]);
    // The listeners work again: writable values, and both maintenance actions
    for (const name of featureMapper.writableCapabilities().filter((id) => device.hasCapability(id))) {
      expect(device.__listeners.has(name)).toBe(true);
    }
    await device.__listeners.get('target_temperature.hotWater')(48);
    expect(device.oAuth2Client.executeCommand).toHaveBeenLastCalledWith(expect.objectContaining({
      feature: 'heating.dhw.temperature.main', command: 'setTargetTemperature', body: { temperature: 48 },
    }));
    expect(device.getCapabilityOptions('button.sortCapabilities')).toMatchObject({ maintenanceAction: true });
    expect(device.__listeners.has('button.refreshFeatures')).toBe(true);
    expect(device.__listeners.has('button.sortCapabilities')).toBe(true);
  });

  test.each([
    ['throws', () => {
      throw new Error('Invalid Capability');
    }],
    ['gives nothing', () => null],
  ])('keeps the options when reading them %s: those a start gives, never empty ones', async (name, unreadable) => {
    const device = await deviceOf('vitocal_222', OLD_ORDER);
    const before = snapshot(device);
    const read = jest.spyOn(device, 'getCapabilityOptions').mockImplementation(unreadable);
    device.setCapabilityOptions.mockClear();

    await sort(device);

    expect(device.setCapabilityOptions.mock.calls.filter(([, options]) => Object.keys(options || {}).length === 0)).toEqual([]);
    read.mockRestore();
    // Title, limits and enum values (the device's own operating modes too) as before
    expect(snapshot(device)).toEqual(before);
    expect(device.getCapabilityOptions('thermostat_mode.heating').values.length).toBeGreaterThan(0);
  });

  test('a capability without options in the config gets none set when Homey gives none', async () => {
    const device = new ViessmannDevice();
    device.__values.set('measure_unknown', 1);
    jest.spyOn(device, 'getCapabilityOptions').mockImplementation(() => null);
    expect(await moveCapabilities(device, ['measure_unknown'], { pause: 0 })).toEqual(['measure_unknown']);
    expect(device.setCapabilityOptions).not.toHaveBeenCalled();
    expect(device.getCapabilityValue('measure_unknown')).toBe(1);
  });

  test('moves only what is out of place', async () => {
    const wanted = (await deviceOf('vitocal_222')).getCapabilities();
    // Added on an older version with the first eight in place already
    const device = await deviceOf('vitocal_222', [...wanted.slice(0, 8), wanted[20]]);
    device.removeCapability.mockClear();
    await sort(device);
    expect(device.getCapabilities()).toEqual(wanted);
    expect(device.removeCapability.mock.calls.map(([name]) => name)).toEqual(wanted.slice(8));
  });

  test('does nothing when the order is right, also when pressed again', async () => {
    const device = await deviceOf('vitodens_200_2016');
    device.removeCapability.mockClear();
    await sort(device);
    await sort(device);
    expect(device.removeCapability).not.toHaveBeenCalled();
    expect(notifications(device)).toEqual(['Heat pump: the values were already in order.', 'Heat pump: the values were already in order.']);
  });

  test('a press while it runs starts nothing', async () => {
    const device = await deviceOf('vitocal_222', OLD_ORDER);
    const monitor = device.getMonitor();
    let finish;
    const run = jest.spyOn(monitor, 'sortInBackground').mockImplementation(() => new Promise((resolve) => {
      finish = resolve;
    }));
    await expect(device.__listeners.get('button.sortCapabilities')(true)).resolves.toBe(true);
    await expect(device.__listeners.get('button.sortCapabilities')(true)).resolves.toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
    finish();
    await monitor.sorting;
    expect(monitor.sorting).toBeNull();
  });

  test('a sort that stops halfway says so, and the next start adds what is missing', async () => {
    const device = await deviceOf('vitocal_222', OLD_ORDER);
    const lost = 'target_temperature.hotWater2';
    device.addCapability.mockImplementation(async (id) => {
      if (id === lost) throw new Error('Homey is busy');
      if (!device.__values.has(id)) device.__values.set(id, null);
    });
    await sort(device);
    expect(device.hasCapability(lost)).toBe(false);
    expect(notifications(device)).toEqual(['Heat pump: sorting the values stopped. A value that is missing comes back when the app restarts.']);
    expect(device.error).toHaveBeenCalledWith('Sort values: missing until the next start:', [lost]);
    // Polling runs again and the listeners of what was moved are back
    expect(device.__listeners.has('target_temperature.hotWater')).toBe(true);

    device.addCapability.mockImplementation(async (id) => {
      if (!device.__values.has(id)) device.__values.set(id, null);
    });
    await device.onOAuth2Init();
    await device.driver._stopPolling(device.getPollingKey());
    expect(device.hasCapability(lost)).toBe(true);
  });
});

test('moving pauses between capabilities on Homey\'s timer', async () => {
  const device = new ViessmannDevice();
  device.__values.set('a', 1);
  device.__values.set('b', 2);
  device.homey = { setTimeout: jest.fn((fn) => fn()) };
  expect(await moveCapabilities(device, ['a', 'b'], { pause: 300 })).toEqual(['a', 'b']);
  expect(device.homey.setTimeout).toHaveBeenCalledTimes(1);
  expect(device.homey.setTimeout).toHaveBeenCalledWith(expect.any(Function), 300);
  expect([device.getCapabilityValue('a'), device.getCapabilityValue('b')]).toEqual([1, 2]);
});
