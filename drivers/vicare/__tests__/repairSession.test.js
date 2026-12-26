/* eslint-env jest */

'use strict';

// Repair (repairSession.js) on the real drivers and devices, with homey-oauth2app's own onRepair:
// what the user is told when the browser logs in again with an account that does not own the
// Client ID, that the right account repairs the device at once, and that nothing else changed.

jest.mock('homey', () => ({
  env: {}, manifest: { drivers: [] }, SimpleClass: class {}, App: class {}, Driver: class {}, Device: class {},
}));
jest.mock('homey-oauth2app', () => {
  // eslint-disable-next-line global-require
  const fake = require('../../../test/helpers/fakeHomeyOAuth2App');
  fake.OAuth2Driver.prototype.onRepair = jest.requireActual('homey-oauth2app').OAuth2Driver.prototype.onRepair;
  return fake;
});

const ViessmannDevice = require('../device');
const { extraEntries } = require('../extraPairing');
const { FIRST_POLL_WAIT } = require('../repairSession');
const { apiError } = require('../../../lib/apiError');
const { translate } = require('../../../lib/errorMessages');
const { findFixtureDevice } = require('../../../test/helpers/fixtureDevices');
const { clientNotOwnedBody, expectNoAccountIds } = require('../../../test/helpers/clientNotOwned');
const {
  APP_VERSION, clone, fixtureClient, extraHomey, addExtraDevice,
} = require('../../../test/helpers/extraDevices');

const FIXTURE = 'pyvicare/Vitocal250A_TwoCircuits';
const IDS = { installationId: 1234567, gatewaySerial: '7637415022052208', deviceId: '0' };
const SOURCE = {
  gateway: { installationId: IDS.installationId, serial: IDS.gatewaySerial },
  device: { id: IDS.deviceId, deviceType: 'heating', roles: ['type:heatpump'] },
};
const t = (key, tags) => translate(undefined, key, tags);
const CLIENT_NOT_OWNED = t('errors.client_not_owned');
const notOwned = () => apiError({ status: 403, body: clientNotOwnedBody() });

// A Homey whose login's client answers from the fixture, and whose cloud logs in without asking,
// as a browser that is still logged in to Viessmann does
function createHomey() {
  const setup = extraHomey();
  let login = {};
  const client = Object.assign(fixtureClient(findFixtureDevice(FIXTURE).features), {
    getAuthorizationUrl: jest.fn(() => 'https://login.example/authorize'),
    getLogin: () => login,
    // As the real client (ViessmannOAuth2Client.http.test.js): another login from here on
    getTokenByCode: jest.fn(async () => {
      login = {};
    }),
    save: jest.fn(async () => {}),
  });
  setup.homey.app = { getOAuth2Client: () => client };
  let onCode;
  setup.homey.cloud = {
    createOAuth2Callback: jest.fn(async () => {
      const callback = {
        on: (event, handler) => {
          if (event === 'code') onCode = handler;
          return callback;
        },
      };
      return callback;
    }),
  };
  return { ...setup, client, login: () => onCode('code') };
}

async function addMainDevice(setup) {
  const { features } = findFixtureDevice(FIXTURE);
  const device = new ViessmannDevice();
  device.driver = setup.vicare;
  device.homey = setup.homey;
  device.__store = clone({
    ...IDS,
    roles: SOURCE.device.roles,
    ...setup.vicare._readDeviceMetadata(clone(features)),
    version: APP_VERSION,
    OAuth2SessionId: 'session-1',
    OAuth2ConfigId: 'default',
  });
  device.__settings = { heatingCircuit: 'auto' };
  device.setWarning = jest.fn(async () => {});
  device.unsetWarning = jest.fn(async () => {});
  setup.vicare.getDevices = () => [device];
  device.oAuth2Client = setup.client;
  await device.onOAuth2Init();
  await device._firstPoll;
  return device;
}

async function addCircuit(setup) {
  const [entry] = extraEntries('circuit', SOURCE, findFixtureDevice(FIXTURE).features, { t, version: APP_VERSION });
  return addExtraDevice(setup, 'circuit', entry, setup.client, {
    prepare: (device) => {
      device.__store.OAuth2ConfigId = 'default';
    },
  });
}

// Repairs a device as Homey does: opens the login view, then the login comes back with a code.
// Returns what the login view was told
async function repair(setup, device) {
  const handlers = new Map();
  const told = [];
  let answered;
  const answer = new Promise((resolve) => {
    answered = resolve;
  });
  const socket = {
    setHandler: (event, handler) => {
      handlers.set(event, handler);
      return socket;
    },
    emit: jest.fn(async (event, data) => {
      told.push(data === undefined ? [event] : [event, data]);
      answered();
    }),
  };
  await device.driver.onRepair(socket, device);
  await handlers.get('showView')('login_oauth2');
  setup.login();
  await answer;
  return told;
}

// Lets everything that waits for nothing else go on
const immediate = () => new Promise((resolve) => {
  setImmediate(resolve);
});

beforeEach(() => {
  jest.spyOn(Math, 'random').mockReturnValue(0.5); // never the extended poll
});
afterEach(() => {
  jest.restoreAllMocks();
});

describe.each([
  ['the ViCare device', addMainDevice],
  ['an add-on device', addCircuit],
])('Repair of %s', (_, addDevice) => {
  test('the same wrong account again: Repair says so, without any id, and so does the device', async () => {
    const setup = createHomey();
    setup.client.getFeatures.mockRejectedValue(notOwned());
    const device = await addDevice(setup);

    const told = await repair(setup, device);

    expect(told).toEqual([['error', CLIENT_NOT_OWNED]]);
    expectNoAccountIds(told);
    expect(device.setUnavailable).toHaveBeenLastCalledWith(CLIENT_NOT_OWNED);
    // One poll before Repair and one after it: the check makes no call of its own
    expect(setup.client.getFeatures).toHaveBeenCalledTimes(2);
  });

  test('the account that owns the Client ID: polled at once, not after the backoff, and available again', async () => {
    const setup = createHomey();
    const answers = setup.client.getFeatures.getMockImplementation();
    setup.client.getFeatures.mockRejectedValue(notOwned());
    const device = await addDevice(setup);
    expect(device.getAvailable()).toBe(false);
    setup.client.getFeatures.mockImplementation(answers);

    const told = await repair(setup, device);

    expect(told).toEqual([['authorized']]);
    expect(device.getAvailable()).toBe(true);
    expect(setup.client.getFeatures).toHaveBeenCalledTimes(2);
  });

  test('another error of the first poll ends Repair as before: the device says what is wrong', async () => {
    const setup = createHomey();
    const device = await addDevice(setup);
    for (const error of [apiError({ status: 402 }), apiError({ status: 403, body: { message: 'Unknown' } }), new Error('socket hang up')]) {
      await setup.vicare._stopPoller(device.getPollingKey());
      setup.client.getFeatures.mockRejectedValue(error);
      await expect(repair(setup, device)).resolves.toEqual([['authorized']]);
    }
  });
});

test('a login that fails is told as before', async () => {
  const setup = createHomey();
  const device = await addMainDevice(setup);
  setup.client.getTokenByCode.mockRejectedValue(new Error('Viessmann login rejected'));
  await expect(repair(setup, device)).resolves.toEqual([['error', 'Viessmann login rejected']]);
});

// The device that is not repaired keeps the poll the two share going meanwhile, so a poll of the old
// login can run, be paused or wait. Only a poll made with the new login says what Repair says.
// The old login does not own the Client ID; a wait that Repair would sit out never ends here (the
// timers are recorded, not run), except the poll that comes right after a running one
describe.each([
  ['the ViCare device', 'main'],
  ['an add-on device', 'circuit'],
])('Repair of %s while another device keeps the poll', (_, repaired) => {
  let setup;
  let devices;
  let device;
  let poller;
  let rightAnswer;
  const getFeatures = () => setup.client.getFeatures;

  beforeEach(async () => {
    setup = createHomey();
    const { setTimeout: record } = setup.homey;
    setup.homey.setTimeout = jest.fn((callback, ms) => {
      if (ms === 0) setImmediate(callback);
      return record(callback, ms);
    });
    rightAnswer = getFeatures().getMockImplementation();
    devices = { main: await addMainDevice(setup), circuit: await addCircuit(setup) };
    device = devices[repaired];
    poller = setup.vicare._devicePollers.get(device.getPollingKey());
  });

  // A poll with the login the devices have now
  async function poll(error) {
    getFeatures().mockRejectedValueOnce(error);
    await poller.start();
    expect(device.getAvailable()).toBe(false);
    getFeatures().mockClear();
  }

  // Starts a poll, and repairs the device while it runs; or starts it during Repair, when Repair
  // makes the `at` call of the client: just before 'getTokenByCode' puts the new token in place, or
  // in 'save', after that and before the device starts again. Returns how to answer that poll, and
  // what Repair tells in the end
  async function repairDuringPoll({ at } = {}) {
    let answer;
    getFeatures().mockImplementationOnce(() => new Promise((resolve, reject) => {
      answer = { resolve: async () => resolve(await rightAnswer()), reject };
    }));
    const start = () => poller.start().catch(() => {});
    if (at) {
      const call = setup.client[at].getMockImplementation();
      setup.client[at].mockImplementationOnce(async (...args) => {
        start();
        return call(...args);
      });
    } else {
      start();
    }
    let ended = false;
    const told = repair(setup, device).finally(() => {
      ended = true;
    });
    await immediate();
    // Repair waits for the poll after this one, and has asked Viessmann nothing itself
    expect(ended).toBe(false);
    expect(getFeatures()).toHaveBeenCalledTimes(1);
    return { answer, told };
  }

  test('the same wrong account again: Repair and both devices say so', async () => {
    getFeatures().mockRejectedValue(notOwned());
    await poll(notOwned());

    await expect(repair(setup, device)).resolves.toEqual([['error', CLIENT_NOT_OWNED]]);

    expect(devices.main.setUnavailable).toHaveBeenLastCalledWith(CLIENT_NOT_OWNED);
    expect(devices.circuit.setUnavailable).toHaveBeenLastCalledWith(CLIENT_NOT_OWNED);
    expect(getFeatures()).toHaveBeenCalledTimes(1);
  });

  test('the account that owns the Client ID: both devices are available again', async () => {
    await poll(notOwned());

    await expect(repair(setup, device)).resolves.toEqual([['authorized']]);

    expect(devices.main.getAvailable()).toBe(true);
    expect(devices.circuit.getAvailable()).toBe(true);
    expect(getFeatures()).toHaveBeenCalledTimes(1);
  });

  test('a poll of the old login that works does not hide that the new login is wrong', async () => {
    await poll(notOwned());
    const { answer, told } = await repairDuringPoll();
    getFeatures().mockRejectedValue(notOwned());
    await answer.resolve();

    await expect(told).resolves.toEqual([['error', CLIENT_NOT_OWNED]]);
    expect(getFeatures()).toHaveBeenCalledTimes(2);
  });

  test('a poll of the old login that works, and then the right new login', async () => {
    await poll(notOwned());
    const { answer, told } = await repairDuringPoll();
    await answer.resolve();

    await expect(told).resolves.toEqual([['authorized']]);
    expect(device.getAvailable()).toBe(true);
    expect(getFeatures()).toHaveBeenCalledTimes(2);
  });

  test('a poll of the old login that fails during Repair is not the new login\'s error', async () => {
    await poll(notOwned());
    const { answer, told } = await repairDuringPoll();
    answer.reject(notOwned());

    // The next poll comes after the usual backoff: Repair does not wait for it
    await expect(told).resolves.toEqual([['authorized']]);
    expect(getFeatures()).toHaveBeenCalledTimes(1);
    await poller.start();
    expect(device.getAvailable()).toBe(true);
  });

  test('a poll that starts just before the new token and fails is not the new login\'s error', async () => {
    await poll(notOwned());
    const { answer, told } = await repairDuringPoll({ at: 'getTokenByCode' });
    answer.reject(notOwned());

    await expect(told).resolves.toEqual([['authorized']]);
    expect(getFeatures()).toHaveBeenCalledTimes(1);
  });

  test('a poll that starts between the new token and the device\'s start counts: the wrong account', async () => {
    await poll(notOwned());
    const { answer, told } = await repairDuringPoll({ at: 'save' });
    answer.reject(notOwned());

    await expect(told).resolves.toEqual([['error', CLIENT_NOT_OWNED]]);
    expect(getFeatures()).toHaveBeenCalledTimes(1);
  });

  test('a poll that starts between the new token and the device\'s start counts: the right account', async () => {
    await poll(notOwned());
    const { answer, told } = await repairDuringPoll({ at: 'save' });
    let answerNext;
    getFeatures().mockImplementationOnce(() => new Promise((resolve) => {
      answerNext = resolve;
    }));
    await answer.resolve();

    // Repair is done with this poll. The device was not in it yet: it is in the one right after
    await expect(told).resolves.toEqual([['authorized']]);
    await immediate();
    answerNext(await rightAnswer());
    await immediate();
    expect(device.getAvailable()).toBe(true);
    expect(getFeatures()).toHaveBeenCalledTimes(2);
  });

  test('a poll paused by a maintenance action: not the old login\'s error', async () => {
    await poll(notOwned());
    await setup.vicare._pausePolling(device.getPollingKey(), devices.main);
    expect(poller.paused).toBe(true);

    await expect(repair(setup, device)).resolves.toEqual([['authorized']]);

    // The ViCare device lets go of its pause when it starts again; the add-on device leaves it
    expect(getFeatures()).toHaveBeenCalledTimes(repaired === 'main' ? 1 : 0);
    expect(device.getAvailable()).toBe(repaired === 'main');
  });

  test('a first poll with the new login that a maintenance action drops: Repair ends as before', async () => {
    await poll(notOwned());
    getFeatures().mockImplementationOnce(async () => {
      setup.vicare._pausePolling(device.getPollingKey(), devices.main).catch(() => {});
      throw notOwned();
    });
    await expect(repair(setup, device)).resolves.toEqual([['authorized']]);
  });

  test('a wait that Viessmann asked for still stands: Repair does not sit it out', async () => {
    await poll(Object.assign(notOwned(), { retryAfterMs: 60 * 60 * 1000 }));

    await expect(repair(setup, device)).resolves.toEqual([['authorized']]);

    expect(getFeatures()).not.toHaveBeenCalled();
  });

  test('nothing was wrong: Repair does not wait for the next poll', async () => {
    await expect(repair(setup, device)).resolves.toEqual([['authorized']]);
    expect(device.getAvailable()).toBe(true);
  });
});

test('a slow first poll does not hold Repair', async () => {
  const setup = createHomey();
  const device = await addMainDevice(setup);
  setup.client.getFeatures.mockReturnValue(new Promise(() => {}));
  const { setTimeout: record } = setup.homey;
  setup.homey.setTimeout = jest.fn((callback, ms) => {
    if (ms === FIRST_POLL_WAIT) setImmediate(callback);
    return record(callback, ms);
  });

  await expect(repair(setup, device)).resolves.toEqual([['authorized']]);
});

test('a check that fails is logged, and Repair ends as before', async () => {
  const setup = createHomey();
  const device = await addCircuit(setup);
  jest.spyOn(device.driver, 'pollHost').mockImplementation(() => {
    throw new Error('Driver not found: vicare');
  });
  await expect(repair(setup, device)).resolves.toEqual([['authorized']]);
  expect(device.driver.error).toHaveBeenCalledWith('Could not check the repaired login:', expect.any(Error));
});
