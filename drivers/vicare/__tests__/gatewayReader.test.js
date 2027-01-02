/* eslint-env jest */

'use strict';

// One read for every device of a gateway with a home battery (gatewayReader.js with driver.js,
// gatewayPoll.js and gatewayPart.js), on accounts of several Viessmann devices over hours of
// simulated time: who gets what of an answer, devices the answers lack or hold old values of, a
// request that is refused, pauses, and how many calls a day it makes.

// eslint-disable-next-line global-require
jest.mock('homey-oauth2app', () => require('../../../test/helpers/fakeHomeyOAuth2App'));

const api = require('../../../api');
const { apiError } = require('../../../lib/apiError');
const { POLL_TIMEOUT } = require('../../../lib/DevicePoller');
const { withinPlan } = require('../pollPlan');
const { MAX_FILTER_LENGTH, OWN_REQUEST_WITHIN } = require('../gatewayPoll');
const { dnsFailure, requestTimeout } = require('../../../test/helpers/networkErrors');
const {
  HOUR, GATEWAY, GATEWAY_FEATURES, HEAT_PUMP, ROOMS, accountClient, startAccount,
} = require('../../../test/helpers/pollRequests');

const MINUTE = 60 * 1000;
const REQUEST_TIMEOUT = 30 * 1000; // as ViessmannOAuth2Client (its test says so)
const DAY = 24 * HOUR;
// Simulates many hours with every device, which takes longer than Jest's usual limit in CI
const LONG = 60 * 1000;
const START = Date.parse('2026-12-27T00:00:00Z');
const SESSION = 'session-1';
const HEAT = {
  id: '0', fixture: HEAT_PUMP, vicare: true, kinds: ['circuit', 'hotWater'],
};
const HEAT_ALONE = { id: '0', fixture: HEAT_PUMP, vicare: true };
const BOILER = { id: '1', fixture: 'pyvicare/Vitodens200W_2', vicare: true };
const BATTERY = { id: 'battery-1', fixture: 'pyvicare/Vitocharge03', kinds: ['battery', 'solarPanels'] };
const HOUSE = [HEAT, BATTERY, ROOMS];

const keyOf = (id) => `${GATEWAY.installationId}-${GATEWAY.gatewaySerial}-${id}`;
const deviceOffline = () => apiError({ status: 400, body: { errorType: 'DEVICE_COMMUNICATION_ERROR', extendedPayload: { reason: 'DEVICE_OFFLINE' } } });
const refused = () => apiError({ status: 404, body: { errorType: 'NOT_FOUND' } });
const nameOf = (device) => `${device.getName()} ${device._deviceId}`;
const valuesOf = (device) => Object.fromEntries(device.getCapabilities().map((name) => [name, device.getCapabilityValue(name)]));

// The account on a Homey, started at START. At first each device is read on its own, and devices
// that join a poll bring it forward; 10 minutes later (`settled`) every one is in step. Every device
// sends new values unless `live` says not. The times the options get count from START
const SETTLED = 10 * MINUTE;
async function start(account, {
  fail, live = () => true, lacks, duration, change, settled = SETTLED,
} = {}) {
  const since = (test) => test && ((subject, now) => test(subject, now - START));
  const client = accountClient(account, {
    fail: since(fail), live: since(live), lacks: since(lacks), duration: since(duration), change: since(change),
  });
  const starting = startAccount(account, client);
  await jest.advanceTimersByTimeAsync(0);
  const { vicare: driver, devices } = await starting;
  const of = (id) => devices.filter((device) => device._deviceId === id);
  await jest.advanceTimersByTimeAsync(settled);
  const requests = (from = settled + 1, to = Infinity) => client.requests.filter(({ time }) => time - START >= from && time - START < to);
  const run = (ms) => jest.advanceTimersByTimeAsync(ms);
  // Until a time after START, or until the gateway is asked the next time
  const until = (time) => run(START + time - Date.now());
  const untilAsked = async () => {
    const before = client.requests.length;
    while (!client.requests.slice(before).some(({ kind }) => kind === 'gateway')) await run(1000);
  };
  return {
    client, driver, devices, of, requests, run, until, untilAsked,
  };
}
const made = (requests) => requests.map(({ kind, deviceId }) => (kind === 'gateway' ? 'gateway' : deviceId));
const count = (requests, which) => made(requests).filter((name) => name === which).length;

let random;
beforeEach(() => {
  jest.useFakeTimers({ now: START });
  random = jest.spyOn(Math, 'random').mockReturnValue(0.5); // never all features
});
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('one request for every device of the gateway', () => {
  test('every 2 minutes, for the battery and the rooms too; each device is read on its own first', async () => {
    const {
      requests, run, driver, devices,
    } = await start(HOUSE);
    // The heat pump once more for the circuits and the hot water that joined, then all together
    expect(made(requests(0, 2 * MINUTE))).toEqual(['0', 'battery-1', 'RoomControl-1', '0', 'gateway']);
    await run(HOUR);
    expect(made(requests())).toEqual(Array(30).fill('gateway'));
    const gaps = requests().slice(1).map(({ time }, index) => time - requests()[index].time);
    expect(new Set(gaps)).toEqual(new Set([2 * MINUTE]));
    for (const device of devices) {
      expect([device.getAvailable(), device.getMonitor().health.lastUpdateAt]).toEqual([true, requests().at(-1).time]);
    }
    expect(driver.plannedCallsPerDay(SESSION)).toBe(720);
    for (const { interval } of driver.sharedPollDevices()) expect(interval).toBe(2 * MINUTE);
  });

  test('it asks for what the devices ask for themselves, each name once', async () => {
    const { requests, run } = await start(HOUSE);
    await run(2 * MINUTE);
    const own = requests(0, 2 * MINUTE).flatMap(({ filter }) => filter.split(','));
    const [{ filter, ...request }] = requests();
    expect(filter.split(',').sort()).toEqual([...new Set(own)].sort());
    expect(filter.length).toBeLessThan(MAX_FILTER_LENGTH);
    expect(request).toMatchObject(GATEWAY);
  });

  test('each device gets its own features only, also where two have features of the same name', async () => {
    const { client, devices, run } = await start([HEAT, { ...BOILER, fixture: HEAT_PUMP }, BATTERY]);
    const handed = [];
    for (const device of devices) {
      for (const method of ['onFeaturesUpdated', 'onSharedFeatures']) {
        const original = device[method]?.bind(device);
        if (original) device[method] = async (features, ...rest) => handed.push([device, features.data]) && original(features, ...rest);
      }
    }
    // The second heat pump shows something else than the first
    const outside = client.dumps['1'].data.find(({ feature }) => feature === 'heating.sensors.temperature.outside');
    outside.properties.value.value = -7.5;
    for (const share of [0.5, 0.01]) { // what the app asks for, then all features
      random.mockReturnValue(share);
      handed.length = 0;
      await run(2 * MINUTE);
      expect(new Set(handed.map(([device]) => nameOf(device)))).toEqual(new Set(devices.map(nameOf)));
      for (const [device, features] of handed) {
        expect(features.length).toBeGreaterThan(0);
        expect(new Set(features.map(({ deviceId }) => deviceId))).toEqual(new Set([device._deviceId]));
        expect(features.some(({ feature }) => GATEWAY_FEATURES.includes(feature))).toBe(false);
      }
    }
    const shown = devices.filter((device) => device.hasCapability('measure_temperature.outside')).map((device) => [device._deviceId, device.getCapabilityValue('measure_temperature.outside')]);
    expect(shown).toContainEqual(['1', -7.5]);
    for (const [id, value] of shown) if (id === '0') expect(value).not.toBe(-7.5);
  });

  test('the devices show the same as when each is read on its own', async () => {
    const shown = [];
    for (const fail of [undefined, ({ kind }) => (kind === 'gateway' ? refused() : undefined)]) {
      jest.setSystemTime(START);
      const { devices, run, requests } = await start([HEAT, BOILER, BATTERY, ROOMS], { fail });
      await run(HOUR);
      shown.push(devices.map((device) => [nameOf(device), valuesOf(device)]));
      expect(count(requests().filter(({ failed }) => !failed), 'gateway') > 0).toBe(!fail);
      jest.clearAllTimers();
    }
    expect(shown[0]).toEqual(shown[1]);
  });

  test('all features now and then: the heat pump and the battery show what is reported later', async () => {
    const pressure = { feature: 'heating.dhw.sensors.temperature.hotWaterStorage.top' };
    const {
      client, run, of, requests,
    } = await start(HOUSE);
    const [heatPump] = of('0');
    const [battery] = of('battery-1');
    const update = jest.spyOn(heatPump, 'onFeaturesUpdated');
    const charged = client.dumps['battery-1'].data.find(({ feature }) => feature === 'ess.transfer.charge.cumulated');
    charged.properties.lifeCycle.value += 5000;
    await run(2 * MINUTE);
    expect([requests()[0].filter === undefined, update.mock.calls[0][1]]).toEqual([false, false]);
    random.mockReturnValue(0.01);
    const added = { ...charged, ...pressure, properties: { value: { type: 'number', value: 51.5, unit: 'celsius' }, status: { type: 'string', value: 'connected' } } };
    client.dumps['0'].data.push(added);
    await run(2 * MINUTE);
    expect(requests().slice(1).map(({ kind, filter }) => [kind, filter])).toEqual([['gateway', undefined]]);
    const [features, extended] = update.mock.calls[1];
    expect([extended, features.data.length]).toEqual([true, client.dumps['0'].data.length]);
    expect(battery.getCapabilityValue('meter_power.charged')).toBe(1884.163);
  });

  test('a battery alone on its gateway, or in another login than the heat pump, makes its own request', async () => {
    for (const battery of [{ gatewaySerial: '9999000000000002' }, { sessionId: 'session-2' }]) {
      jest.setSystemTime(START);
      const { requests, run, driver } = await start([HEAT, { ...BATTERY, ...battery }]);
      await run(HOUR);
      expect([count(requests(), 'gateway'), count(requests(), '0')]).toEqual([0, 30]);
      // Beside a heat pump of the same login every 5 minutes, otherwise as often as a heat pump
      expect(count(requests(), 'battery-1')).toBe(battery.sessionId ? 30 : 12);
      expect(driver.plannedCallsPerDay(SESSION)).toBe(battery.sessionId ? 720 : 720 + 288);
      jest.clearAllTimers();
    }
  });

  test('a battery and rooms without a heating device share a request every 2 minutes', async () => {
    const { requests, run, driver } = await start([BATTERY, ROOMS]);
    await run(HOUR);
    expect(made(requests())).toEqual(Array(30).fill('gateway'));
    expect(driver.plannedCallsPerDay(SESSION)).toBe(720);
  });

  test('more rooms than the address has room for are read on their own, as before', async () => {
    const {
      driver, client, run, requests, of,
    } = await start(HOUSE);
    const [room] = of('RoomControl-1');
    room.pollPaths = () => Array.from({ length: 120 }, (_, index) => `rooms.${index}.sensors.temperature.${'x'.repeat(20)}`);
    client.dumps['RoomControl-1'].data.push(...room.pollPaths().map((feature) => ({ feature, isEnabled: true, properties: {} })));
    await run(HOUR);
    expect([count(requests(), 'gateway'), count(requests(), 'RoomControl-1')]).toEqual([30, 4]);
    for (const { kind, filter } of requests()) if (kind === 'gateway') expect(filter.length).toBeLessThanOrEqual(MAX_FILTER_LENGTH);
    expect(driver.plannedCallsPerDay(SESSION)).toBe(720 + 96);
  });
});

describe('a device the answers lack', () => {
  test('a room: on its own turn it is read on its own, and it is back with the first answer that has it', async () => {
    const lacks = (id, time) => id === 'RoomControl-1' && time >= HOUR && time < 2 * HOUR;
    const { requests, until, of } = await start(HOUSE, { lacks });
    await until(3 * HOUR);
    const own = requests().filter(({ deviceId }) => deviceId === 'RoomControl-1').map(({ time }) => (time - START) / MINUTE);
    expect(own.length).toBe(4);
    // 15 minutes after the last answer with the room
    expect(own[0]).toBeGreaterThanOrEqual(73);
    expect(own[0]).toBeLessThan(75);
    expect(count(requests(HOUR), 'gateway')).toBe(60);
    for (const room of of('RoomControl-1')) expect(room.setUnavailable).not.toHaveBeenCalled();
  });

  test('two ViCare devices it never has are read on their own within the calls of the day', async () => {
    const { requests, until, driver } = await start([HEAT_ALONE, BOILER, BATTERY], { lacks: (id) => id !== 'battery-1' });
    await until(DAY);
    expect(driver.plannedCallsPerDay(SESSION)).toBe(2 * 360 + 288);
    expect(requests(0).length).toBeLessThanOrEqual(2 * 360 + 288 + 10);
  }, LONG);
});

describe('a heat pump that is offline', () => {
  const offline = (time) => time >= HOUR && time < 6 * HOUR;
  const fail = ({ deviceId }, time) => (deviceId === '0' && offline(time) ? deviceOffline() : undefined);

  // From its own request on, it says what it says without a battery, and stays as long as nothing new comes
  test.each([
    ['the answers lack it', { lacks: (id, time) => id === '0' && offline(time) }, 0],
    ['the answers still hold its old values', { live: (id, time) => id !== '0' || !offline(time) }, 30 * MINUTE],
  ])('%s: it says the same as without a battery, and stays so until it reports something new', async (_, answers, noticedAfter) => {
    const messages = [];
    for (const account of [[HEAT], HOUSE]) {
      jest.setSystemTime(START);
      const { until, of, requests } = await start(account, { fail, ...answers });
      const devices = of('0');
      if (account === HOUSE && noticedAfter > 0) {
        await until(HOUR + noticedAfter - 2 * MINUTE);
        for (const device of devices) expect(device.getAvailable()).toBe(true);
      }
      await until(HOUR + noticedAfter + 15 * MINUTE);
      messages.push(devices.map((device) => device.setUnavailable.mock.calls[0]));
      for (const device of devices) {
        expect(device.getAvailable()).toBe(false);
        device.setAvailable.mockClear();
      }
      await until(6 * HOUR - 1);
      for (const device of devices) {
        expect(device.setAvailable).not.toHaveBeenCalled();
        expect(device.getAvailable()).toBe(false);
      }
      if (account === HOUSE) {
        for (const device of [...of('battery-1'), ...of('RoomControl-1')]) expect(device.setUnavailable).not.toHaveBeenCalled();
        // The battery's turns keep asking for it
        expect(count(requests(2 * HOUR, 6 * HOUR), 'gateway')).toBe(48);
        await until(6 * HOUR + 5 * MINUTE);
        for (const device of devices) expect(device.getAvailable()).toBe(true);
      }
      jest.clearAllTimers();
    }
    expect(messages[1]).toEqual(messages[0]);
    for (const [message] of messages.flat()) expect(message).toMatch(/^Viessmann reports that this device is offline\./);
  }, LONG);
});

describe('devices with nothing new', () => {
  test('a quiet battery and quiet rooms cost at most 48 calls a day each and stay available', async () => {
    const {
      until, of, requests, driver,
    } = await start([HEAT_ALONE, BATTERY, ROOMS], { live: (id) => id === '0' });
    await until(DAY + SETTLED);
    for (const id of ['battery-1', 'RoomControl-1']) {
      const own = requests().filter(({ deviceId }) => deviceId === id);
      expect(own.length).toBeGreaterThan(24);
      expect(own.length).toBeLessThanOrEqual(48);
      const gaps = own.slice(1).map(({ time }, index) => time - own[index].time);
      expect(Math.min(...gaps)).toBeGreaterThanOrEqual(30 * MINUTE);
      for (const device of of(id)) expect(device.setUnavailable).not.toHaveBeenCalled();
    }
    expect(count(requests(), 'gateway')).toBe(720);
    expect(driver.plannedCallsPerDay(SESSION)).toBe(720);
  }, LONG);

  test('a quiet heat pump is read on its own every 30 minutes, in the place of a shared read', async () => {
    const { run, of, requests } = await start(HOUSE, { live: () => false });
    await run(6 * HOUR);
    expect(count(requests(), '0')).toBe(12);
    expect(count(requests(), 'gateway') + count(requests(), '0')).toBe(180);
    expect(of('0')[0].setUnavailable).not.toHaveBeenCalled();
  });
});

describe('a request for the gateway that is refused', () => {
  const gatewayFails = (error) => ({ kind }) => (kind === 'gateway' ? error() : undefined);

  test.each([
    ['refused', refused, 1],
    ['an error of the server', () => apiError({ status: 500 }), 3],
    ['no answer in time', requestTimeout, 3],
    ['an answer that can\'t be read', () => new SyntaxError('Unexpected token'), 3],
  ])('%s: every device is read on its own, and the request is tried again after 1, 2, 4 and 8 hours', async (_, error, attempts) => {
    const {
      until, devices, requests, driver,
    } = await start([HEAT_ALONE, BATTERY, ROOMS], { fail: gatewayFails(error), settled: 0 });
    await until(16 * HOUR);
    const tries = requests().filter(({ kind }) => kind === 'gateway').map(({ time }) => time).slice(attempts - 1);
    const waits = tries.slice(1).map((time, index) => (time - tries[index]) / HOUR);
    expect(waits.map(Math.floor)).toEqual([1, 2, 4, 8]);
    for (const [index, wait] of waits.entries()) expect(wait - 2 ** index).toBeLessThan(0.1);
    for (const device of devices) expect([device.getAvailable(), device.setUnavailable.mock.calls]).toEqual([true, []]);
    expect(driver.plannedCallsPerDay(SESSION)).toBe(720 + 288 + 96);
  }, LONG);

  test('a day of it costs a few calls more than planned; then it works again', async () => {
    let works = false;
    const { until, requests, driver } = await start([HEAT_ALONE, BATTERY, ROOMS], { fail: (request) => (works ? undefined : gatewayFails(refused)(request)), settled: 0 });
    await until(DAY);
    // Each try replaces a poll and adds one call
    expect(requests(0).length).toBeLessThanOrEqual(720 + 288 + 96 + 10);
    expect(withinPlan(driver.plannedCallsPerDay(SESSION))).toBe(true);
    works = true;
    await until(1.5 * DAY);
    expect(driver.plannedCallsPerDay(SESSION)).toBe(720);
    expect(made(requests(1.5 * DAY - HOUR))).toEqual(Array(30).fill('gateway'));
  }, LONG);

  test('a device added on the gateway brings the next try forward', async () => {
    const {
      run, requests, driver, of,
    } = await start(HOUSE, { fail: gatewayFails(refused), settled: 0 });
    await run(10 * MINUTE);
    expect(count(requests(), 'gateway')).toBe(1);
    const rooms = of('RoomControl-1');
    for (const room of rooms) await driver.unfollow(keyOf('RoomControl-1'), room);
    await driver.follow(keyOf('RoomControl-1'), rooms[0]);
    await run(4 * MINUTE);
    expect(count(requests(), 'gateway')).toBe(2);
  });

  test.each([
    ['no connection', dnsFailure],
    ['too many calls', () => apiError({ status: 429 })],
    ['a login that expired', () => apiError({ status: 401 })],
    ['the gateway is offline', () => apiError({ status: 400, body: { errorType: 'DEVICE_COMMUNICATION_ERROR', extendedPayload: { reason: 'GATEWAY_OFFLINE' } } })],
    ['access refused by Viessmann', () => apiError({ status: 402 })],
  ])('%s does not put it aside: no other request is tried, and it is used again after', async (_, error) => {
    const failing = (time) => time >= HOUR && time < 1.4 * HOUR;
    const { until, requests, devices } = await start(HOUSE, { fail: (request, time) => (failing(time) ? error() : undefined) });
    await until(1.4 * HOUR);
    expect(new Set(made(requests(HOUR)))).toEqual(new Set(['gateway']));
    await until(4 * HOUR);
    expect(made(requests(3 * HOUR))).toEqual(Array(30).fill('gateway'));
    for (const device of devices) expect(device.getAvailable()).toBe(true);
  });

  test('when the device\'s own request fails too, it says what that one said', async () => {
    const fail = ({ kind }, time) => {
      if (time < HOUR || time >= 2 * HOUR) return undefined;
      return kind === 'gateway' ? refused() : deviceOffline();
    };
    const { until, requests, driver } = await start(HOUSE, { fail });
    const logged = jest.spyOn(driver, 'error');
    await until(2 * HOUR - 1);
    const said = logged.mock.calls.filter(([text]) => /^Error polling device/.test(text)).map(([, error]) => error.message);
    expect(said.length).toBeGreaterThan(0);
    for (const message of said) expect(message).toContain('DEVICE_OFFLINE');
    expect(requests(HOUR).length).toBeLessThan(40);
    await until(4 * HOUR);
    expect(made(requests(3 * HOUR))).toEqual(Array(30).fill('gateway'));
  });

  test('it and the device\'s own request after it fit in one poll', async () => {
    expect([2 * REQUEST_TIMEOUT < POLL_TIMEOUT, OWN_REQUEST_WITHIN + REQUEST_TIMEOUT < POLL_TIMEOUT]).toEqual([true, true]);
    // Every request takes as long as it can: the gateway's then fails, the device's own just works
    const {
      run, requests, of, driver,
    } = await start(HOUSE, {
      duration: (request, time) => (time > MINUTE ? REQUEST_TIMEOUT : 0), fail: gatewayFails(requestTimeout), settled: 0,
    });
    await run(HOUR);
    expect(count(requests(), 'gateway')).toBe(3);
    const last = requests().filter(({ kind }) => kind === 'gateway')[2];
    const own = requests().find(({ kind, time }) => kind === 'device' && time >= last.time + REQUEST_TIMEOUT);
    expect(own.time).toBe(last.time + REQUEST_TIMEOUT);
    expect([driver._devicePollers.get(keyOf('0')).failures, of('0')[0].getAvailable()]).toEqual([0, true]);
  });

  test('one that took too long (the login was renewed during it) leaves no time for another', async () => {
    const {
      run, requests, driver, untilAsked,
    } = await start(HOUSE, {
      duration: ({ kind }) => (kind === 'gateway' ? OWN_REQUEST_WITHIN + 1000 : 0), fail: gatewayFails(refused), settled: 0,
    });
    await untilAsked();
    const before = requests().length;
    await run(OWN_REQUEST_WITHIN + 2000);
    expect(requests().length).toBe(before);
    expect([...driver._devicePollers.values()].map(({ failures }) => failures)).toContain(1);
  });
});

describe('turns, pauses and logins', () => {
  const slow = { duration: ({ kind }) => (kind === 'gateway' ? 5000 : 0) };

  test.each([['works', undefined], ['is refused', refused]])('two turns at the same time share one request; when it %s', async (_, error) => {
    const {
      run, requests, driver, of, untilAsked,
    } = await start([HEAT, BOILER, BATTERY], { ...slow, fail: ({ kind }) => (kind === 'gateway' ? error?.() : undefined), settled: error ? 0 : SETTLED });
    await untilAsked();
    const pollers = ['0', '1'].map((id) => driver._devicePollers.get(keyOf(id)));
    const updates = ['0', '1'].map((id) => jest.spyOn(of(id)[0], 'onFeaturesUpdated'));
    const before = requests().length;
    const second = Promise.all(pollers.filter(({ running }) => !running).map((poller) => poller.pollNow()));
    await run(6000);
    await second;
    for (const update of updates) expect(update).toHaveBeenCalledTimes(1);
    expect(count(requests().slice(before), 'gateway')).toBe(0);
    if (error) expect(made(requests().slice(before))).toEqual(expect.arrayContaining(['0', '1']));
    expect(driver._gatewayReader.shared()).toEqual(error ? [] : [['0', '1', 'battery-1'].map(keyOf)]);
  });

  test('a paused device is not asked for, and an answer asked for before its pause is not used after it', async () => {
    const {
      run, requests, driver, of, untilAsked,
    } = await start(HOUSE, slow);
    const poller = driver._devicePollers.get(keyOf('battery-1'));
    const shared = jest.spyOn(of('battery-1')[0], 'onSharedFeatures');
    const room = jest.spyOn(of('RoomControl-1')[0], 'onSharedFeatures');
    await untilAsked();
    await poller.pause();
    poller.resume();
    await run(5000);
    expect([shared.mock.calls.length, room.mock.calls.length]).toEqual([0, 1]);
    await poller.pause();
    await untilAsked();
    const names = requests().at(-1).filter.split(',');
    expect([names.includes('ess.stateOfCharge'), names.includes('rooms.0.sensors.temperature')]).toEqual([false, true]);
    poller.resume();
    await untilAsked();
    await run(5000);
    expect(shared).toHaveBeenCalledTimes(1);
  });

  test('with every other device paused the one that is left makes its own request', async () => {
    const { run, requests, driver } = await start([HEAT, BATTERY]);
    await driver._devicePollers.get(keyOf('battery-1')).pause();
    await run(10 * MINUTE);
    expect(made(requests())).toEqual(Array(5).fill('0'));
  });

  test('a device that joins while the request runs gets its values right after it', async () => {
    const {
      run, driver, of, untilAsked,
    } = await start(HOUSE, slow);
    const [battery, solar] = of('battery-1');
    await driver.unfollow(keyOf('battery-1'), solar);
    await untilAsked();
    const given = jest.spyOn(solar, 'onSharedFeatures').mockResolvedValueOnce(false);
    await driver.follow(keyOf('battery-1'), solar);
    given.mockClear();
    await run(6000);
    expect(given).not.toHaveBeenCalled(); // asked for without it
    await run(10000);
    expect([given.mock.calls.length, battery.getAvailable()]).toEqual([1, true]);
  });

  test('an answer asked for with a new login counts for every device it brought (Repair waits for it)', async () => {
    const { run, client, driver } = await start(HOUSE);
    let login = 'old';
    client.getLogin = () => login;
    await run(4 * MINUTE);
    login = 'new';
    const waiting = driver.pollWith(keyOf('battery-1'), 'new', 10 * MINUTE);
    await run(2 * MINUTE);
    await expect(waiting).resolves.toEqual({ login: 'new', error: undefined });
  });
});

describe('the interval and the planned calls', () => {
  const account = [HEAT_ALONE, BOILER, BATTERY, ROOMS];
  const dayOf = async (options) => {
    const started = await start(account, options);
    const { driver, of, until } = started;
    for (const id of ['0', '1']) expect(driver.updateInterval(of(id)[0])).toBe(options.minutes * MINUTE);
    expect(driver.plannedCallsPerDay(SESSION)).toBe(options.planned);
    await until(DAY);
    return started.requests(0);
  };

  test('two ViCare devices read together: every 2 minutes, 720 calls a day', async () => {
    const requests = await dayOf({ minutes: 2, planned: 720 });
    // Each device on its own first, and a poll brought forward for those that joined it
    expect(requests.length).toBeLessThanOrEqual(720 + 10);
  }, LONG);

  test('read on their own after a refusal: every 4 minutes each, 1,104 calls a day', async () => {
    const requests = await dayOf({ minutes: 4, planned: 2 * 360 + 288 + 96, fail: ({ kind }) => (kind === 'gateway' ? refused() : undefined) });
    for (const id of ['0', '1']) expect(count(requests, id)).toBeLessThanOrEqual(365);
    expect(requests.length).toBeLessThanOrEqual(2 * 360 + 288 + 96 + 15);
  }, LONG);

  test('the shortest interval counts, and event logs are calls of their own', async () => {
    const {
      run, requests, driver, of,
    } = await start([{ ...HEAT, settings: { pollInterval: '10', eventLog: '60' } }, BATTERY, ROOMS]);
    await run(HOUR);
    expect(count(requests(), 'gateway')).toBe(12);
    expect(driver.plannedCallsPerDay(SESSION)).toBe(288 + 24);
    expect(driver.updateInterval(of('0')[0])).toBe(5 * MINUTE);
  });

  test('a new setting must also fit when every device is read on its own', async () => {
    const { driver, of } = await start(account);
    const [heatPump] = of('0');
    const planned = (pollInterval) => driver.plannedCallsPerDay(SESSION, { device: heatPump, settings: { pollInterval, eventLog: 'off' } });
    expect([planned('auto'), planned('5'), planned('2')]).toEqual([2 * 360 + 288 + 96, 288 + 360 + 288 + 96, 720 + 360 + 288 + 96]);
  });

  test.each([
    ['together', {}, 720, () => 2],
    ['on their own after a refusal', { fail: ({ kind }) => (kind === 'gateway' ? refused() : undefined) }, 2 * 360 + 288 + 96, (id) => ({ 'battery-1': 5, 'RoomControl-1': 15 })[id] || 4],
  ])('the settings page shows how often each device is updated, read %s, and the calls of all', async (_, options, planned, minutes) => {
    const { driver, devices } = await start(account, options);
    const homey = {
      drivers: { getDriver: () => driver }, app: { getSavedOAuth2Sessions: () => ({ [SESSION]: {} }) }, settings: { get: () => undefined, set: () => {} },
    };
    const health = await api.getHealth({ homey });
    expect(health.accounts).toEqual([expect.objectContaining({ plannedPerDay: planned, devices: devices.length })]);
    expect(health.devices.map(({ intervalMinutes }) => intervalMinutes)).toEqual(devices.map((device) => minutes(device._deviceId)));
  });

  test('with the battery removed everything is as it was', async () => {
    const {
      run, requests, driver, of,
    } = await start(account);
    for (const device of of('battery-1')) await driver.unfollow(keyOf('battery-1'), device);
    await run(HOUR);
    expect([count(requests(), 'gateway'), count(requests(), 'battery-1')]).toEqual([0, 0]);
    expect(driver.plannedCallsPerDay(SESSION)).toBe(2 * 360 + 96);
  });
});
