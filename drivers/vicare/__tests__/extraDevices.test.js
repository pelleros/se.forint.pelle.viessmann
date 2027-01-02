/* eslint-env jest */

'use strict';

// The extra devices on Homey (extraDevice.js, extraDriver.js) with the ViCare driver's shared poll
// (driver.js): one request per Viessmann device for every Homey device that shows it, also
// without a ViCare device; writes through the shared write path; hot water heat/off; rooms read
// slowly; poll errors; pairing.

// eslint-disable-next-line global-require
jest.mock('homey-oauth2app', () => require('../../../test/helpers/fakeHomeyOAuth2App'));

const { EventEmitter } = require('events');
const { OAuth2Driver } = require('homey-oauth2app');
const ViessmannDevice = require('../device');
const { extraEntries } = require('../extraPairing');
const { translate } = require('../../../lib/errorMessages');
const { apiError } = require('../../../lib/apiError');
const { pollingKey, ROOM_POLL_INTERVAL } = require('../pollPlan');
const { PLANNED_LIMIT } = require('../../../lib/apiQuota');
const { POLL_TIMEOUT } = require('../../../lib/DevicePoller');
const { findFixtureDevice } = require('../../../test/helpers/fixtureDevices');
const {
  APP_VERSION, clone, extraHomey, addExtraDevice, fixtureClient,
} = require('../../../test/helpers/extraDevices');

const MINUTE = 60 * 1000;
const t = (key, tags) => translate(undefined, key, tags);
const IDS = { installationId: 900001, gatewaySerial: '9999000000000001', deviceId: '0' };
const KEY = pollingKey(IDS);
const ROOM_IDS = { ...IDS, deviceId: 'RoomControl-1' };

const source = (deviceId = '0', modelId = 'E3_Vitocal_250') => ({
  gateway: { installationId: IDS.installationId, serial: IDS.gatewaySerial },
  device: { id: deviceId, modelId, roles: ['type:heatpump', 'type:dhw;integrated', 'type:heating;integrated'] },
});
const entries = (kind, fixture, deviceId) => extraEntries(kind, source(deviceId), findFixtureDevice(fixture).features, { t, version: APP_VERSION });
const filters = (client) => client.getFeatures.mock.calls.map(([request]) => request.filter?.split(','));

// The ViCare device of a fixture, on the same Homey and polled by the ViCare driver. `onInit`:
// started as Homey starts a device, the library's part first (the login's client from
// `setup.homey.app`); otherwise onOAuth2Init with `client`
async function addMainDevice(setup, fixture, client, { onInit = false, waitForPoll = true } = {}) {
  const { features } = findFixtureDevice(fixture);
  const device = new ViessmannDevice();
  device.driver = setup.vicare;
  device.homey = setup.homey;
  device.__store = clone({
    ...IDS,
    roles: source().device.roles,
    ...setup.vicare._readDeviceMetadata(clone(features)),
    version: APP_VERSION,
    OAuth2SessionId: 'session-1',
    ...(onInit ? { OAuth2ConfigId: 'default' } : {}),
  });
  device.__data = { id: KEY };
  device.__settings = { heatingCircuit: 'auto' };
  device.setWarning = jest.fn(async () => {});
  device.unsetWarning = jest.fn(async () => {});
  device.getName = () => 'Viessmann Vitocal 250';
  setup.vicare.getDevices = () => [device];
  if (onInit) {
    await device.onInit();
  } else {
    device.oAuth2Client = client;
    await device.onOAuth2Init();
  }
  // Init does not wait for the first poll
  if (waitForPoll) await device._firstPoll;
  return device;
}

const poller = (setup, key = KEY) => setup.vicare._devicePollers.get(key);
const values = (device) => Object.fromEntries(device.getCapabilities().map((name) => [name, device.getCapabilityValue(name)]));

let random;
beforeEach(() => {
  random = jest.spyOn(Math, 'random').mockReturnValue(0.5); // never the extended poll
});
afterEach(() => {
  random.mockRestore();
  jest.restoreAllMocks();
});

describe('devices added and deleted on a login that other devices share', () => {
  const FIXTURE = 'pyvicare/Vitocal250A_TwoCircuits';
  const EVENTS = ['save', 'destroy', 'expired'];
  const counts = (client) => Object.fromEntries(EVENTS.map((event) => [event, client.listenerCount(event)]));
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  // The app's OAuth2 clients, as homey-oauth2app 3.7's OAuth2App: one per login, made on first
  // use, with the app's own 'destroy' listener
  function oAuth2App(makeClient) {
    const clients = new Map();
    const key = ({ sessionId, configId }) => `${configId}/${sessionId}`;
    return {
      hasOAuth2Client: (ids) => clients.has(key(ids)),
      getOAuth2Client(ids) {
        if (!clients.has(key(ids))) {
          const client = makeClient();
          client.on('destroy', () => clients.delete(key(ids)));
          clients.set(key(ids), client);
        }
        return clients.get(key(ids));
      },
    };
  }

  // The ViCare device and the hot water device of one Viessmann device, on one login, started as
  // Homey starts a device that was just paired (onInit)
  async function oneLogin() {
    const setup = extraHomey();
    const client = Object.assign(new EventEmitter(), fixtureClient(findFixtureDevice(FIXTURE).features));
    setup.homey.app = oAuth2App(() => client);
    const main = await addMainDevice(setup, FIXTURE, undefined, { onInit: true });
    const hotWater = await addExtraDevice(setup, 'hotWater', entries('hotWater', FIXTURE)[0], undefined, { onInit: true });
    return {
      setup, client, main, hotWater,
    };
  }

  test('a new ViCare device and a new extra device start polling by themselves and share one poll', async () => {
    const {
      setup, client, main, hotWater,
    } = await oneLogin();
    expect(main.oAuth2Client).toBe(client);
    expect(hotWater.oAuth2Client).toBe(client);
    expect(poller(setup)).toBeDefined();
    expect(setup.vicare.devicesSharingPoll(KEY)).toEqual([main, hotWater]);
    // The ViCare device's first poll, and the hot water device takes its values from it
    expect(client.getFeatures).toHaveBeenCalledTimes(1);
    expect(main.getCapabilityValue('target_temperature')).toEqual(expect.any(Number));
    expect(hotWater.getCapabilityValue('target_temperature')).toEqual(expect.any(Number));
  });

  test('a deleted device removes only its own listeners from the login; the other keeps them and its poll', async () => {
    const {
      setup, client, main, hotWater,
    } = await oneLogin();
    // Each device's three, and the app's own 'destroy' listener
    expect(counts(client)).toEqual({ save: 2, destroy: 3, expired: 2 });

    await hotWater.onDeleted();
    expect(counts(client)).toEqual({ save: 1, destroy: 2, expired: 1 });
    client.emit('expired');
    await settle();
    expect(main.setUnavailable).toHaveBeenCalledWith('The session has expired. Please re-authorize.');
    expect(hotWater.setUnavailable).not.toHaveBeenCalled();

    expect(setup.vicare.devicesSharingPoll(KEY)).toEqual([main]);
    client.getFeatures.mockClear();
    await poller(setup).start();
    expect(client.getFeatures).toHaveBeenCalledTimes(1);

    await main.onDeleted();
    expect(counts(client)).toEqual({ save: 0, destroy: 1, expired: 0 });
    expect(poller(setup)).toBeUndefined();
    // What stays is the app's own: a login removed later reaches no deleted device
    main.setUnavailable.mockClear();
    client.emit('destroy');
    await settle();
    expect(main.setUnavailable).not.toHaveBeenCalled();
    expect(setup.homey.app.hasOAuth2Client({ sessionId: 'session-1', configId: 'default' })).toBe(false);
    expect(main.error).not.toHaveBeenCalled();
    expect(hotWater.error).not.toHaveBeenCalled();
  });

  test('a poll answered after the devices were deleted leaves them alone', async () => {
    const {
      setup, client, main, hotWater,
    } = await oneLogin();
    let answer;
    client.getFeatures.mockImplementationOnce(() => new Promise((resolve) => {
      answer = resolve;
    }));
    const onFeaturesUpdated = jest.spyOn(main, 'onFeaturesUpdated');
    const onSharedFeatures = jest.spyOn(hotWater, 'onSharedFeatures');
    const poll = poller(setup).start();

    await hotWater.onDeleted();
    const mainDeleted = main.onDeleted();
    answer(clone(findFixtureDevice(FIXTURE).features));
    await Promise.all([poll, mainDeleted]);
    await settle();

    expect(onFeaturesUpdated).not.toHaveBeenCalled();
    expect(onSharedFeatures).not.toHaveBeenCalled();
    expect(setup.vicare.error).not.toHaveBeenCalled();
    expect(main.error).not.toHaveBeenCalled();
    expect(hotWater.error).not.toHaveBeenCalled();
    expect(counts(client)).toEqual({ save: 0, destroy: 1, expired: 0 });
  });

  test('a repaired device, deleted, removes the listeners it had on its first login', async () => {
    const { client, main } = await oneLogin();
    // The library's repair gives the device a new client and runs onOAuth2Init again
    const repaired = Object.assign(new EventEmitter(), fixtureClient(findFixtureDevice(FIXTURE).features));
    main.oAuth2Client = repaired;
    await main.onOAuth2Init();
    await main.onDeleted();
    expect(counts(client)).toEqual({ save: 1, destroy: 2, expired: 1 });
    expect(main.error).not.toHaveBeenCalled();
  });

  test('where its own listeners cannot be told apart, a deleted device removes none and is deleted anyway', async () => {
    const setup = extraHomey();
    const client = Object.assign(new EventEmitter(), fixtureClient(findFixtureDevice(FIXTURE).features));
    // Another version of the library, whose app cannot say whether a login has a client yet
    setup.homey.app = { getOAuth2Client: () => client };
    const main = await addMainDevice(setup, FIXTURE, undefined, { onInit: true });
    expect(counts(client)).toEqual({ save: 1, destroy: 1, expired: 1 });
    await main.onDeleted();
    expect(counts(client)).toEqual({ save: 1, destroy: 1, expired: 1 });
    expect(main.error).not.toHaveBeenCalled();
    expect(poller(setup)).toBeUndefined();
  });
});

describe('a device starts without waiting for Viessmann', () => {
  const FIXTURE = 'pyvicare/Vitocal250A_TwoCircuits';
  const { features } = findFixtureDevice(FIXTURE);
  // A client whose next request is answered only when the test says so
  const slowClient = () => {
    const client = fixtureClient(features);
    let answer;
    client.getFeatures.mockImplementationOnce(() => new Promise((resolve) => {
      answer = resolve;
    }));
    return { client, answer: () => answer(clone(features)) };
  };

  test('the ViCare device is started before its first poll is answered, and gets its values from it', async () => {
    const setup = extraHomey();
    const { client, answer } = slowClient();
    const main = await addMainDevice(setup, FIXTURE, client, { waitForPoll: false });
    // Started, in the poll, and the request is out: the values come with the answer
    expect(poller(setup)).toBeDefined();
    expect(setup.vicare.devicesSharingPoll(KEY)).toEqual([main]);
    expect(client.getFeatures).toHaveBeenCalledTimes(1);
    expect(main.getCapabilityValue('target_temperature')).toBeNull();

    answer();
    await main._firstPoll;
    expect(main.getCapabilityValue('target_temperature')).toEqual(expect.any(Number));
    expect(main.getAvailable()).toBe(true);
    expect(main.error).not.toHaveBeenCalled();
  });

  test('deleted during its first poll, the ViCare device stops polling and the late answer is dropped', async () => {
    const setup = extraHomey();
    const { client, answer } = slowClient();
    const main = await addMainDevice(setup, FIXTURE, client, { waitForPoll: false });
    const onFeaturesUpdated = jest.spyOn(main, 'onFeaturesUpdated');

    const deleted = main.onOAuth2Deleted();
    expect(poller(setup)).toBeUndefined();
    answer();
    await Promise.all([deleted, main._firstPoll]);
    expect(onFeaturesUpdated).not.toHaveBeenCalled();
    expect(main.getCapabilityValue('target_temperature')).toBeNull();
    expect(setup.vicare.devicesSharingPoll(KEY)).toEqual([]);
    expect(main.error).not.toHaveBeenCalled();
  });

  test('a first poll that cannot start is logged, and the device is started anyway', async () => {
    const setup = extraHomey();
    const failure = new Error('cannot start');
    setup.vicare._startPolling = jest.fn(async () => {
      throw failure;
    });
    const main = await addMainDevice(setup, FIXTURE, fixtureClient(features), { waitForPoll: false });
    await expect(main._firstPoll).resolves.toBeUndefined();
    expect(main.error).toHaveBeenCalledWith('Could not start polling:', failure);
  });

  test('an extra device that starts the poll is started before the poll is answered; deleted meanwhile, it leaves it', async () => {
    const setup = extraHomey();
    const { client, answer } = slowClient();
    const entry = entries('circuit', FIXTURE)[1];
    const circuit = await addExtraDevice(setup, 'circuit', entry, client, { waitForPoll: false });
    expect(poller(setup)).toBeDefined();
    expect(setup.vicare.devicesSharingPoll(KEY)).toEqual([circuit]);
    expect(circuit.getCapabilityValue('target_temperature')).toBeNull();
    answer();
    await circuit._firstPoll;
    expect(circuit.getCapabilityValue('target_temperature')).toEqual(expect.any(Number));

    const second = slowClient();
    const late = await addExtraDevice(extraHomey(), 'circuit', entry, second.client, { waitForPoll: false });
    const onSharedFeatures = jest.spyOn(late, 'onSharedFeatures');
    const deleted = late.onOAuth2Deleted();
    second.answer();
    await Promise.all([deleted, late._firstPoll]);
    expect(late.pollHost()._devicePollers.get(KEY)).toBeUndefined();
    expect(onSharedFeatures).not.toHaveBeenCalled();
    expect(late.getCapabilityValue('target_temperature')).toBeNull();
  });
});

describe('the shared poll', () => {
  test('without a ViCare device, a heating circuit polls for itself: its own paths, at the automatic interval', async () => {
    const setup = extraHomey();
    const client = fixtureClient(findFixtureDevice('pyvicare/Vitocal250A_TwoCircuits').features);
    const [, circuitOne] = entries('circuit', 'pyvicare/Vitocal250A_TwoCircuits');
    const device = await addExtraDevice(setup, 'circuit', circuitOne, client);
    expect(filters(client)).toEqual([[
      'heating.circuits.1.operating.programs.normal',
      'heating.circuits.1.operating.programs.normalHeating',
      'heating.circuits.1.sensors.temperature.room',
      'heating.circuits.1.operating.modes.active',
      'heating.circuits.1.operating.programs.active',
      'heating.circuits.1.operating.programs.reduced',
      'heating.circuits.1.operating.programs.reducedHeating',
      'heating.circuits.1.operating.programs.comfort',
      'heating.circuits.1.operating.programs.comfortHeating',
      'heating.circuits.1.operating.programs.eco',
    ]]);
    expect(client.getFeatures.mock.calls[0][0]).toMatchObject(IDS);
    expect(values(device)).toEqual({
      target_temperature: expect.any(Number), thermostat_mode: 'heat', 'thermostat_mode.heating': 'heating', 'thermostat_mode.heatingProgram': 'normal',
    });
    expect(setup.vicare._groupInterval(KEY)).toBe(2 * MINUTE);
    expect(setup.vicare.plannedCallsPerDay('session-1')).toBe(720);
    expect(setup.extra.circuit.plannedCallsPerDay('session-1')).toBe(720);
    expect(device.setLastSeenAt).toHaveBeenCalled();
  });

  test('with the ViCare device, one request per poll serves every device of the Viessmann device', async () => {
    const setup = extraHomey();
    const client = fixtureClient(findFixtureDevice('pyvicare/Vitocal250A_TwoCircuits').features);
    const main = await addMainDevice(setup, 'pyvicare/Vitocal250A_TwoCircuits', client);
    expect(client.getFeatures).toHaveBeenCalledTimes(1);
    const mainTarget = main.getCapabilityValue('target_temperature');

    // Hot water is in the ViCare device's last response: values at once, no request
    const hotWater = await addExtraDevice(setup, 'hotWater', entries('hotWater', 'pyvicare/Vitocal250A_TwoCircuits')[0], client);
    expect(hotWater.getCapabilityValue('target_temperature')).toEqual(expect.any(Number));
    expect(client.getFeatures).toHaveBeenCalledTimes(1);
    // Circuit 1 is not: the next poll comes in 10 seconds instead of an interval later
    const circuit = await addExtraDevice(setup, 'circuit', entries('circuit', 'pyvicare/Vitocal250A_TwoCircuits')[1], client);
    expect(circuit.getCapabilityValue('target_temperature')).toBeNull();
    expect(setup.homey.setTimeout).toHaveBeenLastCalledWith(expect.any(Function), 10 * 1000);

    await poller(setup).start();
    expect(client.getFeatures).toHaveBeenCalledTimes(2);
    const [request] = client.getFeatures.mock.calls[1];
    expect(request.filter.split(',')).toEqual(expect.arrayContaining(['heating.circuits.0.operating.modes.active', 'heating.circuits.1.operating.modes.active']));
    expect(circuit.getCapabilityValue('target_temperature')).toEqual(expect.any(Number));
    expect(main.getCapabilityValue('target_temperature')).toBe(mainTarget);
    // One Viessmann device: the interval and the planned calls stay those of one device
    expect(setup.vicare._calculatePollInterval(main)).toBe(2 * MINUTE);
    expect(setup.vicare.plannedCallsPerDay('session-1')).toBe(720);
  });

  test('the ViCare device deleted, the extra devices keep polling; added again, it takes over at once', async () => {
    const setup = extraHomey();
    const client = fixtureClient(findFixtureDevice('pyvicare/Vitocal250A_TwoCircuits').features);
    const main = await addMainDevice(setup, 'pyvicare/Vitocal250A_TwoCircuits', client);
    const circuit = await addExtraDevice(setup, 'circuit', entries('circuit', 'pyvicare/Vitocal250A_TwoCircuits')[0], client);
    expect(circuit.getCapabilityValue('thermostat_mode')).toBe('heat');

    await main.onOAuth2Deleted();
    setup.vicare.getDevices = () => [];
    expect(poller(setup)).toBeDefined();
    const onFeaturesUpdated = jest.spyOn(main, 'onFeaturesUpdated');
    client.getFeatures.mockClear();
    await poller(setup).start();
    expect(filters(client)).toEqual([circuit.pollPaths()]);
    expect(onFeaturesUpdated).not.toHaveBeenCalled();
    expect(setup.vicare._groupInterval(KEY)).toBe(2 * MINUTE);
    expect(setup.vicare.plannedCallsPerDay('session-1')).toBe(720);

    client.getFeatures.mockClear();
    const again = await addMainDevice(setup, 'pyvicare/Vitocal250A_TwoCircuits', client);
    expect(client.getFeatures).toHaveBeenCalledTimes(1);
    expect(again.getCapabilityValue('thermostat_mode')).toBe('heat');
  });

  test('the last extra device of a Viessmann device without a ViCare device stops its poll', async () => {
    const setup = extraHomey();
    const client = fixtureClient(findFixtureDevice('pyvicare/Vitocal250A_TwoCircuits').features);
    const [zero, one] = entries('circuit', 'pyvicare/Vitocal250A_TwoCircuits');
    const first = await addExtraDevice(setup, 'circuit', zero, client);
    const second = await addExtraDevice(setup, 'circuit', one, client);
    const running = poller(setup);
    const stop = jest.spyOn(running, 'stop');
    await first.onOAuth2Deleted();
    expect(stop).not.toHaveBeenCalled();
    await second.onOAuth2Uninit();
    expect(stop).toHaveBeenCalled();
    expect(poller(setup)).toBeUndefined();
    // Leaving twice changes nothing
    await second.onOAuth2Deleted();
  });

  test('poll errors reach every device of the Viessmann device, and the next poll makes them available', async () => {
    const setup = extraHomey();
    const client = fixtureClient(findFixtureDevice('pyvicare/Vitocal250A_TwoCircuits').features);
    const main = await addMainDevice(setup, 'pyvicare/Vitocal250A_TwoCircuits', client);
    const circuit = await addExtraDevice(setup, 'circuit', entries('circuit', 'pyvicare/Vitocal250A_TwoCircuits')[0], client);
    const getFeatures = client.getFeatures.getMockImplementation();
    client.getFeatures.mockRejectedValueOnce(apiError({ status: 402, body: { errorType: 'PACKAGE_NOT_PAID_FOR' } }));
    await poller(setup).start();
    expect(main.setUnavailable).toHaveBeenCalledWith(expect.stringContaining('Viessmann'));
    expect(circuit.setUnavailable).toHaveBeenCalledWith(expect.stringContaining('Viessmann'));
    expect(circuit.getMonitor().health.lastError.message).toContain('402');
    client.getFeatures.mockImplementation(getFeatures);
    poller(setup).failures = 0;
    poller(setup).retryAt = 0;
    await poller(setup).start();
    expect(circuit.getAvailable()).toBe(true);
    expect(main.getAvailable()).toBe(true);
  });

  test('an extra device that fails does not fail the poll for the others', async () => {
    const setup = extraHomey();
    const client = fixtureClient(findFixtureDevice('pyvicare/Vitocal250A_TwoCircuits').features);
    const main = await addMainDevice(setup, 'pyvicare/Vitocal250A_TwoCircuits', client);
    const circuit = await addExtraDevice(setup, 'circuit', entries('circuit', 'pyvicare/Vitocal250A_TwoCircuits')[0], client);
    jest.spyOn(circuit, 'onSharedFeatures').mockRejectedValue(new Error('boom'));
    main.setUnavailable.mockClear();
    await poller(setup).start();
    expect(setup.vicare.error).toHaveBeenCalledWith('An extra device could not use a poll:', expect.any(Error));
    expect(main.setUnavailable).not.toHaveBeenCalled();
    expect(poller(setup).failures).toBe(0);
  });

  test('a device that cannot apply a poll becomes unavailable with the reason', async () => {
    const setup = extraHomey();
    const client = fixtureClient(findFixtureDevice('pyvicare/Vitocal250A_TwoCircuits').features);
    const circuit = await addExtraDevice(setup, 'circuit', entries('circuit', 'pyvicare/Vitocal250A_TwoCircuits')[0], client);
    circuit.setCapabilityValue.mockRejectedValue(new Error('storage full'));
    jest.spyOn(circuit, 'getMonitor').mockImplementation(() => {
      throw new Error('monitor broken');
    });
    expect(await circuit.onSharedFeatures(clone(findFixtureDevice('pyvicare/Vitocal250A_TwoCircuits').features))).toBe(true);
    expect(circuit.setUnavailable).toHaveBeenCalledWith('monitor broken');
  });

  test('Homey refusing the last seen time or the availability never makes a device unavailable', async () => {
    const setup = extraHomey();
    const dump = findFixtureDevice('pyvicare/Vitocal250A_TwoCircuits').features;
    const client = fixtureClient(dump);
    const circuit = await addExtraDevice(setup, 'circuit', entries('circuit', 'pyvicare/Vitocal250A_TwoCircuits')[0], client);
    circuit.setLastSeenAt.mockRejectedValue(new Error('Not Found: Device'));
    circuit.setUnavailable.mockClear();
    const changed = clone(dump);
    changed.data.find((item) => item.feature === 'heating.circuits.0.operating.modes.active').properties.value.value = 'standby';
    expect(await circuit.onSharedFeatures(changed)).toBe(true);
    expect(circuit.getCapabilityValue('thermostat_mode')).toBe('off');
    expect(circuit.setUnavailable).not.toHaveBeenCalled();
    expect(circuit.getAvailable()).toBe(true);
    expect(circuit.error).toHaveBeenCalledWith('Could not set the last seen time:', expect.any(Error));

    // Unavailable after a failed poll, and Homey refuses making it available again: logged
    circuit.__available = false;
    circuit.setAvailable.mockRejectedValue(new Error('device_not_found'));
    expect(await circuit.onSharedFeatures(clone(dump))).toBe(true);
    expect(circuit.getCapabilityValue('thermostat_mode')).toBe('heat');
    expect(circuit.error).toHaveBeenCalledWith('Could not mark device as available:', expect.any(Error));
  });

  test('data a device cannot use makes it unavailable; Homey refusing that is logged', async () => {
    const setup = extraHomey();
    const client = fixtureClient(findFixtureDevice('pyvicare/Vitocal250A_TwoCircuits').features);
    const circuit = await addExtraDevice(setup, 'circuit', entries('circuit', 'pyvicare/Vitocal250A_TwoCircuits')[0], client);
    jest.spyOn(circuit, 'readCapabilityValues').mockImplementation(() => {
      throw new Error('unusable');
    });
    circuit.setUnavailable.mockRejectedValue(new Error('device_not_found'));
    expect(await circuit.onSharedFeatures(clone(findFixtureDevice('pyvicare/Vitocal250A_TwoCircuits').features))).toBe(true);
    expect(circuit.setUnavailable).toHaveBeenCalledWith('unusable');
    expect(circuit.error).toHaveBeenCalledWith('Could not mark device as unavailable:', expect.any(Error));
    expect(circuit.setLastSeenAt).toHaveBeenCalledTimes(1);
  });

  test('joining waits for the ViCare driver when it is not ready yet', async () => {
    const setup = extraHomey();
    const client = fixtureClient(findFixtureDevice('pyvicare/Vitocal250A_TwoCircuits').features);
    const { getDriver } = setup.homey.drivers;
    setup.homey.drivers.getDriver = jest.fn(() => {
      throw new Error('not ready');
    });
    const circuit = await addExtraDevice(setup, 'circuit', entries('circuit', 'pyvicare/Vitocal250A_TwoCircuits')[0], client);
    expect(client.getFeatures).not.toHaveBeenCalled();
    const lastTimer = () => setup.homey.setTimeout.mock.calls[setup.homey.setTimeout.mock.calls.length - 1];
    const settle = () => new Promise((resolve) => {
      setImmediate(resolve);
    });
    // Soon at first, then less often, at most every 30 s
    const delays = [];
    for (let attempt = 0; attempt < 6; attempt++) {
      const [retry, delay] = lastTimer();
      delays.push(delay);
      retry();
      await settle();
    }
    expect(delays).toEqual([2, 4, 8, 16, 30, 30].map((seconds) => seconds * 1000));
    expect(client.getFeatures).not.toHaveBeenCalled();
    setup.homey.drivers.getDriver = getDriver;
    lastTimer()[0]();
    await settle();
    expect(client.getFeatures).toHaveBeenCalledTimes(1);
    expect(circuit.getCapabilityValue('thermostat_mode')).toBe('heat');
  });

  test('a write while the ViCare driver is not ready reserves the largest plan instead of failing', async () => {
    const setup = extraHomey();
    const driver = setup.extra.circuit;
    expect(driver.plannedCallsPerDay('session-1')).toBe(setup.vicare.plannedCallsPerDay('session-1'));
    setup.homey.drivers.getDriver = jest.fn(() => {
      throw new Error('Driver Not Initialized');
    });
    expect(driver.plannedCallsPerDay('session-1')).toBe(PLANNED_LIMIT);
  });
});

describe('writes', () => {
  async function circuitOne() {
    const setup = extraHomey();
    const client = fixtureClient(findFixtureDevice('pyvicare/Vitocal250A_TwoCircuits').features);
    const device = await addExtraDevice(setup, 'circuit', entries('circuit', 'pyvicare/Vitocal250A_TwoCircuits')[1], client);
    return { setup, client, device };
  }

  test('the set point is written on the circuit\'s own program; a repeated value sends nothing', async () => {
    const { client, device } = await circuitOne();
    const listener = device.__listeners.get('target_temperature');
    await listener(device.getCapabilityValue('target_temperature'));
    expect(client.executeCommand).not.toHaveBeenCalled();
    await listener(23);
    expect(client.executeCommand).toHaveBeenCalledWith(expect.objectContaining({
      ...IDS, feature: 'heating.circuits.1.operating.programs.normalHeating', command: 'setTemperature', body: { targetTemperature: 23 },
    }));
    expect(device.getCapabilityValue('target_temperature')).toBe(23);
  });

  test('a set point outside the circuit\'s limits is refused before anything is sent', async () => {
    const { client, device } = await circuitOne();
    await expect(device.__listeners.get('target_temperature')(80)).rejects.toThrow();
    expect(client.executeCommand).not.toHaveBeenCalled();
  });

  test('off sets the circuit\'s standby; heat when it heats already sends nothing', async () => {
    const { client, device } = await circuitOne();
    const listener = device.__listeners.get('thermostat_mode');
    await listener('heat');
    await device.writeCapability('thermostat_mode', 'heat');
    expect(client.executeCommand).not.toHaveBeenCalled();
    await listener('off');
    expect(client.executeCommand).toHaveBeenCalledWith(expect.objectContaining({
      feature: 'heating.circuits.1.operating.modes.active', command: 'setMode', body: { mode: 'standby' },
    }));
    expect(device.getCapabilityValue('thermostat_mode')).toBe('off');
    await expect(listener('cool')).rejects.toThrow();
    await expect(device.writeCapability('measure_temperature', 20)).rejects.toThrow('cannot be changed');
  });

  test('a write that did not take is reported once, as on the ViCare device', async () => {
    const { setup, device } = await circuitOne();
    let now = Date.parse('2026-11-26T12:00:00Z');
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    await device.__listeners.get('target_temperature')(25);
    now += 2 * MINUTE;
    await poller(setup).start();
    now += 2 * MINUTE;
    await poller(setup).start();
    expect(setup.homey.notifications.createNotification).toHaveBeenCalledTimes(1);
    expect(device.setWarning).toHaveBeenCalledWith(expect.stringContaining('25 °C'));
  });

  test('"heat" while Homey shows heat is sent when the mode shown may be behind the heating system', async () => {
    let now = Date.parse('2026-11-26T12:00:00Z');
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    const { client, device } = await circuitOne();
    const listener = device.__listeners.get('thermostat_mode');
    // Just polled: Google repeating the mode costs nothing
    await listener('heat');
    expect(client.executeCommand).not.toHaveBeenCalled();
    // Five minutes later the heating may have been switched off in the ViCare app
    now += 5 * MINUTE;
    await listener('heat');
    expect(client.executeCommand).toHaveBeenCalledWith(expect.objectContaining({
      feature: 'heating.circuits.1.operating.modes.active', command: 'setMode', body: { mode: 'heating' },
    }));
    // ...and repeated right after that write, nothing is sent again
    await listener('heat');
    expect(client.executeCommand).toHaveBeenCalledTimes(1);
  });

  test('a Flow card on the circuit asking for the program shown follows the same rule', async () => {
    let now = Date.parse('2026-11-26T12:00:00Z');
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    const { client, device } = await circuitOne();
    const shown = device.getCapabilityValue('thermostat_mode.heatingProgram');
    expect(['normal', 'reduced']).toContain(shown);
    // Just polled: nothing to do, no error
    await device.writeCapability('thermostat_mode.heatingProgram', shown);
    // Later the program may have changed in the ViCare app: which one to end cannot be told
    now += 5 * MINUTE;
    await expect(device.writeCapability('thermostat_mode.heatingProgram', shown)).rejects.toThrow();
    expect(client.executeCommand).not.toHaveBeenCalled();
  });

  test('a write is not judged while the values are frozen', async () => {
    let now = Date.parse('2026-11-26T12:00:00Z');
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    const { setup, device } = await circuitOne();
    // The fixture's timestamps never move: after six hours of polls the values count as frozen
    await poller(setup).start();
    now += 6 * 60 * MINUTE;
    await poller(setup).start();
    await device.__listeners.get('target_temperature')(25);
    now += 2 * MINUTE;
    await poller(setup).start();
    now += 2 * MINUTE;
    await poller(setup).start();
    expect(setup.homey.notifications.createNotification).not.toHaveBeenCalled();
    expect(device.setWarning).not.toHaveBeenCalled();
  });

  test('the one-time charge as a toggle and the second set point it heats to', async () => {
    const setup = extraHomey();
    const { features } = findFixtureDevice('vitocal_222');
    const dump = clone(features);
    const client = fixtureClient(dump);
    const device = await addExtraDevice(setup, 'hotWater', entries('hotWater', 'vitocal_222')[0], client);
    await poller(setup).start();
    expect(values(device)).toMatchObject({ 'target_temperature.hotWater2': 55, dhw_one_time_charge: false });
    expect(device.hasCapability('onoff')).toBe(false);

    await device.__listeners.get('dhw_one_time_charge')(true);
    expect(client.executeCommand).toHaveBeenLastCalledWith(expect.objectContaining({
      feature: 'heating.dhw.oneTimeCharge', command: 'activate', body: {},
    }));
    expect(device.getCapabilityValue('dhw_one_time_charge')).toBe(true);
    // The charge has ended by the next poll: the toggle follows
    await poller(setup).start();
    expect(device.getCapabilityValue('dhw_one_time_charge')).toBe(false);

    await device.__listeners.get('target_temperature.hotWater2')(50);
    expect(client.executeCommand).toHaveBeenLastCalledWith(expect.objectContaining({
      feature: 'heating.dhw.temperature.temp2', command: 'setTargetTemperature', body: { temperature: 50 },
    }));
    expect(device.getCapabilityValue('target_temperature.hotWater2')).toBe(50);
    // The main set point stays the one Google Home and the Climate view use
    expect(device.getCapabilityValue('target_temperature')).not.toBe(50);
  });

  // A hot water device added before it had temp 2 and the charge: nothing of them is stored
  const pairedWithout = (paths) => {
    const [entry] = entries('hotWater', 'vitocal_222');
    const earlier = clone(entry);
    earlier.capabilities = earlier.capabilities.filter((name) => !['target_temperature.hotWater2', 'dhw_one_time_charge'].includes(name));
    earlier.store.features = earlier.store.features.filter((path) => !paths.includes(path));
    for (const path of paths) {
      delete earlier.store.constraints[path];
      delete earlier.store.commandMetadata[path];
    }
    return earlier;
  };
  const NEW_PATHS = ['heating.dhw.temperature.temp2', 'heating.dhw.oneTimeCharge'];

  test('a hot water device paired before gets temp 2 and the charge on its next poll, showing their values', async () => {
    const setup = extraHomey();
    const dump = clone(findFixtureDevice('vitocal_222').features);
    dump.data.find((feature) => feature.feature === 'heating.dhw.oneTimeCharge').properties.active.value = true;
    const client = fixtureClient(dump);
    const device = await addExtraDevice(setup, 'hotWater', pairedWithout(NEW_PATHS), client);
    await poller(setup).start();
    expect(device.getCapabilities()).toEqual(['target_temperature', 'measure_temperature', 'target_temperature.hotWater2', 'dhw_one_time_charge']);
    expect(values(device)).toMatchObject({ 'target_temperature.hotWater2': 55, dhw_one_time_charge: true });
    expect(device.getStoreValue('features')).toEqual(expect.arrayContaining(NEW_PATHS));
    // With the limits of its own command, set before Homey creates it, and only the value read
    expect(device.getCapabilityOptions('target_temperature.hotWater2')).toMatchObject({ min: 10, max: 60 });
    const order = (method, name) => device[method].mock.invocationCallOrder[device[method].mock.calls.findIndex(([id]) => id === name)];
    expect(order('setCapabilityOptions', 'target_temperature.hotWater2')).toBeLessThan(order('addCapability', 'target_temperature.hotWater2'));
    expect(device.setCapabilityValue.mock.calls.filter(([name]) => name === 'target_temperature.hotWater2').map(([, value]) => value)).toEqual([55]);
  });

  // Homey as seen on the dev twin: a capability without options gives none (reading them throws),
  // and a set point is held to its limits without a word (Homey's own 4–35 °C without options)
  const likeHomey = (device) => {
    const set = device.setCapabilityValue.getMockImplementation();
    device.getCapabilityOptions = (id) => {
      if (!device.__values.has(id) || !device.__options.has(id)) throw new Error(`No options for ${id}`);
      return device.__options.get(id);
    };
    device.setCapabilityValue.mockImplementation(async (id, value) => {
      const options = device.__options.get(id) || {};
      const [min, max] = id.startsWith('target_temperature') ? [options.min ?? 4, options.max ?? 35] : [-Infinity, Infinity];
      return set(id, typeof value === 'number' ? Math.min(Math.max(value, min), max) : value);
    });
  };

  test('a hot water device whose temp 2 was added without options shows its value after the next start', async () => {
    const setup = extraHomey();
    const client = fixtureClient(findFixtureDevice('vitocal_222').features);
    // As the device on the dev twin: temp 2 stored and added on an update, without options, at 35
    const asOnTheTwin = (created) => {
      likeHomey(created);
      created.__options.delete('target_temperature.hotWater2');
      created.__values.set('target_temperature.hotWater2', 35);
    };
    const device = await addExtraDevice(setup, 'hotWater', entries('hotWater', 'vitocal_222')[0], client, { prepare: asOnTheTwin });
    await poller(setup).start();
    expect(device.getCapabilityOptions('target_temperature.hotWater2')).toMatchObject({
      // No ViCare device shows it, so this device keeps its history
      title: expect.objectContaining({ en: 'Hot water 2', sv: 'Varmvatten 2' }), min: 10, max: 60, preventInsights: false,
    });
    expect(device.getCapabilityValue('target_temperature.hotWater2')).toBe(55);
    expect(device.error).not.toHaveBeenCalledWith(expect.stringContaining('[options]'), expect.anything());
  });

  test('a value Homey shows otherwise than set gets the options set again, and is logged', async () => {
    const setup = extraHomey();
    const client = fixtureClient(findFixtureDevice('vitocal_222').features);
    const device = await addExtraDevice(setup, 'hotWater', entries('hotWater', 'vitocal_222')[0], client, { prepare: likeHomey });
    // Options that limit it to 35 °C, as if Homey had kept its own
    device.__options.set('target_temperature.hotWater2', { ...device.__options.get('target_temperature.hotWater2'), max: 35 });
    device.__values.set('target_temperature.hotWater2', 35);
    await poller(setup).start();
    expect(device.error).toHaveBeenCalledWith('[options] Homey shows 35 instead of 55 for target_temperature.hotWater2, setting its options again:', expect.any(String));
    expect(device.getCapabilityValue('target_temperature.hotWater2')).toBe(55);
    expect(device.log).toHaveBeenCalledWith('[options] target_temperature.hotWater2 shows 55 after its options were set again');

    // Once per run: shown otherwise again, it is only logged
    device.__options.set('target_temperature.hotWater2', { ...device.__options.get('target_temperature.hotWater2'), max: 35 });
    device.__values.set('target_temperature.hotWater2', 30);
    device.setCapabilityOptions.mockClear();
    await poller(setup).start();
    expect(device.setCapabilityOptions).not.toHaveBeenCalledWith('target_temperature.hotWater2', expect.anything());
    expect(device.error).toHaveBeenCalledWith('[options] Homey shows 35 instead of 55 for target_temperature.hotWater2');
  });

  test('options that do not take are logged with what Homey shows', async () => {
    const setup = extraHomey();
    const client = fixtureClient(findFixtureDevice('vitocal_222').features);
    const optionsNotTaken = (created) => {
      likeHomey(created);
      created.setCapabilityOptions.mockImplementation(async (id, options) => {
        if (id !== 'target_temperature.hotWater2') created.__options.set(id, options);
      });
      created.__options.delete('target_temperature.hotWater2');
    };
    const device = await addExtraDevice(setup, 'hotWater', entries('hotWater', 'vitocal_222')[0], client, { prepare: optionsNotTaken });
    expect(device.error).toHaveBeenCalledWith('[options] The options of target_temperature.hotWater2 did not take: Homey shows', 'none');
  });

  test('a set point Viessmann fails to write (HTTP 500) gets the user\'s text, keeps the old value and is not sent again', async () => {
    const setup = extraHomey();
    const client = fixtureClient(findFixtureDevice('pyvicare/Vitocal262A_T2H-R290').features);
    const device = await addExtraDevice(setup, 'hotWater', entries('hotWater', 'pyvicare/Vitocal262A_T2H-R290')[0], client);
    const before = device.getCapabilityValue('target_temperature');
    const failure = apiError({
      status: 500, statusText: 'Internal Server Error', body: { viErrorId: 'abc', errorType: 'INTERNAL_SERVER_ERROR', message: '' },
    });
    client.executeCommand.mockRejectedValueOnce(failure);

    await expect(device.__listeners.get('target_temperature')(before === 45 ? 46 : 45))
      .rejects.toThrow(/^Viessmann could not carry out the change right now\. Try again in a while\.$/);
    expect(client.executeCommand).toHaveBeenCalledTimes(1);
    expect(device.getCapabilityValue('target_temperature')).toBe(before);
    // The log keeps the status and Viessmann's error
    expect(device.error).toHaveBeenCalledWith('Error executing command:', failure);
    expect(failure.message).toBe('Viessmann HTTP 500: Internal Server Error — INTERNAL_SERVER_ERROR');
  });

  test('hot water off and heat again, back to the mode it had', async () => {
    const setup = extraHomey();
    const client = fixtureClient(findFixtureDevice('pyvicare/Vitocal262A_T2H-R290').features);
    const device = await addExtraDevice(setup, 'hotWater', entries('hotWater', 'pyvicare/Vitocal262A_T2H-R290')[0], client);
    expect(device.getStoreValue('lastHotWaterMode')).toBe('efficient');
    const listener = device.__listeners.get('thermostat_mode');
    await listener('off');
    expect(client.executeCommand).toHaveBeenLastCalledWith(expect.objectContaining({
      feature: 'heating.dhw.operating.modes.active', command: 'setMode', body: { mode: 'off' },
    }));
    expect(device.getCapabilityValue('thermostat_mode')).toBe('off');
    await listener('heat');
    expect(client.executeCommand).toHaveBeenLastCalledWith(expect.objectContaining({ body: { mode: 'efficient' } }));
    expect(device.getCapabilityValue('thermostat_mode')).toBe('heat');
    // Heat while it heats: nothing to send
    await device.writeCapability('thermostat_mode', 'heat');
    expect(client.executeCommand).toHaveBeenCalledTimes(2);
    // A mode the hot water does not have: in the user's language
    await expect(device.writeCapability('thermostat_mode', 'auto')).rejects.toThrow(translate(undefined, 'flow.mode_not_available'));

    await device.__listeners.get('target_temperature')(50);
    expect(client.executeCommand).toHaveBeenLastCalledWith(expect.objectContaining({
      feature: 'heating.dhw.temperature.main', command: 'setTargetTemperature', body: { temperature: 50 },
    }));
    expect(device.getCapabilityValue('target_temperature')).toBe(50);
  });

  test('heat brings back the mode chosen since the last poll, not the polled one', async () => {
    const setup = extraHomey();
    const client = fixtureClient(findFixtureDevice('pyvicare/Vitocal151A').features);
    const device = await addExtraDevice(setup, 'hotWater', entries('hotWater', 'pyvicare/Vitocal151A')[0], client);
    expect(device.getStoreValue('lastHotWaterMode')).toBe('eco');
    // Another mode chosen on the ViCare device shows here at once (capabilityWrites.showOnSharingDevices)
    await device.showWrittenValues({ 'thermostat_mode.hotWater': 'comfort' });
    const listener = device.__listeners.get('thermostat_mode');
    await listener('off');
    await listener('heat');
    expect(client.executeCommand).toHaveBeenLastCalledWith(expect.objectContaining({ body: { mode: 'comfort' } }));
  });
});

describe('a write shows at once on every device of the same Viessmann device', () => {
  const TWO_CIRCUITS = 'pyvicare/Vitocal250A_TwoCircuits';

  // The ViCare device (circuit 1), both heating circuits and hot water, after a poll; the
  // listeners record their calls. `change` edits the features the poll answers with
  async function family(fixture = TWO_CIRCUITS, { change } = {}) {
    const setup = extraHomey();
    const dump = clone(findFixtureDevice(fixture).features);
    if (change) change(dump);
    const client = fixtureClient(dump);
    const main = await addMainDevice(setup, fixture, client);
    const circuits = [];
    for (const entry of entries('circuit', fixture)) circuits.push(await addExtraDevice(setup, 'circuit', entry, client));
    const [circuitOne, circuitTwo] = circuits;
    const hotWater = await addExtraDevice(setup, 'hotWater', entries('hotWater', fixture)[0], client);
    await poller(setup).start();
    client.executeCommand.mockClear();
    const listened = [];
    for (const device of [main, circuitOne, circuitTwo, hotWater].filter(Boolean)) {
      for (const [name, listener] of device.__listeners) {
        device.__listeners.set(name, async (value) => {
          listened.push(name);
          return listener(value);
        });
      }
    }
    return {
      setup, client, main, circuitOne, circuitTwo, hotWater, listened,
    };
  }

  test('a heating set point: the ViCare device shows it on both of its set points, the other circuit keeps its own', async () => {
    const {
      client, main, circuitOne, circuitTwo, listened,
    } = await family();
    const otherCircuit = circuitTwo.getCapabilityValue('target_temperature');
    await circuitOne.__listeners.get('target_temperature')(23);
    expect(main.getCapabilityValue('target_temperature')).toBe(23);
    expect(main.getCapabilityValue('target_temperature.heating')).toBe(23);
    expect(circuitTwo.getCapabilityValue('target_temperature')).toBe(otherCircuit);
    // One command, no listener of another device called, nothing sent again
    expect(client.executeCommand).toHaveBeenCalledTimes(1);
    expect(listened).toEqual(['target_temperature']);

    // The other way round, and a bridge that repeats the new value sends nothing
    await main.__listeners.get('target_temperature.heating')(21);
    expect(circuitOne.getCapabilityValue('target_temperature')).toBe(21);
    expect(main.getCapabilityValue('target_temperature')).toBe(21);
    await circuitOne.__listeners.get('target_temperature')(21);
    await main.__listeners.get('target_temperature')(21);
    expect(client.executeCommand).toHaveBeenCalledTimes(2);
  });

  test('the operating mode: off on the circuit is hot water only on the ViCare device, and back', async () => {
    const {
      client, main, circuitOne, listened,
    } = await family('vitocal_222');
    await circuitOne.__listeners.get('thermostat_mode')('off');
    expect(client.executeCommand).toHaveBeenLastCalledWith(expect.objectContaining({ command: 'setMode', body: { mode: 'dhw' } }));
    expect(main.getCapabilityValue('thermostat_mode.heating')).toBe('dhw');
    expect(main.getCapabilityValue('thermostat_mode')).toBe('off');

    await main.__listeners.get('thermostat_mode.heating')('dhwAndHeating');
    expect(circuitOne.getCapabilityValue('thermostat_mode')).toBe('heat');
    expect(main.getCapabilityValue('thermostat_mode')).toBe('heat');
    expect(client.executeCommand).toHaveBeenCalledTimes(2);
    expect(listened).toEqual(['thermostat_mode', 'thermostat_mode.heating']);
  });

  test('a later write through another device does not show the mode before again', async () => {
    const {
      main, circuitOne, hotWater,
    } = await family('vitocal_222');
    await circuitOne.__listeners.get('thermostat_mode')('off');
    main.setCapabilityValue.mockClear();
    circuitOne.setCapabilityValue.mockClear();
    // Before the next poll, the hot water set point is changed through the hot water device
    await hotWater.__listeners.get('target_temperature')(52);
    expect(main.getCapabilityValue('target_temperature.hotWater')).toBe(52);
    expect(main.getCapabilityValue('thermostat_mode')).toBe('off');
    expect(main.getCapabilityValue('thermostat_mode.heating')).toBe('dhw');
    expect(circuitOne.getCapabilityValue('thermostat_mode')).toBe('off');
    // No mode changed back and forth (each change fires the mode triggers)
    const modes = (device) => device.setCapabilityValue.mock.calls.filter(([name]) => name.startsWith('thermostat_mode'));
    expect(modes(main)).toEqual([]);
    expect(modes(circuitOne)).toEqual([]);
  });

  test('the program, hot water set points and the one-time charge', async () => {
    const { main, circuitOne, hotWater } = await family();
    // A heating system that lets the app switch on comfort now
    main._commands['heating.circuits.0.operating.programs.comfortHeating'].activate.isExecutable = true;
    await main.writeCapability('thermostat_mode.heatingProgram', 'comfort');
    expect(main.getCapabilityValue('thermostat_mode.heatingProgram')).toBe('comfort');
    expect(circuitOne.getCapabilityValue('thermostat_mode.heatingProgram')).toBe('comfort');

    await hotWater.__listeners.get('target_temperature')(51);
    expect(main.getCapabilityValue('target_temperature.hotWater')).toBe(51);
    await main.__listeners.get('target_temperature.hotWater')(48);
    expect(hotWater.getCapabilityValue('target_temperature')).toBe(48);

    await hotWater.__listeners.get('dhw_one_time_charge')(true);
    expect(main.getCapabilityValue('thermostat_mode.hotWaterOneTimeCharge')).toBe('activate');
  });

  test('a program switch that stops halfway shows as unknown on the circuit\'s devices, and the device that made it follows it up', async () => {
    const { client, main, circuitOne } = await family('vitocal_222');
    await main.writeCapability('thermostat_mode.heatingProgram', 'comfort');
    expect(circuitOne.getCapabilityValue('thermostat_mode.heatingProgram')).toBe('comfort');
    client.executeCommand
      .mockResolvedValueOnce({ data: { success: true } })
      .mockRejectedValueOnce(apiError({ status: 500, statusText: 'Internal Server Error' }));

    await expect(circuitOne.writeCapability('thermostat_mode.heatingProgram', 'eco')).rejects.toMatchObject({ code: 'command_partly_done' });
    expect(main.getCapabilityValue('thermostat_mode.heatingProgram')).toBeNull();
    expect(circuitOne.getCapabilityValue('thermostat_mode.heatingProgram')).toBeNull();
    expect(circuitOne.getStoreValue('boostRestores')).toEqual({
      programSwitch: expect.objectContaining({ previous: 'comfort', boosted: 'eco', finish: true }),
    });
    expect(main.getStoreValue('boostRestores') ?? {}).toEqual({});
  });

  test('a program switched through one device stays shown on the other when a set point follows before the next poll', async () => {
    const { main, circuitOne } = await family('vitocal_222');
    const program = 'thermostat_mode.heatingProgram';
    await circuitOne.writeCapability(program, 'eco');
    expect(main.getCapabilityValue(program)).toBe('eco');
    main.setCapabilityValue.mockClear();
    circuitOne.setCapabilityValue.mockClear();

    // Written through the ViCare device, which shows it on the circuit device too
    await main.__listeners.get('target_temperature')(22);
    expect(circuitOne.getCapabilityValue('target_temperature')).toBe(22);
    expect(main.getCapabilityValue(program)).toBe('eco');
    expect(circuitOne.getCapabilityValue(program)).toBe('eco');
    // No program changed back and forth (each change fires the program trigger)
    const programs = (device) => device.setCapabilityValue.mock.calls.filter(([name]) => name === program);
    expect(programs(main)).toEqual([]);
    expect(programs(circuitOne)).toEqual([]);
  });

  test('a program switch that stops halfway keeps the step that went through on the circuit\'s devices', async () => {
    // Comfort on while the active program names the time program's level
    const comfortOn = (dump) => {
      const comfort = dump.data.find((feature) => feature.feature === 'heating.circuits.0.operating.programs.comfort');
      comfort.properties.active.value = true;
      comfort.commands.deactivate.isExecutable = true;
    };
    const { client, main, circuitOne } = await family('vitocal_222', { change: comfortOn });
    const program = 'thermostat_mode.heatingProgram';
    expect(main.getCapabilityValue(program)).toBe('comfort');
    client.executeCommand
      .mockResolvedValueOnce({ data: { success: true } })
      .mockRejectedValueOnce(apiError({ status: 500, statusText: 'Internal Server Error' }));
    await expect(circuitOne.writeCapability(program, 'eco')).rejects.toMatchObject({ code: 'command_partly_done' });

    // A set point through the ViCare device before the next poll: comfort was ended on both
    await main.__listeners.get('target_temperature')(22);
    expect(main.getCapabilityValue(program)).toBe('normal');
    expect(circuitOne.getCapabilityValue(program)).toBe('normal');
  });

  test('hot water 2 shows on the hot water device', async () => {
    const { main, hotWater } = await family('vitocal_222');
    await main.__listeners.get('target_temperature.hotWater2')(52);
    expect(hotWater.getCapabilityValue('target_temperature.hotWater2')).toBe(52);
  });

  test('a write that fails or is refused shows nowhere', async () => {
    const {
      client, main, circuitOne,
    } = await family();
    const before = main.getCapabilityValue('target_temperature');
    client.executeCommand.mockRejectedValueOnce(apiError({ status: 500, statusText: 'Internal Server Error' }));
    await expect(circuitOne.__listeners.get('target_temperature')(23)).rejects.toThrow();
    await expect(circuitOne.__listeners.get('target_temperature')(80)).rejects.toThrow();
    expect(main.getCapabilityValue('target_temperature')).toBe(before);
    expect(main.getCapabilityValue('target_temperature.heating')).toBe(before);
  });

  test('only the device written through checks the write; the next poll decides for every device', async () => {
    const {
      setup, main, circuitOne,
    } = await family();
    const before = main.getCapabilityValue('target_temperature');
    await circuitOne.__listeners.get('target_temperature')(23);
    expect(main.getCapabilityValue('target_temperature')).toBe(23);
    expect([...circuitOne.getMonitor().writes.writes.keys()]).toEqual(['target_temperature']);
    expect(main.getMonitor().writes.writes.size).toBe(0);
    // Viessmann still reports the old set point
    await poller(setup).start();
    expect(main.getCapabilityValue('target_temperature')).toBe(before);
  });

  // The device's lines of writes from Homey (writeLog.js)
  const writeLines = (device) => device.log.mock.calls.map(([line]) => line).filter((line) => typeof line === 'string' && line.startsWith('[write]'));

  test('one log line per write from Homey: what was asked and what was sent, or why nothing was', async () => {
    const {
      client, main, circuitOne, hotWater,
    } = await family('vitocal_222');
    for (const device of [main, circuitOne, hotWater]) device.log.mockClear();

    await circuitOne.__listeners.get('thermostat_mode')('off');
    expect(writeLines(circuitOne)).toEqual(['[write] thermostat_mode off → setMode dhw']);
    // The sibling that shows it logs no write of its own
    expect(writeLines(main)).toEqual([]);

    await circuitOne.__listeners.get('thermostat_mode')('off');
    await main.__listeners.get('thermostat_mode.heating')('dhwAndHeating');
    expect(writeLines(circuitOne)).toEqual(['[write] thermostat_mode off → setMode dhw', '[write] thermostat_mode off: unchanged, nothing sent']);
    expect(writeLines(main)).toEqual(['[write] thermostat_mode.heating dhwAndHeating → setMode dhwAndHeating']);

    // A mode the heating system already has, while the device showed none: nothing sent
    circuitOne.__values.set('thermostat_mode', null);
    client.executeCommand.mockClear();
    await circuitOne.__listeners.get('thermostat_mode')('heat');
    expect(client.executeCommand).not.toHaveBeenCalled();
    expect(writeLines(circuitOne).pop()).toBe('[write] thermostat_mode heat: already in effect, nothing sent');

    await hotWater.__listeners.get('target_temperature')(48);
    expect(writeLines(hotWater)).toEqual(['[write] target_temperature 48 → setTargetTemperature 48']);

    // No ids in the lines
    const logged = JSON.stringify([main, circuitOne, hotWater].flatMap(writeLines));
    expect(logged).not.toContain(String(IDS.installationId));
    expect(logged).not.toContain(IDS.gatewaySerial);
  });

  test('a failed or refused write logs what was tried and why; the error reaches the user as before', async () => {
    const { client, circuitOne } = await family('vitocal_222');
    circuitOne.log.mockClear();
    client.executeCommand.mockRejectedValueOnce(apiError({ status: 500, statusText: 'Internal Server Error', body: {} }));
    await expect(circuitOne.__listeners.get('thermostat_mode')('off')).rejects.toThrow(t('flow.command_failed_temporarily'));
    expect(writeLines(circuitOne)).toEqual(['[write] thermostat_mode off → setMode dhw failed (command_failed_temporarily)']);

    // Refused before anything is sent: a value the circuit cannot take
    await expect(circuitOne.__listeners.get('target_temperature')(99)).rejects.toThrow();
    expect(writeLines(circuitOne).pop()).toMatch(/^\[write\] target_temperature 99: nothing sent \(.+\)$/);
    expect(client.executeCommand).toHaveBeenCalledTimes(1);
  });

  test('writes at the same time keep their own commands in their lines', async () => {
    const { main, circuitOne, hotWater } = await family('vitocal_222');
    for (const device of [main, circuitOne, hotWater]) device.log.mockClear();
    await Promise.all([
      circuitOne.__listeners.get('target_temperature')(22),
      hotWater.__listeners.get('target_temperature')(47),
    ]);
    expect(writeLines(circuitOne)).toEqual(['[write] target_temperature 22 → setTemperature 22']);
    expect(writeLines(hotWater)).toEqual(['[write] target_temperature 47 → setTargetTemperature 47']);
  });
});

describe('rooms', () => {
  test('rooms share one slow poll of the Smart Climate device, counted in the account\'s calls', async () => {
    const setup = extraHomey();
    const client = fixtureClient(findFixtureDevice('pyvicare/RoomControlOne').features);
    const [first, second, third] = entries('room', 'pyvicare/RoomControlOne', 'RoomControl-1');
    const rooms = [];
    for (const entry of [first, second, third]) rooms.push(await addExtraDevice(setup, 'room', entry, client));
    const key = pollingKey(ROOM_IDS);
    expect(setup.vicare._groupInterval(key)).toBe(ROOM_POLL_INTERVAL);
    // Rooms do not count as a heating device for the automatic interval
    expect(setup.vicare._calculatePollInterval()).toBe(2 * MINUTE);
    expect(setup.vicare.plannedCallsPerDay('session-1')).toBe(96);
    await poller(setup, key).start();
    expect(client.getFeatures).toHaveBeenCalledTimes(2);
    expect(client.getFeatures.mock.calls[1][0]).toMatchObject(ROOM_IDS);
    expect(rooms.map(values)).toEqual([
      { measure_temperature: 20.4, measure_humidity: 53, 'measure_temperature.setPoint': 20.5 },
      { measure_temperature: 20.5, measure_humidity: 45, 'measure_temperature.setPoint': 18 },
      { measure_temperature: 19.4, 'measure_temperature.setPoint': 19 },
    ]);
    expect(rooms[0].__listeners.size).toBe(0);
  });

  test('a sensor connected later gives the room its value', async () => {
    const setup = extraHomey();
    const dump = findFixtureDevice('pyvicare/RoomControlOne').features;
    const client = fixtureClient(dump);
    const room = await addExtraDevice(setup, 'room', entries('room', 'pyvicare/RoomControlOne', 'RoomControl-1')[2], client);
    expect(room.hasCapability('measure_humidity')).toBe(false);
    const connected = clone(dump);
    connected.data.find((item) => item.feature === 'rooms.2.sensors.humidity').properties = { status: { type: 'string', value: 'connected' }, value: { type: 'number', value: 48, unit: 'percent' } };
    await room.onSharedFeatures(connected);
    expect(room.getCapabilityValue('measure_humidity')).toBe(48);
    expect(room.getStoreValue('features')).toContain('rooms.2.sensors.humidity');
  });
});

describe('pairing', () => {
  const installations = (devices) => ({
    data: [{ id: IDS.installationId, gateways: [{ serial: IDS.gatewaySerial, installationId: IDS.installationId, devices }] }],
  });
  const pairingClient = (devices, dumps) => ({
    getInstallations: jest.fn(async () => installations(devices)),
    getFeatures: jest.fn(async ({ deviceId }) => clone(findFixtureDevice(dumps[deviceId]).features)),
  });
  const heating = {
    id: '0', deviceType: 'heating', modelId: 'E3_Vitocal_250', roles: ['type:heatpump'],
  };
  const roomControl = {
    id: 'RoomControl-1', deviceType: 'roomControl', modelId: 'E3_RoomControl_One_19_03', roles: [],
  };

  test('lists only what the account has, one read per Viessmann device', async () => {
    const setup = extraHomey();
    const client = pairingClient([heating, roomControl], { 0: 'pyvicare/Vitocal250A_TwoCircuits', 'RoomControl-1': 'pyvicare/RoomControlOne' });
    const circuits = await setup.extra.circuit.onPairListDevices({ oAuth2Client: client });
    expect(circuits.map((entry) => entry.name)).toEqual(['Heating circuit 1', 'Heating circuit 2']);
    expect(client.getFeatures).toHaveBeenCalledTimes(1);
    const rooms = await setup.extra.room.onPairListDevices({ oAuth2Client: client });
    expect(rooms.map((entry) => entry.data.id)).toEqual(['0', '1', '2'].map((room) => `${pollingKey(ROOM_IDS)}-room-${room}`));
    const [hotWater] = await setup.extra.hotWater.onPairListDevices({ oAuth2Client: client });
    expect(hotWater.name).toBe('Hot water');
    // The log names models and counts, no ids
    expect(JSON.stringify(setup.extra.circuit.log.mock.calls)).not.toContain(IDS.gatewaySerial);
  });

  test('says why nothing can be added', async () => {
    const setup = extraHomey();
    await expect(setup.extra.room.onPairListDevices({ oAuth2Client: pairingClient([heating], { 0: 'pyvicare/Vitocal250A' }) }))
      .rejects.toThrow('no ViCare Smart Climate room');
    await expect(setup.extra.circuit.onPairListDevices({ oAuth2Client: pairingClient([heating], { 0: 'pyvicare/Vitocal262A_T2H-R290' }) }))
      .rejects.toThrow('no heating circuit the app can add');
    const empty = { getInstallations: jest.fn(async () => ({ data: [] })) };
    await expect(setup.extra.hotWater.onPairListDevices({ oAuth2Client: empty })).rejects.toThrow('No heating system was found');
    await expect(setup.extra.hotWater.onPairListDevices({})).rejects.toThrow('No OAuth2Client');
    const offline = pairingClient([{ ...heating, status: 'Offline' }], {});
    offline.getFeatures.mockRejectedValue(new Error('socket hang up'));
    await expect(setup.extra.circuit.onPairListDevices({ oAuth2Client: offline })).rejects.toThrow(/offline/i);
    offline.getFeatures.mockRejectedValue(apiError({ status: 400, body: { errorType: 'DEVICE_COMMUNICATION_ERROR', extendedPayload: { reason: 'DEVICE_OFFLINE' } } }));
    await expect(setup.extra.circuit.onPairListDevices({ oAuth2Client: offline })).rejects.toThrow('Viessmann reports that this device is offline.');
  });

  test('the first view says who needs the device and that it shares the ViCare device\'s login and data', async () => {
    const setup = extraHomey();
    const handlers = new Map();
    const socket = { setHandler: jest.fn((event, handler) => handlers.set(event, handler)) };
    OAuth2Driver.prototype.onPair = jest.fn();
    try {
      await setup.extra.hotWater.onPair(socket);
    } finally {
      delete OAuth2Driver.prototype.onPair;
    }
    expect([...handlers.keys()]).toEqual(expect.arrayContaining(['extra_intro', 'get_client_id', 'save_client_id']));
    const intro = await handlers.get('extra_intro')();
    expect(intro.title).toBe('Hot water as a thermostat');
    // First that it is an add-on, and that the heat pump or boiler itself is added as ViCare
    expect(intro.paragraphs[0]).toBe('This is an optional add-on to the ViCare device. To add your heat pump or boiler, also a heat pump for hot water only, choose ViCare.');
    expect(intro.paragraphs[1]).toContain('Google Home');
    expect(intro.paragraphs[2]).toContain('no extra API calls');
    expect(setup.extra.room.introTexts().paragraphs[2]).toContain('every 15 minutes');
    expect(setup.extra.circuit.introTexts().paragraphs[1]).toContain('another zone');
  });

  test('a failing pairing is logged and rethrown', async () => {
    const setup = extraHomey();
    const socket = { setHandler: jest.fn() };
    OAuth2Driver.prototype.onPair = jest.fn(() => {
      throw new Error('pairing broke');
    });
    try {
      await expect(setup.extra.room.onPair(socket)).rejects.toThrow('pairing broke');
    } finally {
      delete OAuth2Driver.prototype.onPair;
    }
    expect(setup.extra.room.error).toHaveBeenCalledWith('Error in onPair:', expect.any(Error));
  });
});

test('the extra drivers\' pairing views are byte-identical copies of their canonical source', () => {
  // eslint-disable-next-line global-require
  const fs = require('fs');
  // eslint-disable-next-line global-require
  const path = require('path');
  // eslint-disable-next-line global-require
  const { EXTRA_DRIVERS } = require('../extraPairing');
  const drivers = path.join(__dirname, '../..');
  const read = (driver, view) => fs.readFileSync(path.join(drivers, driver, 'pair', `${view}.html`));
  // The Client ID view is the ViCare driver's; the intro view's source is the heating circuit's
  const CANONICAL = { client_id: 'vicare', intro: 'heating-circuit' };
  const stale = [];
  for (const driver of Object.values(EXTRA_DRIVERS)) {
    for (const [view, source] of Object.entries(CANONICAL)) {
      if (!read(driver, view).equals(read(source, view))) stale.push(`drivers/${driver}/pair/${view}.html (copy drivers/${source}/pair/${view}.html)`);
    }
    // eslint-disable-next-line global-require, import/no-dynamic-require
    const compose = require(path.join(drivers, driver, 'driver.compose.json'));
    expect(compose.pair.map((view) => view.id)).toEqual(['intro', 'client_id', 'login_oauth2', 'list_devices', 'add_devices']);
  }
  if (stale.length > 0) throw new Error(`Pairing views out of date:\n  ${stale.join('\n  ')}`);
});

test('an extra device paired with earlier set point titles gets the current ones on its next start', async () => {
  const setup = extraHomey();
  const client = fixtureClient(findFixtureDevice('pyvicare/Vitocal250A_TwoCircuits').features);
  const [entry] = entries('hotWater', 'pyvicare/Vitocal250A_TwoCircuits');
  const paired = JSON.parse(JSON.stringify(entry));
  paired.capabilitiesOptions.target_temperature.title = { en: 'Hot water set point', sv: 'Börvärde varmvatten' };
  const device = await addExtraDevice(setup, 'hotWater', paired, client);
  expect(device.getCapabilityOptions('target_temperature').title).toMatchObject({ en: 'Hot water', sv: 'Varmvatten' });
  // A heating circuit paired before 2.1.0: the room set point was "Room"
  const [circuit] = entries('circuit', 'pyvicare/Vitocal250A_TwoCircuits');
  expect(circuit.capabilitiesOptions.target_temperature.title).toMatchObject({ en: 'Room – Normal', sv: 'Rum – Normal' });
  const pairedCircuit = JSON.parse(JSON.stringify(circuit));
  pairedCircuit.capabilitiesOptions.target_temperature.title = {
    en: 'Room', de: 'Raum', nl: 'Kamer', fr: 'Ambiance', sv: 'Rum', pl: 'Pomieszczenie',
  };
  const circuitDevice = await addExtraDevice(setup, 'circuit', pairedCircuit, client);
  expect(circuitDevice.getCapabilityOptions('target_temperature').title).toEqual({
    en: 'Room – Normal', de: 'Raum – Normal', nl: 'Kamer – Normaal', fr: 'Ambiance – Normal', sv: 'Rum – Normal', pl: 'Pomieszczenie – Normalna',
  });
});

test('a hot water write that did not take is reported with its unit', async () => {
  const setup = extraHomey();
  const client = fixtureClient(findFixtureDevice('pyvicare/Vitocal262A_T2H-R290').features);
  const device = await addExtraDevice(setup, 'hotWater', entries('hotWater', 'pyvicare/Vitocal262A_T2H-R290')[0], client);
  let now = Date.parse('2026-11-26T12:00:00Z');
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  await device.__listeners.get('target_temperature')(50);
  for (let poll = 0; poll < 2; poll++) {
    now += 2 * MINUTE;
    await poller(setup).start();
  }
  expect(device.setWarning).toHaveBeenCalledWith(expect.stringMatching(/55 °C instead of 50 °C/));
  expect(device.getMonitor().writeProblem('thermostat_mode.unknown', 1, 2).options).toEqual({});
});

describe('history (Insights) kept once', () => {
  const insights = (device) => Object.fromEntries(device.getCapabilities()
    .filter((name) => name.startsWith('target_temperature') || name.startsWith('measure_temperature'))
    .map((name) => [name, device.getCapabilityOptions(name).preventInsights === false]));

  test('two circuits: the one the ViCare device follows logs there, the other one on its own device', async () => {
    const setup = extraHomey();
    const client = fixtureClient(findFixtureDevice('pyvicare/Vitocal250A_TwoCircuits').features);
    const main = await addMainDevice(setup, 'pyvicare/Vitocal250A_TwoCircuits', client);
    expect(main.getStoreValue('heatingCircuitId')).toBe('0');
    const [circuitZero, circuitOne] = entries('circuit', 'pyvicare/Vitocal250A_TwoCircuits');
    const zero = await addExtraDevice(setup, 'circuit', circuitZero, client);
    const one = await addExtraDevice(setup, 'circuit', circuitOne, client);
    expect(insights(zero)).toEqual({ target_temperature: false });
    expect(insights(one)).toEqual({ target_temperature: true });
    expect([zero.getStoreValue('ownHistory'), one.getStoreValue('ownHistory')]).toEqual([undefined, true]);
  });

  test('without a ViCare device the extra devices keep their history; once they do, they keep it', async () => {
    const setup = extraHomey();
    const client = fixtureClient(findFixtureDevice('vitocal_222').features);
    const device = await addExtraDevice(setup, 'hotWater', entries('hotWater', 'vitocal_222')[0], client);
    expect(insights(device)).toEqual({ target_temperature: true, measure_temperature: true, 'target_temperature.hotWater2': true });

    // A ViCare device added later: logged twice rather than a history ended
    await addMainDevice(setup, 'vitocal_222', client);
    await device.onOAuth2Init();
    expect(insights(device)).toEqual({ target_temperature: true, measure_temperature: true, 'target_temperature.hotWater2': true });
  });

  test('hot water with a ViCare device logs there only', async () => {
    const setup = extraHomey();
    const client = fixtureClient(findFixtureDevice('vitocal_222').features);
    await addMainDevice(setup, 'vitocal_222', client);
    const device = await addExtraDevice(setup, 'hotWater', entries('hotWater', 'vitocal_222')[0], client);
    expect(insights(device)).toEqual({ target_temperature: false, measure_temperature: false, 'target_temperature.hotWater2': false });
    expect(device.getStoreValue('ownHistory')).toBeUndefined();
    expect(device.log).toHaveBeenCalledWith(expect.stringMatching(/the ViCare device keeps the history .*ViCare devices: 1 of this Viessmann device, 1 in all/));
  });

  // Homey may start the extra devices before the ViCare driver, or the driver before its devices
  function lateDriver(setup) {
    const { getDriver } = setup.homey.drivers;
    let ready = false;
    let resolveReady;
    const readyOnce = new Promise((resolve) => {
      resolveReady = resolve;
    });
    setup.vicare.ready = jest.fn(() => readyOnce);
    setup.homey.drivers.getDriver = jest.fn((id) => {
      if (id === 'vicare' && !ready) throw new Error('Driver Not Initialized');
      return getDriver(id);
    });
    const settle = () => new Promise((resolve) => {
      setImmediate(resolve);
    });
    return {
      // The driver is there, its devices not yet
      async available() {
        ready = true;
        const [retry] = setup.homey.setTimeout.mock.calls[setup.homey.setTimeout.mock.calls.length - 1];
        retry();
        await settle();
      },
      // Its devices are known
      async initialized() {
        resolveReady();
        await settle();
      },
    };
  }

  test('decided once the device has joined the poll and the ViCare driver is ready, not before', async () => {
    const setup = extraHomey();
    const client = fixtureClient(findFixtureDevice('vitocal_222').features);
    const driver = lateDriver(setup);
    const device = await addExtraDevice(setup, 'hotWater', entries('hotWater', 'vitocal_222')[0], client);
    expect(device.getStoreValue('ownHistory')).toBeUndefined();
    expect(insights(device)).toEqual({ target_temperature: false, measure_temperature: false, 'target_temperature.hotWater2': false });

    await driver.available();
    expect(client.getFeatures).toHaveBeenCalled();
    expect(device.getStoreValue('ownHistory')).toBeUndefined();
    // No ViCare device of it: the history is kept here from now on, its options set again
    await driver.initialized();
    expect(device.getStoreValue('ownHistory')).toBe(true);
    expect(insights(device)).toEqual({ target_temperature: true, measure_temperature: true, 'target_temperature.hotWater2': true });
  });

  test('a ViCare device that starts after the driver but before it is ready still counts', async () => {
    const setup = extraHomey();
    const client = fixtureClient(findFixtureDevice('vitocal_222').features);
    const driver = lateDriver(setup);
    const device = await addExtraDevice(setup, 'hotWater', entries('hotWater', 'vitocal_222')[0], client);
    await driver.available();
    await addMainDevice(setup, 'vitocal_222', client);
    await driver.initialized();
    expect(device.getStoreValue('ownHistory')).toBeUndefined();
    expect(insights(device)).toEqual({ target_temperature: false, measure_temperature: false, 'target_temperature.hotWater2': false });
  });

  test('a decision that fails is logged and left to the next start', async () => {
    const setup = extraHomey();
    const client = fixtureClient(findFixtureDevice('vitocal_222').features);
    setup.vicare.ready = jest.fn(async () => {
      throw new Error('driver failed');
    });
    const device = await addExtraDevice(setup, 'hotWater', entries('hotWater', 'vitocal_222')[0], client);
    expect(device.error).toHaveBeenCalledWith('Insights: could not decide where the history is kept:', expect.any(Error));
    expect(device.getStoreValue('ownHistory')).toBeUndefined();
    expect(device.getCapabilityValue('measure_temperature')).not.toBeNull();
  });
});

describe('health on the settings page', () => {
  // eslint-disable-next-line global-require
  const api = require('../../../api');

  test('lists the extra devices that make calls of their own, not those sharing the ViCare device\'s updates', async () => {
    const setup = extraHomey();
    setup.homey.app = { getSavedOAuth2Sessions: () => ({ 'session-1': {} }) };
    const heatPump = fixtureClient(findFixtureDevice('pyvicare/Vitocal250A_TwoCircuits').features);
    const rooms = fixtureClient(findFixtureDevice('pyvicare/RoomControlOne').features);
    const [circuitZero, circuitOne] = entries('circuit', 'pyvicare/Vitocal250A_TwoCircuits');
    await addExtraDevice(setup, 'circuit', circuitZero, heatPump);
    await addExtraDevice(setup, 'room', entries('room', 'pyvicare/RoomControlOne', 'RoomControl-1')[0], rooms);

    let health = await api.getHealth({ homey: setup.homey });
    expect(health.devices.map(({ name, intervalMinutes }) => [name, intervalMinutes])).toEqual([
      ['Heating circuit 1', 2],
      ['Room 1', 15],
    ]);
    expect(health.devices[0]).toMatchObject({
      account: 1, available: true, eventLogMinutes: 0, lastUpdateAt: expect.any(Number),
    });
    expect(health.accounts).toEqual([expect.objectContaining({ account: 1, plannedPerDay: 720 + 96, devices: 2 })]);

    // With the ViCare device, a heating circuit shares its updates: only the ViCare device is listed
    await addMainDevice(setup, 'pyvicare/Vitocal250A_TwoCircuits', heatPump);
    await addExtraDevice(setup, 'circuit', circuitOne, heatPump);
    health = await api.getHealth({ homey: setup.homey });
    expect(health.devices.map(({ name }) => name)).toEqual(['Viessmann Vitocal 250', 'Room 1']);
    expect(health.accounts[0].plannedPerDay).toBe(720 + 96);
  });
});

describe('the ViCare device deleted during a maintenance action', () => {
  const FIXTURE = 'pyvicare/Vitocal250A_TwoCircuits';

  test('deleted while "Refresh" reads the features: the extra devices keep being polled', async () => {
    const setup = extraHomey();
    const client = fixtureClient(findFixtureDevice(FIXTURE).features);
    const main = await addMainDevice(setup, FIXTURE, client);
    const circuit = await addExtraDevice(setup, 'circuit', entries('circuit', FIXTURE)[0], client);
    const getFeatures = client.getFeatures.getMockImplementation();
    let answer;
    client.getFeatures.mockImplementationOnce((request) => new Promise((resolve) => {
      answer = () => resolve(getFeatures(request));
    }));

    const refresh = main.getMonitor().refreshInBackground();
    await main.onOAuth2Deleted();
    setup.vicare.getDevices = () => [];
    answer();
    await refresh;

    expect(poller(setup).paused).toBe(false);
    client.getFeatures.mockClear();
    await poller(setup).start();
    expect(filters(client)).toEqual([circuit.pollPaths()]);
  });
});

describe('an extra device that joins gets the last response only while it is current', () => {
  const FIXTURE = 'pyvicare/Vitocal250A_TwoCircuits';
  const RETRY_AFTER = apiError({ status: 429, headers: new Map([['retry-after', '3600']]) });

  // The ViCare device polls once, then a poll is refused with a Retry-After of an hour
  async function lockedOut(setup, client) {
    await addMainDevice(setup, FIXTURE, client);
    const getFeatures = client.getFeatures.getMockImplementation();
    client.getFeatures.mockRejectedValueOnce(RETRY_AFTER);
    await poller(setup).start();
    expect(poller(setup).failures).toBe(1);
    client.getFeatures.mockClear();
    return getFeatures;
  }

  test('during a Retry-After it shows nothing and marks itself seen only with the next poll', async () => {
    const setup = extraHomey();
    const client = fixtureClient(findFixtureDevice(FIXTURE).features);
    const getFeatures = await lockedOut(setup, client);

    const hotWater = await addExtraDevice(setup, 'hotWater', entries('hotWater', FIXTURE)[0], client);

    expect(hotWater.getCapabilityValue('target_temperature')).toBeNull();
    expect(hotWater.setLastSeenAt).not.toHaveBeenCalled();
    expect(hotWater.setAvailable).not.toHaveBeenCalled();
    // The Retry-After stands: no request now, the next poll when it ends
    expect(client.getFeatures).not.toHaveBeenCalled();
    expect(setup.homey.setTimeout.mock.calls.at(-1)[1]).toBeGreaterThan(55 * MINUTE);

    client.getFeatures.mockImplementation(getFeatures);
    await poller(setup).start();
    expect(hotWater.getCapabilityValue('target_temperature')).toEqual(expect.any(Number));
    expect(hotWater.setLastSeenAt).toHaveBeenCalledTimes(1);
  });

  test('after Repair forgot the failures during a Retry-After, the response from before is not shown', async () => {
    const setup = extraHomey();
    const client = fixtureClient(findFixtureDevice(FIXTURE).features);
    await lockedOut(setup, client);
    // Repair gives the login a new token and forgets the failures; the Retry-After stands
    await poller(setup).retryNow();
    expect(poller(setup).failures).toBe(0);

    const hotWater = await addExtraDevice(setup, 'hotWater', entries('hotWater', FIXTURE)[0], client);

    expect(hotWater.getCapabilityValue('target_temperature')).toBeNull();
    expect(hotWater.setLastSeenAt).not.toHaveBeenCalled();
    expect(hotWater.setAvailable).not.toHaveBeenCalled();
    expect(client.getFeatures).not.toHaveBeenCalled();
  });

  test('after Repair forgot the failures, a response older than about an interval is not shown either', async () => {
    const setup = extraHomey();
    const client = fixtureClient(findFixtureDevice(FIXTURE).features);
    await lockedOut(setup, client);
    // Repair gives the login a new token and forgets the failures; the Retry-After stands
    await poller(setup).retryNow();
    expect(poller(setup).failures).toBe(0);
    const interval = setup.vicare._groupInterval(KEY);
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + interval + POLL_TIMEOUT + MINUTE);

    const hotWater = await addExtraDevice(setup, 'hotWater', entries('hotWater', FIXTURE)[0], client);

    expect(hotWater.getCapabilityValue('target_temperature')).toBeNull();
    expect(hotWater.setLastSeenAt).not.toHaveBeenCalled();
    expect(client.getFeatures).not.toHaveBeenCalled();
  });

  test('a response from the last interval is shown at once, as before', async () => {
    const setup = extraHomey();
    const client = fixtureClient(findFixtureDevice(FIXTURE).features);
    await addMainDevice(setup, FIXTURE, client);
    const interval = setup.vicare._groupInterval(KEY);
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + interval);
    client.getFeatures.mockClear();

    const hotWater = await addExtraDevice(setup, 'hotWater', entries('hotWater', FIXTURE)[0], client);

    expect(hotWater.getCapabilityValue('target_temperature')).toEqual(expect.any(Number));
    expect(hotWater.setLastSeenAt).toHaveBeenCalledTimes(1);
    expect(client.getFeatures).not.toHaveBeenCalled();
  });
});
