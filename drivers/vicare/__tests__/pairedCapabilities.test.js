/* eslint-env jest */

'use strict';

// A new ViCare device gets its capabilities from its device list entry (capabilitySetup.js →
// pairedCapabilities): Homey creates them with the device in one step, so its first start adds
// and sets nothing, and a start of a device that has not changed sets no options either. Each
// capability or option write is a call to Homey; a device's start with tens of them took long
// enough for Homey to give up on the pairing ("Timeout after 10000ms").

// eslint-disable-next-line global-require
jest.mock('homey-oauth2app', () => require('../../../test/helpers/fakeHomeyOAuth2App'));

const ViessmannDriver = require('../driver');
const ViessmannDevice = require('../device');
const { pairedCapabilities, optionsDiffer } = require('../capabilitySetup');
const { loadFixtureDevices } = require('../../../test/helpers/fixtureDevices');
const { pairFixture } = require('../../../test/helpers/capabilityMatrix');

const clone = (value) => JSON.parse(JSON.stringify(value));
const devices = loadFixtureDevices();

// A device paired from a fixture, started up to (not including) its first poll
async function start(fixture, { fromList }) {
  const { features, identity } = fixture;
  const driver = new ViessmannDriver();
  driver.homey.manifest = { version: '2.0.0' };
  driver._startPolling = jest.fn(async () => {});
  const device = new ViessmannDevice();
  device.driver = driver;
  device.__store = { ...identity, ...driver._readDeviceMetadata(clone(features)), version: '2.0.0' };
  device.__data = { id: `${identity.installationId}-${identity.gatewaySerial}-${identity.deviceId}` };
  device.__settings = { heatingCircuit: 'auto' };
  device.oAuth2Client = { getFeatures: jest.fn(async () => clone(features)), executeCommand: jest.fn() };
  device.homey = { __: (key) => key };
  if (fromList) {
    const { capabilities, capabilitiesOptions } = pairedCapabilities(device.__store);
    for (const capability of capabilities) {
      device.__values.set(capability, null);
      device.__options.set(capability, clone(capabilitiesOptions[capability]));
    }
  }
  await device.onOAuth2Init();
  return device;
}

const calls = (device) => ({
  addCapability: device.addCapability.mock.calls.length,
  removeCapability: device.removeCapability.mock.calls.length,
  setCapabilityOptions: device.setCapabilityOptions.mock.calls.length,
});

test('options differ only in the keys the app sets', () => {
  expect(optionsDiffer({ title: { en: 'A' }, min: 1, homeyOwn: true }, { title: { en: 'A' }, min: 1 })).toBe(false);
  expect(optionsDiffer({ title: { en: 'A' }, min: 1 }, { title: { en: 'A' }, min: 2 })).toBe(true);
  expect(optionsDiffer({ uiComponent: null }, { uiComponent: 'sensor' })).toBe(true);
  expect(optionsDiffer({}, { units: 'W' })).toBe(true);
  expect(optionsDiffer(null, {})).toBe(true);
});

test('a Vitocal 222 starts without a single capability or option write; added empty, it took over eighty', async () => {
  const vitocal = devices.find(({ name }) => name === 'vitocal_222');
  const fresh = await start(vitocal, { fromList: true });
  expect(fresh.getCapabilities()).toHaveLength(42);
  expect(calls(fresh)).toEqual({ addCapability: 0, removeCapability: 0, setCapabilityOptions: 0 });
  // Every capability added with its options, one call each
  const empty = await start(vitocal, { fromList: false });
  expect(calls(empty).addCapability).toBe(42);
  expect(calls(empty).setCapabilityOptions).toBeGreaterThanOrEqual(42);
});

describe.each(devices.map((fixture) => [fixture.name, fixture]))('%s', (name, fixture) => {
  test('the device list gives exactly what the first start would: no capability or option is written', async () => {
    const fromList = await start(fixture, { fromList: true });
    const empty = await start(fixture, { fromList: false });
    expect(calls(fromList)).toEqual({ addCapability: 0, removeCapability: 0, setCapabilityOptions: 0 });
    // The same capabilities, in the same order, with the same options
    expect(fromList.getCapabilities()).toEqual(empty.getCapabilities());
    for (const capability of empty.getCapabilities()) {
      expect([capability, fromList.getCapabilityOptions(capability)]).toEqual([capability, empty.getCapabilityOptions(capability)]);
    }
  });

  test('a restart of an unchanged device, after its first poll, writes no capability or option', async () => {
    const device = await pairFixture(fixture);
    device.addCapability.mockClear();
    device.setCapabilityOptions.mockClear();
    device._listeners = [];
    device.driver._startPolling = jest.fn(async () => {});
    await device.onOAuth2Init();
    expect(calls(device)).toEqual({ addCapability: 0, removeCapability: 0, setCapabilityOptions: 0 });
  });
});
