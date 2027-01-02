/* eslint-env jest */

'use strict';

// What the user sees, and how often the app polls, when Viessmann refuses access to the account
// (HTTP 402), the API quota is used up (HTTP 429), the gateway is offline or the account does not
// own the Client ID (HTTP 403), and when Viessmann cannot be reached; while polling and while
// adding a device.

const fs = require('fs');
const path = require('path');

// eslint-disable-next-line global-require
jest.mock('homey-oauth2app', () => require('../../../test/helpers/fakeHomeyOAuth2App'));

const ViessmannDriver = require('../driver');
const { apiError } = require('../../../lib/apiError');
const { clientNotOwnedBody, expectNoAccountIds } = require('../../../test/helpers/clientNotOwned');
const { NETWORK_ERRORS, dnsFailure, requestTimeout } = require('../../../test/helpers/networkErrors');

const FIXTURES_DIR = path.join(__dirname, '../../../test/fixtures');
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, name), 'utf8'));

const DEVICE_KEY = '900001-9999000000000001-0';
const POLL_INTERVAL = 2 * 60 * 1000;
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const NOW = Date.parse('2026-01-15T12:00:00Z'); // 13:00 in Stockholm

const REPAIR = 'Authentication failed, open the device and choose Repair';
const PACKAGE_NOT_PAID = "Viessmann is refusing access to this account's data. "
  + 'This is often a temporary problem at Viessmann; the app tries again every hour. '
  + "If it lasts, contact Viessmann's developer support.";
const PACKAGE_NOT_PAID_PAIRING = "Viessmann is refusing access to this account's data. "
  + "This is often a temporary problem at Viessmann; try again later. If it lasts, contact Viessmann's developer support.";
const GATEWAY_OFFLINE = 'The Viessmann gateway is offline. Check that it has power and an internet connection.';
const DEVICE_OFFLINE = 'Viessmann reports that this device is offline. Check that it has power and that the ViCare app shows it as connected.';
const CLIENT_NOT_OWNED = 'Viessmann refuses access: you are logged in with an account that does not own the Client ID. '
  + 'First log out of Viessmann in the browser, then choose Repair and log in with the account that owns the Client ID.';
const CLIENT_NOT_OWNED_PAIRING = 'Viessmann refuses access: you are logged in with an account that does not own the Client ID. '
  + 'Close this window, log out of Viessmann in the browser, then add the device again and log in with the account that owns the Client ID.';
const UNREACHABLE = "Homey can't reach Viessmann. Check the internet connection and any DNS filter or ad blocker in your network.";
const POLLS_FAILED = 'Getting data from Viessmann failed several times in a row. The app keeps trying.';
const apiLimit = (time) => `Viessmann API limit reached, updates resume at ${time}.`;

const packageNotPaid = (message = 'User does not have access to the given feature.') => apiError({
  status: 402, body: { errorType: 'PACKAGE_NOT_PAID_FOR', message, extendedPayload: { clientId: 'x' } },
});
const rateLimited = (retryAfter) => apiError({
  status: 429, headers: { get: (name) => (name.toLowerCase() === 'retry-after' ? retryAfter : null) }, body: { errorType: 'RATE_LIMIT_EXCEEDED' },
});
const gatewayOffline = () => apiError({
  status: 400, body: { errorType: 'DEVICE_COMMUNICATION_ERROR', extendedPayload: { reason: 'GATEWAY_OFFLINE' } },
});
const deviceOffline = () => apiError({
  status: 400, body: { errorType: 'DEVICE_COMMUNICATION_ERROR', extendedPayload: { reason: 'DEVICE_OFFLINE' } },
});
const clientNotOwned = () => apiError({ status: 403, body: clientNotOwnedBody() });

function createDriver() {
  const driver = new ViessmannDriver();
  driver.homey.clock = { getTimezone: () => 'Europe/Stockholm' };
  return driver;
}

function createPolledDevice() {
  let available = true;
  return {
    getFeatures: jest.fn(async () => ({ data: [] })),
    onFeaturesUpdated: jest.fn(async () => {}),
    getAvailable: jest.fn(() => available),
    setAvailable: jest.fn(async () => {
      available = true;
    }),
    setUnavailable: jest.fn(async () => {
      available = false;
    }),
  };
}

// An extra device that shares the poll
const createFollower = () => ({
  ...createPolledDevice(),
  pollPaths: jest.fn(() => []),
  onSharedFeatures: jest.fn(async () => true),
  recordPollError: jest.fn(),
});

// The timers that schedule the next poll (the poll deadline is shorter than the interval)
const pollTimers = (driver) => driver.homey.setTimeout.mock.calls
  .map(([callback, ms]) => ({ callback, ms }))
  .filter(({ ms }) => ms >= POLL_INTERVAL);

async function waitForPoll(poller) {
  while (poller.running) await poller.running;
  await new Promise((resolve) => setImmediate(resolve));
}

// Starts polling (one poll right away) and returns a function that runs the next scheduled
// poll the way its timer would, `elapsed` milliseconds later
async function startPolling(driver, device) {
  await driver._startPolling(device, DEVICE_KEY);
  const poller = driver._devicePollers.get(DEVICE_KEY);
  return async () => {
    const timers = pollTimers(driver);
    const { callback, ms } = timers[timers.length - 1];
    Date.now.mockReturnValue(Date.now() + ms);
    callback();
    await waitForPoll(poller);
  };
}

const lastDelay = (driver) => pollTimers(driver).pop().ms;

beforeEach(() => {
  jest.spyOn(Date, 'now').mockReturnValue(NOW);
  jest.spyOn(Math, 'random').mockReturnValue(0.5); // a regular (filtered) poll
});
afterEach(() => {
  jest.restoreAllMocks();
});

describe('polling: Viessmann refuses access to the account (HTTP 402)', () => {
  test('says so right away and polls again after an hour', async () => {
    const driver = createDriver();
    const device = createPolledDevice();
    device.getFeatures.mockRejectedValue(packageNotPaid());

    const nextPoll = await startPolling(driver, device);

    expect(device.setUnavailable).toHaveBeenCalledTimes(1);
    expect(device.setUnavailable).toHaveBeenCalledWith(PACKAGE_NOT_PAID);
    expect(lastDelay(driver)).toBe(HOUR);

    await nextPoll();
    expect(device.setUnavailable).toHaveBeenLastCalledWith(PACKAGE_NOT_PAID);
    expect(lastDelay(driver)).toBe(HOUR);
    expect(device.getFeatures).toHaveBeenCalledTimes(2);
  });

  test('a successful poll makes the device available again at the normal interval', async () => {
    const driver = createDriver();
    const device = createPolledDevice();
    device.getFeatures.mockRejectedValueOnce(packageNotPaid());

    const nextPoll = await startPolling(driver, device);
    await nextPoll();

    expect(device.getAvailable()).toBe(true);
    expect(device.onFeaturesUpdated).toHaveBeenCalled();
    expect(lastDelay(driver)).toBe(POLL_INTERVAL);
  });

  test('is never mistaken for a login problem, whatever its text says', async () => {
    const driver = createDriver();
    const device = createPolledDevice();
    device.getFeatures.mockRejectedValue(packageNotPaid('Unauthorized for this package'));

    await startPolling(driver, device);

    expect(device.setUnavailable).toHaveBeenCalledWith(PACKAGE_NOT_PAID);
    expect(device.setUnavailable).not.toHaveBeenCalledWith(REPAIR);
  });

  test('uses Homey\'s translation', async () => {
    const driver = createDriver();
    driver.homey.__ = jest.fn((key) => `translated ${key}`);
    const device = createPolledDevice();
    device.getFeatures.mockRejectedValue(packageNotPaid());

    await startPolling(driver, device);

    expect(device.setUnavailable).toHaveBeenCalledWith('translated errors.package_not_paid');
  });
});

describe('polling: the API quota is used up (HTTP 429)', () => {
  test('says when updates resume (Homey\'s time) and waits until then', async () => {
    const driver = createDriver();
    const device = createPolledDevice();
    device.getFeatures.mockRejectedValueOnce(rateLimited(String(3 * 60 * 60)));

    const nextPoll = await startPolling(driver, device);

    expect(device.setUnavailable).toHaveBeenCalledWith(apiLimit('16:00'));
    expect(lastDelay(driver)).toBe(3 * HOUR);

    await nextPoll();
    expect(device.getAvailable()).toBe(true);
    expect(lastDelay(driver)).toBe(POLL_INTERVAL);
  });

  test('takes the reset time from the response body', async () => {
    const driver = createDriver();
    const device = createPolledDevice();
    device.getFeatures.mockRejectedValueOnce(apiError({
      status: 429, body: { errorType: 'RATE_LIMIT_EXCEEDED', extendedPayload: { limitReset: NOW + 90 * MINUTE } },
    }));

    await startPolling(driver, device);

    expect(device.setUnavailable).toHaveBeenCalledWith(apiLimit('14:30'));
    expect(lastDelay(driver)).toBe(90 * MINUTE);
  });

  test('a reset sooner than the backoff shows when the next poll really runs', async () => {
    const driver = createDriver();
    const device = createPolledDevice();
    device.getFeatures.mockRejectedValueOnce(rateLimited('1'));

    await startPolling(driver, device);

    // Backoff after one failure: twice the interval
    expect(lastDelay(driver)).toBe(2 * POLL_INTERVAL);
    expect(device.setUnavailable).toHaveBeenCalledWith(apiLimit('13:04'));
  });

  test('without a known reset time it is handled like other errors', async () => {
    const driver = createDriver();
    const device = createPolledDevice();
    device.getFeatures.mockRejectedValue(rateLimited(null));

    const nextPoll = await startPolling(driver, device);
    await nextPoll();
    expect(device.setUnavailable).not.toHaveBeenCalled();

    await nextPoll();
    expect(device.setUnavailable).toHaveBeenCalledWith('Viessmann HTTP 429: API rate limit exceeded — RATE_LIMIT_EXCEEDED');
  });
});

describe('polling: the gateway is offline', () => {
  test('says so right away and probes again after five minutes, then with the usual backoff', async () => {
    const driver = createDriver();
    const device = createPolledDevice();
    device.getFeatures.mockRejectedValue(gatewayOffline());

    const nextPoll = await startPolling(driver, device);
    expect(device.setUnavailable).toHaveBeenCalledWith(GATEWAY_OFFLINE);
    expect(lastDelay(driver)).toBe(5 * MINUTE);

    await nextPoll();
    expect(lastDelay(driver)).toBe(4 * POLL_INTERVAL);
    await nextPoll();
    await nextPoll();
    await nextPoll();
    expect(lastDelay(driver)).toBe(30 * MINUTE);
    expect(device.setUnavailable).toHaveBeenLastCalledWith(GATEWAY_OFFLINE);
  });

  test('a successful poll clears it', async () => {
    const driver = createDriver();
    const device = createPolledDevice();
    device.getFeatures.mockRejectedValueOnce(gatewayOffline());

    const nextPoll = await startPolling(driver, device);
    expect(device.getAvailable()).toBe(false);

    await nextPoll();
    expect(device.getAvailable()).toBe(true);
    expect(device.onFeaturesUpdated).toHaveBeenCalled();
  });
});

describe('polling: one device is offline', () => {
  test('the third failed poll says so on every device of it; the log keeps the technical text', async () => {
    const driver = createDriver();
    const [device, follower] = [createPolledDevice(), createFollower()];
    device.getFeatures.mockRejectedValue(deviceOffline());
    driver._pollTarget(DEVICE_KEY).followers.add(follower);

    const nextPoll = await startPolling(driver, device);
    await nextPoll();
    for (const shown of [device, follower]) expect(shown.setUnavailable).not.toHaveBeenCalled();
    await nextPoll();
    for (const shown of [device, follower]) expect(shown.setUnavailable.mock.calls).toEqual([[DEVICE_OFFLINE]]);
    const logged = driver.error.mock.calls.filter(([text]) => /^Error polling device/.test(text)).map(([, error]) => error.message);
    expect(logged).toHaveLength(3);
    for (const message of logged) expect(message).toContain('DEVICE_COMMUNICATION_ERROR (DEVICE_OFFLINE)');
    expect(follower.recordPollError.mock.calls.at(-1)[0].message).toBe(logged[0]);

    device.getFeatures.mockResolvedValue({ data: [] });
    await nextPoll();
    expect(device.getAvailable()).toBe(true);
  });

  test('it waits between polls as after any other error', async () => {
    const waits = [];
    for (const error of [deviceOffline(), apiError({ status: 400 })]) {
      const driver = createDriver();
      const device = createPolledDevice();
      device.getFeatures.mockRejectedValue(error);
      const nextPoll = await startPolling(driver, device);
      const delays = [lastDelay(driver)];
      for (let poll = 0; poll < 6; poll++) {
        await nextPoll();
        delays.push(lastDelay(driver));
      }
      waits.push(delays);
    }
    expect(waits[0]).toEqual(waits[1]);
    expect(waits[0].at(-1)).toBe(30 * MINUTE);
  });
});

describe('polling: the account does not own the Client ID (HTTP 403)', () => {
  test('says so at the first failed poll, on the ViCare device and the add-on devices, without any id', async () => {
    const driver = createDriver();
    const device = createPolledDevice();
    const nextPoll = await startPolling(driver, device);
    const addOn = createFollower();
    await driver.follow(DEVICE_KEY, addOn);
    device.getFeatures.mockRejectedValue(clientNotOwned());

    await nextPoll();

    for (const shown of [device, addOn]) {
      expect(shown.setUnavailable).toHaveBeenCalledTimes(1);
      expect(shown.setUnavailable).toHaveBeenCalledWith(CLIENT_NOT_OWNED);
    }
    // The log, which a diagnostic report carries, has no ids either
    const [, logged] = driver.error.mock.calls.find(([text]) => text.startsWith('Error polling device'));
    expectNoAccountIds(`${logged.message} ${logged.stack}`);
  });

  test('says so on an add-on device that polls without a ViCare device', async () => {
    const driver = createDriver();
    const addOn = createFollower();
    addOn.getFeatures.mockRejectedValue(clientNotOwned());

    await driver.follow(DEVICE_KEY, addOn);

    expect(addOn.setUnavailable).toHaveBeenCalledWith(CLIENT_NOT_OWNED);
  });

  test('keeps the usual backoff, which is at most about 50 polls a day', async () => {
    const driver = createDriver();
    const device = createPolledDevice();
    device.getFeatures.mockRejectedValue(clientNotOwned());

    const nextPoll = await startPolling(driver, device);
    const delays = [lastDelay(driver)];
    while (Date.now() < NOW + 24 * HOUR) {
      await nextPoll();
      delays.push(lastDelay(driver));
    }

    expect(delays.slice(0, 5).map((delay) => delay / MINUTE)).toEqual([4, 8, 16, 30, 30]);
    expect(device.getFeatures.mock.calls.length).toBeLessThanOrEqual(52);
    expect(device.setUnavailable).toHaveBeenLastCalledWith(CLIENT_NOT_OWNED);
  });

  test('a successful poll makes the device available again, without a restart', async () => {
    const driver = createDriver();
    const device = createPolledDevice();
    const login = {};
    device.oAuth2Client = { getLogin: () => login };
    device.getFeatures.mockRejectedValueOnce(clientNotOwned()).mockRejectedValueOnce(clientNotOwned());

    const nextPoll = await startPolling(driver, device);
    await nextPoll();
    expect(device.getAvailable()).toBe(false);
    await expect(driver.pollWith(DEVICE_KEY, login, 0)).resolves.toMatchObject({ error: { status: 403 } });

    await nextPoll();
    expect(device.getAvailable()).toBe(true);
    expect(device.onFeaturesUpdated).toHaveBeenCalled();
    expect(lastDelay(driver)).toBe(POLL_INTERVAL);
    await expect(driver.pollWith(DEVICE_KEY, login, 0)).resolves.toEqual({ login, error: undefined });
  });

  test('any other 403 is still handled like other errors', async () => {
    const driver = createDriver();
    const device = createPolledDevice();
    device.getFeatures.mockRejectedValue(apiError({ status: 403, body: { errorType: 'UNKNOWN', message: 'Unknown' } }));

    const nextPoll = await startPolling(driver, device);
    await nextPoll();
    expect(device.setUnavailable).not.toHaveBeenCalled();

    await nextPoll();
    expect(device.setUnavailable).toHaveBeenCalledWith('Viessmann HTTP 403: Write access or API permission denied — UNKNOWN: Unknown');
  });
});

describe('polling: Viessmann cannot be reached', () => {
  // Runs `count` polls (the first when polling starts) and returns the wait after each, in minutes
  async function waits(driver, device, count) {
    const nextPoll = await startPolling(driver, device);
    const delays = [lastDelay(driver) / MINUTE];
    while (delays.length < count) {
      await nextPoll();
      delays.push(lastDelay(driver) / MINUTE);
    }
    return { delays, nextPoll };
  }

  test.each(NETWORK_ERRORS)('%s: polls again within 5 minutes and says what to check after exactly three failures', async (_, createError) => {
    const driver = createDriver();
    const device = createPolledDevice();
    device.getFeatures.mockRejectedValue(createError());

    const nextPoll = await startPolling(driver, device);
    expect(lastDelay(driver)).toBe(4 * MINUTE);
    await nextPoll();
    expect(lastDelay(driver)).toBe(5 * MINUTE);
    expect(device.setUnavailable).not.toHaveBeenCalled();

    await nextPoll();
    expect(device.setUnavailable).toHaveBeenCalledTimes(1);
    expect(device.setUnavailable).toHaveBeenCalledWith(UNREACHABLE);
    for (let polls = 0; polls < 10; polls++) {
      await nextPoll();
      expect(lastDelay(driver)).toBe(5 * MINUTE);
    }
    expect(device.setUnavailable).toHaveBeenLastCalledWith(UNREACHABLE);
    expect(device.setUnavailable).not.toHaveBeenCalledWith(REPAIR);
  });

  test('the first poll that works makes the device available, at the normal interval', async () => {
    const driver = createDriver();
    const device = createPolledDevice();
    device.getFeatures.mockRejectedValue(dnsFailure());
    const { nextPoll } = await waits(driver, device, 6);
    expect(device.getAvailable()).toBe(false);

    device.getFeatures.mockResolvedValue({ data: [] });
    await nextPoll();
    expect(device.getAvailable()).toBe(true);
    expect(device.onFeaturesUpdated).toHaveBeenCalledTimes(1);
    expect(lastDelay(driver)).toBe(POLL_INTERVAL);

    // The failures are forgotten: one more is said nothing about
    device.setUnavailable.mockClear();
    device.getFeatures.mockRejectedValueOnce(dnsFailure());
    await nextPoll();
    expect(device.setUnavailable).not.toHaveBeenCalled();
    expect(lastDelay(driver)).toBe(4 * MINUTE);
  });

  test('timeouts keep the usual backoff and say that getting data fails', async () => {
    const driver = createDriver();
    const device = createPolledDevice();
    device.getFeatures.mockRejectedValue(requestTimeout());

    const { delays } = await waits(driver, device, 5);

    expect(delays).toEqual([4, 8, 16, 30, 30]);
    expect(device.setUnavailable).toHaveBeenCalledTimes(3);
    expect(device.setUnavailable).toHaveBeenLastCalledWith(POLLS_FAILED);
  });

  test('mixed errors count together; each poll waits and says what fits its own error', async () => {
    const driver = createDriver();
    const device = createPolledDevice();
    for (const error of [dnsFailure(), apiError({ status: 503, statusText: 'Service Unavailable' }), dnsFailure(), requestTimeout(), dnsFailure()]) {
      device.getFeatures.mockRejectedValueOnce(error);
    }

    const { delays } = await waits(driver, device, 6);

    expect(delays).toEqual([4, 8, 5, 30, 5, 2]);
    expect(device.setUnavailable.mock.calls.map(([message]) => message)).toEqual([UNREACHABLE, POLLS_FAILED, UNREACHABLE]);
  });

  test('the waits Viessmann asked for still stand between network errors', async () => {
    const driver = createDriver();
    const device = createPolledDevice();
    for (const error of [dnsFailure(), rateLimited(String(2 * 60 * 60)), dnsFailure(), packageNotPaid(), dnsFailure()]) {
      device.getFeatures.mockRejectedValueOnce(error);
    }

    const { delays } = await waits(driver, device, 5);

    expect(delays).toEqual([4, 120, 5, 60, 5]);
  });

  test('a poll interval longer than 5 minutes is the wait', async () => {
    const driver = createDriver();
    const device = createPolledDevice();
    device.getPollSetting = (name) => (name === 'pollInterval' ? '15' : undefined);
    device.getFeatures.mockRejectedValue(dnsFailure());

    const { delays } = await waits(driver, device, 4);

    expect(delays).toEqual([15, 15, 15, 15]);
    expect(device.setUnavailable).toHaveBeenLastCalledWith(UNREACHABLE);
  });

  test('extra devices that share the poll say the same and come back with it', async () => {
    const driver = createDriver();
    const device = createPolledDevice();
    const nextPoll = await startPolling(driver, device);
    const addOn = createFollower();
    await driver.follow(DEVICE_KEY, addOn);
    device.getFeatures.mockRejectedValue(dnsFailure());

    await nextPoll();
    await nextPoll();
    for (const shown of [device, addOn]) expect(shown.setUnavailable).not.toHaveBeenCalled();
    await nextPoll();
    for (const shown of [device, addOn]) {
      expect(shown.setUnavailable).toHaveBeenCalledTimes(1);
      expect(shown.setUnavailable).toHaveBeenCalledWith(UNREACHABLE);
    }
    expect(lastDelay(driver)).toBe(5 * MINUTE);

    device.getFeatures.mockResolvedValue({ data: [] });
    addOn.onSharedFeatures.mockClear();
    await nextPoll();
    expect(device.getAvailable()).toBe(true);
    // The extra device makes itself available when it has its values (extraDevice.js)
    expect(addOn.onSharedFeatures).toHaveBeenCalledTimes(1);
    expect(lastDelay(driver)).toBe(POLL_INTERVAL);
  });
});

describe('adding a device', () => {
  const INSTALLATIONS = fixture('vitocal_222_installations.json');
  const FEATURES = fixture('vitocal_222_features.json');
  const clone = (value) => JSON.parse(JSON.stringify(value));

  function client({ installations = clone(INSTALLATIONS), features = async () => clone(FEATURES) } = {}) {
    return {
      getInstallations: jest.fn(async () => (installations instanceof Error ? Promise.reject(installations) : installations)),
      getFeatures: jest.fn(features),
    };
  }

  // The installation list with the heating device's gateway (or the device) reported offline
  function offline(where) {
    const installations = clone(INSTALLATIONS);
    const gateway = installations.data[0].gateways[0];
    if (where === 'gateway') gateway.aggregatedStatus = 'Offline';
    else gateway.devices.find((device) => device.deviceType === 'heating').status = 'Offline';
    return installations;
  }

  test.each([
    ['the features', () => client({ features: () => Promise.reject(packageNotPaid()) })],
    ['the installations', () => client({ installations: packageNotPaid() })],
  ])('access refused for %s is explained', async (_, createClient) => {
    const driver = createDriver();
    const error = await driver.onPairListDevices({ oAuth2Client: createClient() }).catch((caught) => caught);

    expect(error.message).toBe(PACKAGE_NOT_PAID_PAIRING);
    expect(error.cause.status).toBe(402);
  });

  test.each([
    ['the features', () => client({ features: () => Promise.reject(clientNotOwned()) })],
    ['the installations', () => client({ installations: clientNotOwned() })],
    // The account is the cause, not the gateway the installation list reports offline
    ['the features of an offline gateway', () => client({ installations: offline('gateway'), features: () => Promise.reject(clientNotOwned()) })],
  ])('an account that does not own the Client ID is explained for %s, without Repair or ids', async (_, createClient) => {
    const driver = createDriver();
    const error = await driver.onPairListDevices({ oAuth2Client: createClient() }).catch((caught) => caught);

    expect(error.message).toBe(CLIENT_NOT_OWNED_PAIRING);
    expect(error.cause.status).toBe(403);
    expectNoAccountIds(JSON.stringify(driver.error.mock.calls.map((call) => call.map(String))));
  });

  test('with a saved login, which adding a device uses again, it says Repair', async () => {
    const driver = createDriver();
    driver.homey.app = { getSavedOAuth2Sessions: () => ({ 'session-1': {} }) };
    const oAuth2Client = client({ installations: clientNotOwned() });

    await expect(driver.onPairListDevices({ oAuth2Client })).rejects.toThrow(CLIENT_NOT_OWNED);
  });

  test('a used-up quota says when to try again', async () => {
    const driver = createDriver();
    const oAuth2Client = client({ features: () => Promise.reject(rateLimited(String(45 * 60))) });

    await expect(driver.onPairListDevices({ oAuth2Client }))
      .rejects.toThrow('The Viessmann API limit has been reached. Try again after 13:45.');
  });

  test('an offline gateway reported by the API is explained', async () => {
    const driver = createDriver();
    const oAuth2Client = client({ features: () => Promise.reject(gatewayOffline()) });

    await expect(driver.onPairListDevices({ oAuth2Client })).rejects.toThrow(GATEWAY_OFFLINE);
  });

  test.each(['gateway', 'device'])('a failing read is explained when the installation list reports the %s offline', async (where) => {
    const driver = createDriver();
    const oAuth2Client = client({ installations: offline(where), features: () => Promise.reject(apiError({ status: 502 })) });

    const error = await driver.onPairListDevices({ oAuth2Client }).catch((caught) => caught);

    expect(error.message).toBe(GATEWAY_OFFLINE);
  });

  // Viessmann's answer says more than the installation list, which reports the device offline too
  test.each(['nothing', 'the device'])('a device that is offline is explained, with %s offline in the installation list', async (where) => {
    const driver = createDriver();
    const oAuth2Client = client({ ...(where === 'the device' ? { installations: offline('device') } : {}), features: () => Promise.reject(deviceOffline()) });

    const error = await driver.onPairListDevices({ oAuth2Client }).catch((caught) => caught);

    expect(error.message).toBe(DEVICE_OFFLINE);
    expect(error.cause.message).toContain('DEVICE_OFFLINE');
  });

  test('an offline status alone does not stop pairing when the features can be read', async () => {
    const driver = createDriver();

    const devices = await driver.onPairListDevices({ oAuth2Client: client({ installations: offline('gateway') }) });

    expect(devices).toHaveLength(1);
  });

  test('any other error is passed on unchanged', async () => {
    const driver = createDriver();
    const failure = apiError({ status: 502 });
    const oAuth2Client = client({ features: () => Promise.reject(failure) });

    await expect(driver.onPairListDevices({ oAuth2Client })).rejects.toBe(failure);
  });
});
