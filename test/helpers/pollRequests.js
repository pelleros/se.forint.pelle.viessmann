'use strict';

// Records every request the app makes to Viessmann for the devices of one login, over hours of
// simulated time: when, for which Viessmann device, and with which filter. For the tests that show
// that an account's requests stay as they are, and how many calls a day it makes.
//
// Needs the in-memory Homey fake and Jest's fake timers, which the caller installs:
//   jest.mock('homey-oauth2app', () => require('<path>/test/helpers/fakeHomeyOAuth2App'));

const ViessmannDevice = require('../../drivers/vicare/device');
const { extraEntries } = require('../../drivers/vicare/extraPairing');
const { translate } = require('../../lib/errorMessages');
const { apiError } = require('../../lib/apiError');
const { loadFixtureDevices } = require('./fixtureDevices');
const { dnsFailure } = require('./networkErrors');
const {
  APP_VERSION, clone, respond, extraHomey, addExtraDevice,
} = require('./extraDevices');

const HOUR = 60 * 60 * 1000;
const GATEWAY = { installationId: 900001, gatewaySerial: '9999000000000001' };
const t = (key, tags) => translate(undefined, key, tags);
const fixtures = new Map(loadFixtureDevices().map((fixture) => [fixture.name, fixture]));

/**
 * A Viessmann device of the account and the Homey devices added for it.
 * @typedef {object} AccountDevice
 * @property {string} id
 * @property {string} fixture
 * @property {boolean} [vicare] added as a ViCare device
 * @property {string[]} [kinds] the kinds of extra devices added for it, every one pairing lists
 * @property {Record<string, any>} [settings] the ViCare device's settings
 * @property {string} [gatewaySerial] another gateway than the others'
 * @property {string} [sessionId] another login than the others'
 */

// A sequence of numbers in [0, 1) that is the same every time, for the choice of full reads
function steadyRandom(seed = 1) {
  let state = seed;
  return () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
}

// The features the gateway reports about itself, which belong to none of its devices
const GATEWAY_FEATURES = ['gateway.devices', 'gateway.wifi', 'gateway.firmware'];

// The answer for a whole gateway: every feature of every device with the id of its device, and the
// gateway's own. `lacks(id)`: a device the answer leaves out
function gatewayAnswer(account, dumps, { gatewaySerial, filter }, lacks) {
  const path = (serial) => `https://api.viessmann-climatesolutions.com/iot/v2/features/installations/${GATEWAY.installationId}/gateways/${serial}`;
  const own = GATEWAY_FEATURES.map((feature) => ({
    feature, isEnabled: true, properties: {}, commands: {}, uri: `${path(gatewaySerial)}/features/${feature}`,
  }));
  const ofDevices = account
    .filter((entry) => (entry.gatewaySerial || GATEWAY.gatewaySerial) === gatewaySerial && !lacks(entry.id))
    .flatMap(({ id }) => dumps[id].data.map((feature) => ({
      ...feature, deviceId: id, gatewayId: gatewaySerial, uri: `${path(gatewaySerial)}/devices/${id}/features/${feature.feature}`,
    })));
  return respond({ data: [...own, ...ofDevices] }, filter);
}

/**
 * The login's client. `fail(request, now)` gives the error of a request, or nothing; `change(dumps,
 * now)` changes the values before an answer; `live(id, now)` tells whether a device sends new values
 * (without it the features keep the fixture's timestamps); `lacks(id, now)` whether the answer for
 * the gateway leaves a device out; `duration(request, now)` how long an answer takes in ms.
 * @param {AccountDevice[]} account
 * @param {{ fail?: Function, change?: Function, live?: Function, lacks?: Function, duration?: Function }} [options]
 */
function accountClient(account, {
  fail = () => undefined, change = () => {}, live, lacks = () => false, duration = () => 0,
} = {}) {
  const dumps = Object.fromEntries(account.map(({ id, fixture }) => [id, clone(fixtures.get(fixture).features)]));
  const requests = [];
  // Every feature of a device that sends new values is from now
  const stamp = (now) => {
    if (!live) return;
    for (const { id } of account) {
      if (!live(id, now) && dumps[id].stamped) continue;
      dumps[id].stamped = true;
      for (const feature of dumps[id].data) feature.timestamp = new Date(now).toISOString();
    }
  };
  const answer = (kind, make) => jest.fn(async (request) => {
    const entry = { time: Date.now(), kind, ...request };
    requests.push(entry);
    const time = duration(entry, Date.now());
    if (time > 0) {
      await new Promise((resolve) => {
        // Jest's fake timer, which the test moves
        // eslint-disable-next-line homey-app/global-timers
        setTimeout(resolve, time);
      });
    }
    change(dumps, Date.now());
    stamp(Date.now());
    const error = fail(entry, Date.now());
    if (error) {
      entry.failed = true;
      throw error;
    }
    return make(request);
  });
  return {
    dumps,
    requests,
    getFeatures: answer('device', ({ deviceId, filter }) => respond({ data: dumps[deviceId].data }, filter)),
    getGatewayFeatures: answer('gateway', (request) => gatewayAnswer(account, dumps, request, (id) => lacks(id, Date.now()))),
    getEventsHistory: answer('events', () => ({ data: [] })),
    executeCommand: jest.fn(async () => ({ data: { success: true } })),
  };
}

/**
 * Adds the account's devices to a Homey with fake timers, as Homey starts them.
 * @param {AccountDevice[]} account
 * @param {any} client
 */
async function startAccount(account, client) {
  const setup = extraHomey();
  Object.assign(setup.homey, { setTimeout, clearTimeout });
  const devices = [];
  setup.vicare.getDevices = () => devices;
  const added = [];
  for (const entry of account) {
    const { id, fixture, settings } = entry;
    const { roles } = fixtures.get(fixture).identity;
    const ids = { installationId: GATEWAY.installationId, gatewaySerial: entry.gatewaySerial || GATEWAY.gatewaySerial };
    const sessionId = entry.sessionId || 'session-1';
    const dump = clone(client.dumps[id]);
    if (entry.vicare) {
      const device = new ViessmannDevice();
      Object.assign(device, {
        driver: setup.vicare,
        homey: setup.homey,
        oAuth2Client: client,
        __store: clone({
          ...ids, deviceId: id, roles, ...setup.vicare._readDeviceMetadata(dump), version: APP_VERSION, OAuth2SessionId: sessionId,
        }),
        __data: { id: `${ids.installationId}-${ids.gatewaySerial}-${id}` },
        __settings: { heatingCircuit: 'auto', ...settings },
        setWarning: jest.fn(async () => {}),
        unsetWarning: jest.fn(async () => {}),
        getName: () => `ViCare ${id}`,
      });
      devices.push(device);
      await device.onOAuth2Init();
      await device._firstPoll;
      added.push(device);
    }
    for (const kind of entry.kinds || []) {
      const source = {
        gateway: { installationId: ids.installationId, serial: ids.gatewaySerial }, device: { id, modelId: 'E3_Test', roles },
      };
      for (const listed of extraEntries(kind, source, dump, { t, version: APP_VERSION })) {
        added.push(await addExtraDevice(setup, kind, listed, client, { sessionId }));
      }
    }
  }
  return { ...setup, devices: added };
}

/**
 * The requests of an account over `hours` from its start, with full reads chosen the same way
 * every time.
 * @param {AccountDevice[]} account
 * @param {{ hours: number, fail?: Function }} options
 */
async function recordRequests(account, { hours, fail }) {
  jest.setSystemTime(Date.parse('2026-12-27T00:00:00Z'));
  const start = Date.now();
  const random = jest.spyOn(Math, 'random').mockImplementation(steadyRandom());
  const client = accountClient(account, { fail: fail && ((request, now) => fail(request, now - start)) });
  await startAccount(account, client);
  await jest.advanceTimersByTimeAsync(hours * HOUR);
  jest.clearAllTimers();
  random.mockRestore();
  return client.requests.map((request) => ({ ...request, time: request.time - start }));
}

const HEAT_PUMP = 'pyvicare/Vitocal250A_TwoCircuits';
const ROOMS = { id: 'RoomControl-1', fixture: 'pyvicare/RoomControlOne', kinds: ['room'] };

// Accounts without a home battery, with what goes wrong in the last one
/** @type {Record<string, { account: AccountDevice[], fail?: Function }>} */
const ACCOUNTS = {
  'a heat pump': { account: [{ id: '0', fixture: HEAT_PUMP, vicare: true }] },
  'a heat pump with its circuits, hot water and rooms': {
    account: [{
      id: '0', fixture: HEAT_PUMP, vicare: true, kinds: ['circuit', 'hotWater'],
    }, ROOMS],
  },
  'two ViCare devices on one gateway, with hot water and rooms': {
    account: [
      {
        id: '0', fixture: 'pyvicare/Vitocal200A_SystemController', vicare: true, kinds: ['hotWater'],
      },
      { id: '1', fixture: 'pyvicare/Vitocal200A_OutdoorUnit', vicare: true },
      ROOMS,
    ],
  },
  'two ViCare devices with settings of their own': {
    account: [
      {
        id: '0', fixture: HEAT_PUMP, vicare: true, settings: { pollInterval: '10', eventLog: '30' },
      },
      {
        id: '1', fixture: 'pyvicare/Vitodens200W_2', vicare: true, settings: { eventLog: '60' },
      },
    ],
  },
  'circuits, hot water and rooms without a ViCare device': {
    account: [{ id: '0', fixture: HEAT_PUMP, kinds: ['circuit', 'hotWater'] }, ROOMS],
  },
  'rooms alone': { account: [ROOMS] },
  'two logins': {
    account: [
      { id: '0', fixture: HEAT_PUMP, vicare: true },
      {
        id: '1', fixture: 'pyvicare/Vitodens200W_2', vicare: true, gatewaySerial: '9999000000000002', sessionId: 'session-2',
      },
      ROOMS,
    ],
  },
  'a day when much goes wrong': {
    account: [{
      id: '0', fixture: HEAT_PUMP, vicare: true, kinds: ['circuit'],
    }, ROOMS],
    fail: (request, time) => {
      const hour = time / HOUR;
      if (hour >= 2 && hour < 3) return dnsFailure();
      if (hour >= 5 && hour < 5.1) return apiError({ status: 429, headers: { get: () => '3600' } });
      if (hour >= 8 && hour < 9 && request.deviceId === '0') {
        return apiError({ status: 400, body: { errorType: 'DEVICE_COMMUNICATION_ERROR', extendedPayload: { reason: 'DEVICE_OFFLINE' } } });
      }
      if (hour >= 12 && hour < 13) return apiError({ status: 400, body: { errorType: 'DEVICE_COMMUNICATION_ERROR', extendedPayload: { reason: 'GATEWAY_OFFLINE' } } });
      if (hour >= 15 && hour < 15.1) return apiError({ status: 503 });
      if (hour >= 18 && hour < 19) return apiError({ status: 401 });
      if (hour >= 21 && hour < 22) return apiError({ status: 402 });
      return undefined;
    },
  },
};

// Every other fixture as a ViCare device, with every extra device pairing lists for it
const FIXTURE_ACCOUNTS = Object.fromEntries([...fixtures.keys()].filter((name) => !/Vitocharge/.test(name)).map((name) => [name, {
  account: [{
    id: '0', fixture: name, vicare: true, kinds: ['circuit', 'hotWater', 'room'],
  }],
}]));

module.exports = {
  HOUR, GATEWAY, GATEWAY_FEATURES, HEAT_PUMP, ROOMS, ACCOUNTS, FIXTURE_ACCOUNTS, steadyRandom, accountClient, startAccount, recordRequests,
};
