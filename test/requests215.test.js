/* eslint-env jest */

'use strict';

// Accounts without a home battery make exactly the requests of 2.1.5: at the same times, for the
// same Viessmann devices, with a filter or for everything (release-2.1.5/requests.json, generated
// with release-2.1.5/generate.test.js.txt). One request for a whole gateway (gatewayReader.js) is
// only made where a home battery or solar panels have been added. Whoever changes how often the app
// asks changes this file with it, and knows that it concerns every user.

// eslint-disable-next-line global-require
jest.mock('homey-oauth2app', () => require('./helpers/fakeHomeyOAuth2App'));

const crypto = require('crypto');
const recorded = require('./release-2.1.5/requests.json');
const ViessmannDevice = require('../drivers/vicare/device');
const GatewayPart = require('../drivers/vicare/gatewayPart');
const { ACCOUNTS, FIXTURE_ACCOUNTS, recordRequests } = require('./helpers/pollRequests');

// Simulates a day with every device of an account
const LONG = 60 * 1000;
const line = ({
  time, kind, gatewaySerial, deviceId, filter, failed,
}) => [time, kind, gatewaySerial, deviceId, kind === 'device' && filter === undefined ? 'all' : 'filter', failed ? 'failed' : ''].join(' ');
const summary = (requests) => ({ requests: requests.length, sha256: crypto.createHash('sha256').update(requests.map(line).join('\n')).digest('hex').slice(0, 16) });

describe('the requests of accounts without a home battery', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  test('every account and every fixture was recorded', () => {
    expect(Object.keys(recorded.accounts)).toEqual(Object.keys(ACCOUNTS));
    // Fixtures added since have nothing to compare with
    expect(Object.keys(FIXTURE_ACCOUNTS)).toEqual(expect.arrayContaining(Object.keys(recorded.fixtures)));
  });

  test.each(Object.keys(recorded.accounts))('%s: a day', async (name) => {
    const { account, fail } = ACCOUNTS[name];
    const requests = await recordRequests(account, { hours: 24, fail });
    expect(requests.filter(({ kind }) => kind === 'gateway')).toEqual([]);
    expect(summary(requests)).toEqual(recorded.accounts[name]);
  }, LONG);

  test('their polls never look at the devices of the gateway together', async () => {
    const counts = jest.spyOn(GatewayPart.prototype, 'counts');
    const ownRead = jest.spyOn(GatewayPart.prototype, 'ownRead');
    const filter = jest.spyOn(ViessmannDevice.prototype, 'featureFilter');
    const requests = await recordRequests(ACCOUNTS['two ViCare devices on one gateway, with hot water and rooms'].account, { hours: 1 });
    expect([counts.mock.calls.length, ownRead.mock.calls.length]).toEqual([0, 0]);
    // The filter is made for each request, and for nothing else
    expect(filter).toHaveBeenCalledTimes(requests.filter((request) => request.deviceId !== 'RoomControl-1' && request.filter !== undefined).length);
  });

  test('every other fixture with all its extra devices: an hour', async () => {
    const made = {};
    for (const name of Object.keys(recorded.fixtures)) {
      made[name] = summary(await recordRequests(FIXTURE_ACCOUNTS[name].account, { hours: 1 }));
    }
    expect(made).toEqual(recorded.fixtures);
  }, LONG);
});
