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
  const client = Object.assign(fixtureClient(findFixtureDevice(FIXTURE).features), {
    getAuthorizationUrl: jest.fn(() => 'https://login.example/authorize'),
    getTokenByCode: jest.fn(async () => ({})),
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

test('Repair of the ViCare device while an add-on device keeps the poll says it too, on both', async () => {
  const setup = createHomey();
  const device = await addMainDevice(setup);
  const circuit = await addCircuit(setup);
  setup.client.getFeatures.mockRejectedValue(notOwned());

  await expect(repair(setup, device)).resolves.toEqual([['error', CLIENT_NOT_OWNED]]);

  expect(device.setUnavailable).toHaveBeenLastCalledWith(CLIENT_NOT_OWNED);
  expect(circuit.setUnavailable).toHaveBeenLastCalledWith(CLIENT_NOT_OWNED);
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
