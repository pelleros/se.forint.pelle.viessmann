/* eslint-env jest */

'use strict';

// Temporary changes from Flows (boost.js): the change is sent, the restore is kept in the store
// and runs after the given minutes (also after a restart), and only undoes the boost's own
// change.

// eslint-disable-next-line global-require
jest.mock('homey-oauth2app', () => require('../../../test/helpers/fakeHomeyOAuth2App'));

const { polledFixtureDevice } = require('../../../test/helpers/polledFixtureDevice');
const {
  BoostController, boostsOf, mayHaveTakenEffect, worthRetrying, retryDelay, STORE_KEY, RETRY_MS, MAX_RETRY_MS, GIVE_UP_MS, STARTUP_DELAY_MS,
  AFTER_POLL_MS, HEAT_ONCE_MAX_MINUTES, POLL_WAIT_MS,
} = require('../boost');
const { userError } = require('../userErrors');
const { featureMapper } = require('../featureMapper');
const { SHIFT } = require('../heatingCurve');
const { WRITE_LIMITS } = require('../writeLimits');
const { ACTIONS, AUTOCOMPLETE } = require('../flowHandlers');
const { FLOW_ACTIONS } = require('../flowCards');
const en = require('../../../locales/en.json');
const { ApiQuota, DAILY_LIMIT } = require('../../../lib/apiQuota');

const MINUTE = 60 * 1000;
const TARGET = 'target_temperature.hotWater';
const CHARGE = 'thermostat_mode.hotWaterOneTimeCharge';
const MODE = 'thermostat_mode.heating';
const TARGET_2 = 'target_temperature.hotWater2';

let clock;
beforeEach(() => {
  clock = { now: Date.parse('2026-11-26T12:00:00Z') };
  jest.spyOn(Date, 'now').mockImplementation(() => clock.now);
});
afterEach(() => jest.restoreAllMocks());

// Vitocal 222: hot water target 45 °C (10–60), curve shift -8, no charge running
const heatPump = () => polledFixtureDevice({ clock });
// Vitodens 200 (2016): operating mode dhwAndHeating, with forced normal and forced reduced
const boiler = () => polledFixtureDevice({ clock, fixture: 'vitodens_200_2016_features.json', roles: ['type:boiler'] });
const sent = (device) => device.oAuth2Client.executeCommand.mock.calls
  .map(([request]) => [request.command, request.body]);
// Viessmann refuses a command (it is not carried out), or fails on its side (it may be)
const refused = () => Object.assign(new Error('HTTP 400'), { status: 400 });
const failedOnItsSide = () => Object.assign(new Error('HTTP 502'), { status: 502 });
// The device's warning and the user's notifications
const watched = (device) => {
  device.setWarning = jest.fn(async () => {});
  device.unsetWarning = jest.fn(async () => {});
  device.homey.notifications = { createNotification: jest.fn(async () => {}) };
  return device;
};
const notified = (device) => device.homey.notifications.createNotification.mock.calls.map(([{ excerpt }]) => excerpt);

async function later(timers, ms) {
  clock.now += ms;
  await timers.run();
}

// A poll has shown the values the test set: the device's monitor notes when (as onResponse does)
const polled = (device) => {
  device.getMonitor().health.lastUpdateAt = clock.now;
};

describe('hot water', () => {
  test('raises the target, keeps the restore in the store and restores after the minutes', async () => {
    const { device, timers } = await heatPump();
    await boostsOf(device).boostHotWater(55, 30);

    expect(sent(device)).toEqual([['setTargetTemperature', { temperature: 55 }]]);
    expect(device.getCapabilityValue(TARGET)).toBe(55);
    expect(device.getStoreValue(STORE_KEY)).toEqual({ hotWater: { previous: 45, boosted: 55, until: clock.now + 30 * MINUTE } });

    await later(timers, 29 * MINUTE);
    expect(sent(device)).toHaveLength(1);
    await later(timers, MINUTE);
    expect(sent(device)).toEqual([['setTargetTemperature', { temperature: 55 }], ['setTargetTemperature', { temperature: 45 }]]);
    expect(device.getCapabilityValue(TARGET)).toBe(45);
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
    expect(timers.timers.size).toBe(0);
  });

  test('a target changed in the meantime is left as it is', async () => {
    const { device, timers } = await heatPump();
    await boostsOf(device).boostHotWater(55, 30);
    device.__values.set(TARGET, 50);
    await later(timers, 30 * MINUTE);
    expect(sent(device)).toHaveLength(1);
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
    expect(device.log).toHaveBeenCalledWith('Hot water target was changed in the meantime, leaving it as it is');
  });

  test('a new boost while one runs keeps the original target and extends the end', async () => {
    const { device, timers } = await heatPump();
    const start = clock.now;
    await boostsOf(device).boostHotWater(55, 30);
    clock.now += 10 * MINUTE;
    await boostsOf(device).boostHotWater(60, 60);
    expect(device.getStoreValue(STORE_KEY).hotWater).toEqual({ previous: 45, boosted: 60, until: start + 70 * MINUTE });
    // A shorter one does not cut the running boost short
    await boostsOf(device).boostHotWater(60, 5);
    expect(device.getStoreValue(STORE_KEY).hotWater.until).toBe(start + 70 * MINUTE);
    expect(sent(device)).toEqual([['setTargetTemperature', { temperature: 55 }], ['setTargetTemperature', { temperature: 60 }]]);

    await later(timers, 60 * MINUTE);
    expect(sent(device).at(-1)).toEqual(['setTargetTemperature', { temperature: 45 }]);
  });

  test('a boost to the current target sends nothing and restores nothing', async () => {
    const { device, timers } = await heatPump();
    await boostsOf(device).boostHotWater(45, 10);
    await later(timers, 10 * MINUTE);
    expect(sent(device)).toEqual([]);
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
  });

  test('a boost to the target shown is sent when that may be behind the heating system, and restores nothing', async () => {
    const { device, timers } = await heatPump();
    // The last poll was five minutes ago
    clock.now += 5 * MINUTE;
    await boostsOf(device).boostHotWater(45, 10);
    expect(sent(device)).toEqual([['setTargetTemperature', { temperature: 45 }]]);
    await later(timers, 10 * MINUTE);
    expect(sent(device)).toHaveLength(1);
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
  });

  test('is refused without a known target, outside the device\'s limits, or when the change fails', async () => {
    const { device } = await heatPump();
    await expect(boostsOf(device).boostHotWater(75, 30)).rejects.toThrow('The value of temperature is outside the range the heating system accepts.');

    device.oAuth2Client.executeCommand.mockRejectedValueOnce(refused());
    await expect(boostsOf(device).boostHotWater(55, 30)).rejects.toThrow('Error executing command: HTTP 400');
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
    expect(device.getCapabilityValue(TARGET)).toBe(45);

    device.__values.set(TARGET, null);
    await expect(boostsOf(device).boostHotWater(55, 30)).rejects.toThrow('No current value from Viessmann yet');
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
  });

  test('a refused change of a running boost keeps the running boost', async () => {
    const { device } = await heatPump();
    await boostsOf(device).boostHotWater(55, 30);
    const running = device.getStoreValue(STORE_KEY);
    device.oAuth2Client.executeCommand.mockRejectedValueOnce(refused());
    await expect(boostsOf(device).boostHotWater(60, 30)).rejects.toThrow('HTTP 400');
    expect(device.getStoreValue(STORE_KEY)).toEqual(running);
  });

  test('a boost whose change may have taken effect keeps its restore', async () => {
    const { device, timers } = await heatPump();
    device.oAuth2Client.executeCommand.mockRejectedValueOnce(failedOnItsSide());
    await expect(boostsOf(device).boostHotWater(55, 30)).rejects.toThrow('Viessmann could not carry out the change right now');
    expect(device.getStoreValue(STORE_KEY)).toEqual({
      hotWater: {
        previous: 45, boosted: 55, until: clock.now + 30 * MINUTE, uncertainAt: clock.now,
      },
    });
    // It took effect after all (the next poll shows it): restored at its time
    clock.now += 5 * MINUTE;
    device.__values.set(TARGET, 55);
    polled(device);
    await later(timers, 25 * MINUTE);
    expect(sent(device).at(-1)).toEqual(['setTargetTemperature', { temperature: 45 }]);
    expect(device.getStoreValue(STORE_KEY)).toEqual({});

    // A timeout the same; one that never took effect writes nothing
    device.oAuth2Client.executeCommand.mockRejectedValueOnce(Object.assign(new Error('network timeout'), { type: 'request-timeout' }));
    await expect(boostsOf(device).boostHotWater(55, 30)).rejects.toThrow('network timeout');
    expect(device.getStoreValue(STORE_KEY).hotWater).toBeDefined();
    const count = sent(device).length;
    clock.now += 5 * MINUTE;
    polled(device);
    await later(timers, 25 * MINUTE);
    expect(sent(device)).toHaveLength(count);
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
  });

  test('a new boost after the target was changed in the meantime starts from that target', async () => {
    const { device, timers } = await heatPump();
    await boostsOf(device).boostHotWater(60, 30);
    clock.now += 10 * MINUTE;
    // The user sets 55; ten minutes later the Flow boosts to 60 again
    device.__values.set(TARGET, 55);
    clock.now += 10 * MINUTE;
    await boostsOf(device).boostHotWater(60, 30);
    expect(device.getStoreValue(STORE_KEY).hotWater).toEqual({ previous: 55, boosted: 60, until: clock.now + 30 * MINUTE });
    await later(timers, 30 * MINUTE);
    expect(sent(device).map(([, body]) => body.temperature)).toEqual([60, 60, 55]);
  });

  test('at most 12 boosts that change the target per hour', async () => {
    const { device } = await heatPump();
    for (let i = 0; i < WRITE_LIMITS.hotWaterBoost; i++) await boostsOf(device).boostHotWater(i % 2 ? 51 : 50, 30);
    await expect(boostsOf(device).boostHotWater(52, 30)).rejects.toThrow('at most 12 per hour');
  });

  test('when the account has no calls left a new boost is refused, but a running one is still undone', async () => {
    const { device, timers } = await heatPump();
    await boostsOf(device).boostHotWater(55, 30);
    // The device has no stored session: its calls count for 'unknown'
    for (let i = 0; i < DAILY_LIMIT; i++) ApiQuota.for(device.homey).count(undefined, clock.now);

    await expect(boostsOf(device).boostHotWater(56, 30)).rejects.toThrow('API calls left today');
    // The refused boost used none of the card's writes of the hour, the undo none either
    expect(device._writeLimiters.hotWaterBoost.times).toHaveLength(1);
    await later(timers, 30 * MINUTE);
    expect(sent(device)).toEqual([['setTargetTemperature', { temperature: 55 }], ['setTargetTemperature', { temperature: 45 }]]);
    expect(device._writeLimiters.hotWaterBoost.times).toHaveLength(1);
  });

  test('heating hot water once counts one write for its two commands', async () => {
    const { device } = await heatPump();
    await boostsOf(device).heatHotWaterOnce(60);
    expect(sent(device)).toHaveLength(2);
    expect(device._writeLimiters.hotWaterOnce.times).toHaveLength(1);
  });
});

describe('after a restart', () => {
  test('a pending restore is scheduled again and runs at its time', async () => {
    const { device, timers } = await heatPump();
    await boostsOf(device).boostHotWater(55, 30);
    const store = device.getStore();
    boostsOf(device).stop();
    expect(timers.timers.size).toBe(0);
    expect(device.getStoreValue(STORE_KEY).hotWater).toBeDefined();

    // Homey restarts 10 minutes later: a new device object with the same store and values
    clock.now += 10 * MINUTE;
    const restarted = await heatPump();
    restarted.device.__store = { ...restarted.device.__store, ...store };
    restarted.device.__values.set(TARGET, 55);
    boostsOf(restarted.device).resume();
    await later(restarted.timers, 19 * MINUTE);
    expect(sent(restarted.device)).toEqual([]);
    await later(restarted.timers, MINUTE);
    expect(sent(restarted.device)).toEqual([['setTargetTemperature', { temperature: 45 }]]);
  });

  test('a restore that came due while Homey was off runs after the first poll', async () => {
    const { device } = await heatPump();
    await boostsOf(device).boostHotWater(55, 30);
    const store = device.getStore();
    boostsOf(device).stop();

    clock.now += 3 * 60 * MINUTE;
    const restarted = await heatPump();
    restarted.device.__store = { ...restarted.device.__store, ...store };
    restarted.device.__values.set(TARGET, 55);
    boostsOf(restarted.device).resume();
    await later(restarted.timers, STARTUP_DELAY_MS - 1);
    expect(sent(restarted.device)).toEqual([]);
    await later(restarted.timers, 1);
    expect(sent(restarted.device)).toEqual([['setTargetTemperature', { temperature: 45 }]]);
  });

  test('the device schedules the pending restores when it starts', async () => {
    const { device, timers } = await heatPump();
    const until = clock.now + 30 * MINUTE;
    device.__store = {
      installationId: 900001,
      gatewaySerial: '9999000000000001',
      deviceId: '0',
      roles: device._roles,
      features: device._features,
      constraints: {},
      operatingModes: [],
      heatingCircuitId: '0',
      commandMetadata: device._commands,
      version: '2.0.0',
      [STORE_KEY]: { hotWater: { previous: 45, boosted: 55, until } },
    };
    device.driver._startPolling = jest.fn(async () => {});
    await device.onOAuth2Init();
    expect([...timers.timers.values()].map((timer) => timer.at)).toEqual([until]);
  });

  test('unloading or deleting the device stops its timers', async () => {
    const { device } = await heatPump();
    const controller = boostsOf(device);
    jest.spyOn(controller, 'stop');
    device.driver._stopPolling = jest.fn(async () => {});
    await device.onOAuth2Uninit();
    expect(controller.stop).toHaveBeenCalled();
    await device.onOAuth2Deleted();
    expect(controller.stop).toHaveBeenCalledTimes(2);
  });
});

describe('a restore that fails', () => {
  test('which failures are worth another try, and how long to wait', () => {
    const status = (code) => Object.assign(new Error(`HTTP ${code}`), { status: code });
    expect(worthRetrying(status(502))).toBe(true);
    expect(worthRetrying(status(429))).toBe(true);
    expect(worthRetrying(status(401))).toBe(true);
    expect(worthRetrying(Object.assign(new Error('timeout'), { type: 'request-timeout' }))).toBe(true);
    expect(worthRetrying(Object.assign(new Error('login'), { status: 400, authenticationFailed: true }))).toBe(true);
    expect(worthRetrying(userError(undefined, 'value_unknown'))).toBe(true);
    expect(worthRetrying(status(400))).toBe(false);
    expect(worthRetrying(status(403))).toBe(false);
    expect(worthRetrying(status(422))).toBe(false);
    expect(worthRetrying(userError(undefined, 'parameter_out_of_range'))).toBe(false);

    expect([1, 2, 3, 4, 5, 6].map((attempts) => retryDelay(attempts, undefined) / MINUTE)).toEqual([5, 10, 20, 40, 60, 60]);
    expect(retryDelay(1, { retryAfterMs: 90 * MINUTE })).toBe(90 * MINUTE);
    expect(MAX_RETRY_MS).toBe(60 * MINUTE);

    expect(mayHaveTakenEffect(status(503))).toBe(true);
    expect(mayHaveTakenEffect(new Error('socket hang up'))).toBe(true);
    expect(mayHaveTakenEffect(status(400))).toBe(false);
    expect(mayHaveTakenEffect(userError(undefined, 'rate_limited'))).toBe(false);
  });

  test('is retried with a growing delay, and after a Retry-After', async () => {
    const { device, timers } = await heatPump();
    await boostsOf(device).boostHotWater(55, 30);
    device.oAuth2Client.executeCommand.mockRejectedValue(failedOnItsSide());
    await later(timers, 30 * MINUTE);
    const waits = [];
    for (let i = 0; i < 6; i++) {
      const [{ at }] = [...timers.timers.values()];
      waits.push((at - clock.now) / MINUTE);
      clock.now = at;
      await timers.run();
    }
    expect(waits).toEqual([5, 10, 20, 40, 60, 60]);
    expect(device.getStoreValue(STORE_KEY).hotWater).toMatchObject({ failedSince: Date.parse('2026-11-26T12:30:00Z'), attempts: 7 });

    device.oAuth2Client.executeCommand.mockRejectedValueOnce(Object.assign(new Error('HTTP 429'), { status: 429, retryAfterMs: 3 * 60 * MINUTE }));
    const [{ at }] = [...timers.timers.values()];
    clock.now = at;
    await timers.run();
    expect([...timers.timers.values()].map((timer) => timer.at)).toEqual([clock.now + 3 * 60 * MINUTE]);
  });

  test('a refused restore is given up at once, with a notification and the device\'s warning', async () => {
    const { device, timers } = await heatPump();
    watched(device);
    await boostsOf(device).boostHotWater(55, 30);
    device.oAuth2Client.executeCommand.mockRejectedValue(refused());
    await later(timers, 30 * MINUTE);
    expect(device.error).toHaveBeenCalledWith('Giving up restoring hotWater');
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
    expect(timers.timers.size).toBe(0);
    const message = 'A temporary change could not be undone: the set point "Hot water" is 55 °C instead of 45 °C.';
    expect(notified(device)).toEqual([message]);
    expect(device.setWarning).toHaveBeenLastCalledWith(message);

    // A poll that shows the wanted value clears the warning
    device.__values.set(TARGET, 45);
    await device.getMonitor().checkWrites({ data: [{ feature: 'heating.dhw.temperature.main', isEnabled: true, properties: { value: { value: 45 } } }] }, clock.now);
    await device.getMonitor().applyProblem();
    expect(device.unsetWarning).toHaveBeenCalled();
  });

  test('is retried a few minutes later and done once Viessmann takes it', async () => {
    const { device, timers } = await heatPump();
    await boostsOf(device).boostHotWater(55, 30);
    device.oAuth2Client.executeCommand.mockRejectedValue(new Error('HTTP 503'));

    await later(timers, 30 * MINUTE);
    expect(device.error).toHaveBeenCalledWith('Could not restore after the temporary change (hotWater):', expect.any(Error));
    expect(device.getStoreValue(STORE_KEY).hotWater).toBeDefined();
    expect([...timers.timers.values()].map((timer) => timer.at)).toEqual([clock.now + RETRY_MS]);

    device.oAuth2Client.executeCommand.mockResolvedValue({ data: { success: true } });
    await later(timers, RETRY_MS);
    expect(sent(device).at(-1)).toEqual(['setTargetTemperature', { temperature: 45 }]);
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
  });

  test('gives up a day after its first failure, and tells the user', async () => {
    const { device, timers } = await heatPump();
    watched(device);
    await boostsOf(device).boostHotWater(55, 30);
    device.oAuth2Client.executeCommand.mockRejectedValue(new Error('HTTP 503'));
    await later(timers, 30 * MINUTE);
    clock.now += GIVE_UP_MS;
    await later(timers, RETRY_MS);
    expect(device.error).toHaveBeenCalledWith('Giving up restoring hotWater');
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
    expect(timers.timers.size).toBe(0);
    expect(notified(device)).toHaveLength(1);
    expect(device.setWarning).toHaveBeenCalled();
  });

  test('a restore that came due while Homey was off for more than a day is still tried again', async () => {
    const { device } = await heatPump();
    await boostsOf(device).boostHotWater(55, 30);
    const store = device.getStore();
    boostsOf(device).stop();

    clock.now += 2 * GIVE_UP_MS;
    const restarted = await heatPump();
    restarted.device.__store = { ...restarted.device.__store, ...store };
    restarted.device.__values.set(TARGET, 55);
    restarted.device.oAuth2Client.executeCommand.mockRejectedValueOnce(failedOnItsSide());
    boostsOf(restarted.device).resume();
    await later(restarted.timers, STARTUP_DELAY_MS);
    expect(restarted.device.getStoreValue(STORE_KEY).hotWater).toMatchObject({ attempts: 1 });
    await later(restarted.timers, RETRY_MS);
    expect(sent(restarted.device).at(-1)).toEqual(['setTargetTemperature', { temperature: 45 }]);
    expect(restarted.device.getStoreValue(STORE_KEY)).toEqual({});
  });

  test('waits while the value is unknown', async () => {
    const { device, timers } = await heatPump();
    await boostsOf(device).boostHotWater(55, 30);
    device.__values.set(TARGET, null);
    await later(timers, 30 * MINUTE);
    expect(device.getStoreValue(STORE_KEY).hotWater).toBeDefined();
    device.__values.set(TARGET, 55);
    await later(timers, RETRY_MS);
    expect(sent(device).at(-1)).toEqual(['setTargetTemperature', { temperature: 45 }]);
  });
});

describe('heating curve shift', () => {
  test('changes the shift for a while and restores it, even when the hourly limit and the account\'s calls are used up', async () => {
    const { device, timers } = await heatPump();
    await boostsOf(device).boostCurveShift(3, 60);
    expect(sent(device)).toEqual([['setCurve', { slope: 0.9, shift: -5 }]]);
    expect(device.getStoreValue(STORE_KEY).curveShift).toEqual({
      previous: -8, boosted: -5, until: clock.now + 60 * MINUTE, circuit: '0',
    });

    // Use up the hourly heating curve changes and the account's calls
    device._writeLimiters.heatingCurve.times.push(...Array(WRITE_LIMITS.heatingCurve - 1).fill(clock.now));
    for (let i = 0; i < DAILY_LIMIT; i++) ApiQuota.for(device.homey).count(undefined, clock.now);
    await later(timers, 60 * MINUTE);
    expect(sent(device).at(-1)).toEqual(['setCurve', { slope: 0.9, shift: -8 }]);
    expect(device.getCapabilityValue(SHIFT)).toBe(-8);
  });

  test('a lower shift for expensive hours works the same way', async () => {
    const { device } = await heatPump();
    await boostsOf(device).boostCurveShift(-2, 60);
    expect(sent(device)).toEqual([['setCurve', { slope: 0.9, shift: -10 }]]);
  });

  test('a shift changed in the meantime is left as it is', async () => {
    const { device, timers } = await heatPump();
    await boostsOf(device).boostCurveShift(3, 60);
    device.__values.set(SHIFT, 0);
    await later(timers, 60 * MINUTE);
    expect(sent(device)).toHaveLength(1);
    expect(device.log).toHaveBeenCalledWith('Heating curve shift was changed in the meantime, leaving it as it is');
  });

  test('a second boost is counted from the original shift', async () => {
    const { device } = await heatPump();
    await boostsOf(device).boostCurveShift(3, 60);
    await boostsOf(device).boostCurveShift(2, 60);
    expect(sent(device).map(([, body]) => body.shift)).toEqual([-5, -6]);
    expect(device.getStoreValue(STORE_KEY).curveShift.previous).toBe(-8);
  });

  test('a second boost after the shift was changed in the meantime starts from that shift', async () => {
    const { device, timers } = await heatPump();
    await boostsOf(device).boostCurveShift(2, 60);
    // The user sets -3; the Flow's second "+2" raises it to -1, not back down to -6
    device.__values.set(SHIFT, -3);
    await boostsOf(device).boostCurveShift(2, 60);
    expect(device.getStoreValue(STORE_KEY).curveShift).toMatchObject({ previous: -3, boosted: -1 });
    await later(timers, 60 * MINUTE);
    expect(sent(device).map(([, body]) => body.shift)).toEqual([-6, -1, -3]);
  });

  test('is restored on its own heating circuit before the device changes circuits', async () => {
    const { device, timers } = await heatPump();
    await boostsOf(device).boostCurveShift(2, 60);
    await boostsOf(device).endCircuitBoosts();
    expect(sent(device).map(([, body]) => body.shift)).toEqual([-6, -8]);
    expect(device.oAuth2Client.executeCommand.mock.calls.at(-1)[0].feature).toBe('heating.circuits.0.heating.curve');
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
    expect(timers.timers.size).toBe(0);

    // A restore that could not be done before the change is never written to the other circuit
    await boostsOf(device).boostCurveShift(2, 60);
    device._heatingCircuitId = '1';
    await later(timers, 60 * MINUTE);
    expect(sent(device)).toHaveLength(3);
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
    expect(device.log).toHaveBeenCalledWith('The heating curve shift was changed on another heating circuit, leaving it as it is');
  });

  test('is restored on a device whose store has no heating circuit yet (circuit 0)', async () => {
    const { device, timers } = await heatPump();
    device._heatingCircuitId = undefined;
    await boostsOf(device).boostCurveShift(3, 60);
    expect(device.getStoreValue(STORE_KEY).curveShift).toMatchObject({ previous: -8, boosted: -5, circuit: '0' });
    await later(timers, 60 * MINUTE);
    expect(sent(device).map(([, body]) => body.shift)).toEqual([-5, -8]);
    expect(device.oAuth2Client.executeCommand.mock.calls.at(-1)[0].feature).toBe('heating.circuits.0.heating.curve');
    expect(device.getCapabilityValue(SHIFT)).toBe(-8);
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
    expect(device.log).not.toHaveBeenCalledWith('The heating curve shift was changed on another heating circuit, leaving it as it is');
  });
});

describe('one-time hot water charge', () => {
  // A poll that reports the charge as running or not (the API reports active true/false)
  const pollCharge = (device, dump, active) => {
    const response = JSON.parse(JSON.stringify(dump));
    response.data.find((item) => item.feature === 'heating.dhw.oneTimeCharge').properties.active.value = active;
    return device.onFeaturesUpdated(response, false);
  };

  test('starts a charge and stops it after the minutes if it still runs', async () => {
    const { device, timers } = await heatPump();
    await boostsOf(device).boostHotWaterCharge(45);
    expect(sent(device)).toEqual([['activate', {}]]);
    expect(device.getCapabilityValue(CHARGE)).toBe('activate');
    await later(timers, 30 * MINUTE);
    await later(timers, 15 * MINUTE);
    expect(sent(device)).toEqual([['activate', {}], ['deactivate', {}]]);
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
  });

  test('a charge seen ending is done: a later charge is never stopped', async () => {
    const { device, dump, timers } = await heatPump();
    await boostsOf(device).boostHotWaterCharge(45);
    // Our charge ends after 20 minutes; the restore is done right away
    await later(timers, 20 * MINUTE);
    await pollCharge(device, dump, false);
    expect(device.getCapabilityValue(CHARGE)).toBe('deactivate');
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
    expect(timers.timers.size).toBe(0);
    // The user starts a charge of their own; our 45 minutes pass
    await later(timers, 5 * MINUTE);
    await pollCharge(device, dump, true);
    await later(timers, 20 * MINUTE);
    expect(sent(device)).toEqual([['activate', {}]]);
    expect(device.getCapabilityValue(CHARGE)).toBe('activate');
  });

  test('a poll that does not report the charge keeps the boost: the charge it started is still stopped', async () => {
    const { device, dump, timers } = await heatPump();
    await boostsOf(device).boostHotWaterCharge(45);
    await later(timers, 20 * MINUTE);
    const missing = JSON.parse(JSON.stringify(dump));
    missing.data = missing.data.filter((item) => item.feature !== 'heating.dhw.oneTimeCharge');
    await device.onFeaturesUpdated(missing, false);
    expect(device.getCapabilityValue(CHARGE)).toBeNull();
    expect(device.getStoreValue(STORE_KEY)).toEqual({ hotWaterCharge: expect.any(Object) });
    await pollCharge(device, dump, true);
    await later(timers, 25 * MINUTE);
    expect(sent(device)).toEqual([['activate', {}], ['deactivate', {}]]);
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
  });

  test('after a restart a stored charge restore lets the charge end by itself', async () => {
    const { device } = await heatPump();
    await boostsOf(device).boostHotWaterCharge(45);
    const store = device.getStore();
    boostsOf(device).stop();

    clock.now += 10 * MINUTE;
    const restarted = await heatPump();
    restarted.device.__store = { ...restarted.device.__store, ...store };
    restarted.device.__values.set(CHARGE, 'activate');
    boostsOf(restarted.device).resume();
    await later(restarted.timers, 35 * MINUTE);
    expect(sent(restarted.device)).toEqual([]);
    expect(restarted.device.getStoreValue(STORE_KEY)).toEqual({});
    expect(restarted.device.log).toHaveBeenCalledWith('Leaving the one-time charge to end by itself: it cannot be told apart from a later one');
  });

  test('a charge that already runs is not this boost\'s: not started again, not stopped later', async () => {
    const { device, timers } = await heatPump();
    device.__values.set(CHARGE, 'activate');
    // Also when the value shown is not current: a charge that may still run is left alone
    clock.now += 5 * MINUTE;
    await boostsOf(device).boostHotWaterCharge(45);
    expect(sent(device)).toEqual([]);
    expect(device.getStoreValue(STORE_KEY)?.hotWaterCharge).toBeUndefined();
    await later(timers, 45 * MINUTE);
    expect(sent(device)).toEqual([]);
  });

  test('a second boost while its own charge runs extends it and still stops it', async () => {
    const { device, timers } = await heatPump();
    await boostsOf(device).boostHotWaterCharge(30);
    await later(timers, 20 * MINUTE);
    await boostsOf(device).boostHotWaterCharge(30);
    expect(sent(device)).toEqual([['activate', {}]]);
    await later(timers, 29 * MINUTE);
    expect(sent(device)).toHaveLength(1);
    await later(timers, MINUTE);
    expect(sent(device)).toEqual([['activate', {}], ['deactivate', {}]]);
  });

  test('a poll right after the start that does not show the charge yet does not end the boost', async () => {
    const { device, dump, timers } = await heatPump();
    await boostsOf(device).boostHotWaterCharge(45);
    clock.now += 20 * 1000;
    await pollCharge(device, dump, false);
    expect(device.getStoreValue(STORE_KEY).hotWaterCharge).toBeDefined();
    // The next poll shows it running; at the end it is stopped
    await later(timers, 2 * MINUTE);
    await pollCharge(device, dump, true);
    await later(timers, 43 * MINUTE);
    expect(sent(device)).toEqual([['activate', {}], ['deactivate', {}]]);
  });

  test('a charge whose start may have taken effect without an answer is still stopped after the minutes', async () => {
    const { device, dump, timers } = await heatPump();
    device.oAuth2Client.executeCommand.mockRejectedValueOnce(failedOnItsSide());
    await expect(boostsOf(device).boostHotWaterCharge(45)).rejects.toThrow();
    expect(device.getStoreValue(STORE_KEY).hotWaterCharge).toBeDefined();
    // It did start: a later poll shows it running
    await later(timers, 5 * MINUTE);
    await pollCharge(device, dump, true);
    await later(timers, 40 * MINUTE);
    expect(sent(device)).toEqual([['activate', {}], ['deactivate', {}]]);
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
  });

  test('a charge start Viessmann refused is not this boost\'s: a charge started later is left alone', async () => {
    const { device, dump, timers } = await heatPump();
    device.oAuth2Client.executeCommand.mockRejectedValueOnce(refused());
    await expect(boostsOf(device).boostHotWaterCharge(45)).rejects.toThrow();
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
    await later(timers, 5 * MINUTE);
    await pollCharge(device, dump, true);
    await later(timers, 40 * MINUTE);
    expect(sent(device)).toEqual([['activate', {}]]);
  });

  test('a refused second start leaves the charge the first one started this boost\'s', async () => {
    const { device, dump, timers } = await heatPump();
    await boostsOf(device).boostHotWaterCharge(45);
    clock.now += 20 * 1000;
    await pollCharge(device, dump, false);
    device.oAuth2Client.executeCommand.mockRejectedValueOnce(refused());
    await expect(boostsOf(device).boostHotWaterCharge(45)).rejects.toThrow();
    await later(timers, 2 * MINUTE);
    await pollCharge(device, dump, true);
    await later(timers, 43 * MINUTE);
    expect(sent(device)).toEqual([['activate', {}], ['activate', {}], ['deactivate', {}]]);
  });

  test('other capability changes leave the charge boost alone', async () => {
    const { device } = await heatPump();
    await boostsOf(device).boostHotWaterCharge(45);
    await boostsOf(device).valueChanged('target_temperature.hotWater', 'deactivate');
    expect(device.getStoreValue(STORE_KEY).hotWaterCharge).toBeDefined();
  });
});

describe('operating mode', () => {
  const setMode = (mode) => ['setMode', { mode }];

  test('changes the mode for a while, keeps the restore in the store and restores the previous mode', async () => {
    const { device, timers } = await boiler();
    expect(device.getCapabilityValue(MODE)).toBe('dhwAndHeating');
    await boostsOf(device).boostOperatingMode('forcedNormal', 120);
    expect(sent(device)).toEqual([setMode('forcedNormal')]);
    expect(device.oAuth2Client.executeCommand.mock.calls[0][0].feature).toBe('heating.circuits.0.operating.modes.active');
    expect(device.getCapabilityValue(MODE)).toBe('forcedNormal');
    expect(device.getStoreValue(STORE_KEY)).toEqual({
      operatingMode: {
        previous: 'dhwAndHeating', boosted: 'forcedNormal', until: clock.now + 120 * MINUTE, circuit: '0',
      },
    });

    // The hourly limit and the account's calls do not hold back the restore
    device._writeLimiters.operatingModeBoost.times.push(...Array(WRITE_LIMITS.operatingModeBoost - 1).fill(clock.now));
    for (let i = 0; i < DAILY_LIMIT; i++) ApiQuota.for(device.homey).count(undefined, clock.now);
    await later(timers, 119 * MINUTE);
    expect(sent(device)).toHaveLength(1);
    await later(timers, MINUTE);
    expect(sent(device)).toEqual([setMode('forcedNormal'), setMode('dhwAndHeating')]);
    expect(device.getCapabilityValue(MODE)).toBe('dhwAndHeating');
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
    expect(timers.timers.size).toBe(0);
  });

  test('a mode changed in the meantime is left as it is', async () => {
    const { device, timers } = await boiler();
    await boostsOf(device).boostOperatingMode('forcedNormal', 60);
    device.__values.set(MODE, 'dhw');
    await later(timers, 60 * MINUTE);
    expect(sent(device)).toHaveLength(1);
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
    expect(device.log).toHaveBeenCalledWith('Operating mode was changed in the meantime, leaving it as it is');
  });

  test('a new change while one runs keeps the original mode and extends the end', async () => {
    const { device, timers } = await boiler();
    const start = clock.now;
    await boostsOf(device).boostOperatingMode('forcedNormal', 30);
    // The same mode again right away: nothing is sent, the end moves
    await boostsOf(device).boostOperatingMode('forcedNormal', 40);
    expect(sent(device)).toHaveLength(1);
    expect(device.getStoreValue(STORE_KEY).operatingMode.until).toBe(start + 40 * MINUTE);
    clock.now += 10 * MINUTE;
    await boostsOf(device).boostOperatingMode('forcedReduced', 60);
    expect(device.getStoreValue(STORE_KEY).operatingMode).toEqual({
      previous: 'dhwAndHeating', boosted: 'forcedReduced', until: start + 70 * MINUTE, circuit: '0',
    });
    // A shorter one does not cut the running change short
    await boostsOf(device).boostOperatingMode('forcedReduced', 5);
    expect(device.getStoreValue(STORE_KEY).operatingMode.until).toBe(start + 70 * MINUTE);
    expect(sent(device)).toEqual([setMode('forcedNormal'), setMode('forcedReduced')]);

    await later(timers, 60 * MINUTE);
    expect(sent(device).at(-1)).toEqual(setMode('dhwAndHeating'));
  });

  test('a new change after the mode was changed in the meantime starts from that mode', async () => {
    const { device, timers } = await boiler();
    await boostsOf(device).boostOperatingMode('forcedNormal', 60);
    device.__values.set(MODE, 'dhw');
    await boostsOf(device).boostOperatingMode('forcedNormal', 60);
    expect(device.getStoreValue(STORE_KEY).operatingMode).toMatchObject({ previous: 'dhw', boosted: 'forcedNormal' });
    await later(timers, 60 * MINUTE);
    expect(sent(device)).toEqual([setMode('forcedNormal'), setMode('forcedNormal'), setMode('dhw')]);
  });

  test('a mode the heating circuit does not have is refused before anything is stored or sent', async () => {
    const { device } = await boiler();
    device._operatingModes = [{ id: 'dhw' }, { id: 'dhwAndHeating' }, { id: 'standby' }];
    await expect(boostsOf(device).boostOperatingMode('forcedNormal', 60))
      .rejects.toThrow('Operating mode "forcedNormal" is not supported by this heating circuit.');
    // Nor one the controller does not take
    device._operatingModes = [];
    await expect(boostsOf(device).boostOperatingMode('cooling', 60)).rejects.toThrow(expect.objectContaining({ code: 'parameter_value_not_supported' }));
    expect(sent(device)).toEqual([]);
    expect(boostsOf(device).restores()).toEqual({});
  });

  test('is refused while the mode is unknown; a restore then waits for it', async () => {
    const { device, timers } = await boiler();
    await boostsOf(device).boostOperatingMode('forcedNormal', 60);
    device.__values.set(MODE, null);
    await expect(boostsOf(device).boostOperatingMode('forcedReduced', 60)).rejects.toThrow('No current value from Viessmann yet');
    await later(timers, 60 * MINUTE);
    expect(sent(device)).toHaveLength(1);
    expect(device.getStoreValue(STORE_KEY).operatingMode).toMatchObject({ boosted: 'forcedNormal', attempts: 1 });
    device.__values.set(MODE, 'forcedNormal');
    await later(timers, RETRY_MS);
    expect(sent(device).at(-1)).toEqual(setMode('dhwAndHeating'));
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
  });

  test('at most 12 changes per hour', async () => {
    const { device } = await boiler();
    for (let i = 0; i < WRITE_LIMITS.operatingModeBoost; i++) {
      await boostsOf(device).boostOperatingMode(i % 2 ? 'forcedReduced' : 'forcedNormal', 30);
    }
    await expect(boostsOf(device).boostOperatingMode('dhw', 30)).rejects.toThrow('at most 12 per hour');
  });

  test('after a restart the restore runs at its time', async () => {
    const { device } = await boiler();
    await boostsOf(device).boostOperatingMode('forcedNormal', 60);
    const store = device.getStore();
    boostsOf(device).stop();

    clock.now += 20 * MINUTE;
    const restarted = await boiler();
    restarted.device.__store = { ...restarted.device.__store, ...store };
    restarted.device.__values.set(MODE, 'forcedNormal');
    boostsOf(restarted.device).resume();
    await later(restarted.timers, 39 * MINUTE);
    expect(sent(restarted.device)).toEqual([]);
    await later(restarted.timers, MINUTE);
    expect(sent(restarted.device)).toEqual([setMode('dhwAndHeating')]);
  });

  test('is restored on its own heating circuit before the device changes circuits, and never on another', async () => {
    const { device, timers } = await boiler();
    await boostsOf(device).boostOperatingMode('forcedNormal', 60);
    await boostsOf(device).boostCurveShift(1, 60);
    await boostsOf(device).endCircuitBoosts();
    expect(sent(device).filter(([command]) => command === 'setMode')).toEqual([setMode('forcedNormal'), setMode('dhwAndHeating')]);
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
    expect(timers.timers.size).toBe(0);

    await boostsOf(device).boostOperatingMode('forcedNormal', 60);
    device._heatingCircuitId = '1';
    await later(timers, 60 * MINUTE);
    expect(sent(device).filter(([command]) => command === 'setMode')).toHaveLength(3);
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
    expect(device.log).toHaveBeenCalledWith('The operating mode was changed on another heating circuit, leaving it as it is');
  });

  test('a restore of a mode the circuit no longer has is given up at once, with the device\'s warning', async () => {
    const { device } = await boiler();
    watched(device);
    await boostsOf(device).boostOperatingMode('forcedNormal', 60);
    device._operatingModes = [{ id: 'forcedNormal' }];
    await expect(boostsOf(device).endAll()).rejects.toThrow(expect.objectContaining({ code: 'mode_not_supported' }));
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
    expect(device.setWarning).toHaveBeenCalled();
  });

  test('the Flow card changes the chosen mode, from the device\'s own modes', async () => {
    const { device, timers } = await boiler();
    device.homeyLanguage = () => 'sv';
    device._operatingModes = ['dhw', 'dhwAndHeating', 'forcedNormal', 'forcedReduced', 'standby'].map((id) => ({ id }));
    await device.initializeOperatingModes();
    const mapping = FLOW_ACTIONS.BOOST_OPERATING_MODE;
    const choices = await AUTOCOMPLETE[mapping.kind].choices(device, 'tvingad', mapping);
    expect(choices.map((choice) => choice.id).sort()).toEqual(['forcedNormal', 'forcedReduced']);
    await ACTIONS[mapping.kind]({ device, mode: { id: 'forcedNormal', name: 'Tvingad normal' }, minutes: '90' }, mapping);
    expect(sent(device)).toEqual([setMode('forcedNormal')]);
    await expect(ACTIONS[mapping.kind]({ device, mode: 'forcedNormal', minutes: 90 }, mapping)).rejects.toThrow(en.flow.choose_from_list);
    await later(timers, 90 * MINUTE);
    expect(sent(device).at(-1)).toEqual(setMode('dhwAndHeating'));
  });
});

describe('heating hot water once', () => {
  // A poll with the charge running or not, and temperature 2 as given (the fixture's otherwise)
  const poll = (device, dump, { active, temp2 }) => {
    const response = JSON.parse(JSON.stringify(dump));
    const feature = (path) => response.data.find((item) => item.feature === path);
    feature('heating.dhw.oneTimeCharge').properties.active.value = active;
    if (temp2 !== undefined) feature('heating.dhw.temperature.temp2').properties.value.value = temp2;
    return device.onFeaturesUpdated(response, false);
  };
  const temperature = (value) => ['setTargetTemperature', { temperature: value }];
  const ACTIVATE = ['activate', {}];
  const features = (device) => device.oAuth2Client.executeCommand.mock.calls.map(([request]) => request.feature);

  test('raises temperature 2, starts a charge, and puts temperature 2 back once the charge is seen ended', async () => {
    const { device, dump, timers } = await heatPump();
    expect(device.getCapabilityValue(TARGET_2)).toBe(55);
    await boostsOf(device).heatHotWaterOnce(60);
    expect(sent(device)).toEqual([temperature(60), ACTIVATE]);
    expect(features(device)).toEqual(['heating.dhw.temperature.temp2', 'heating.dhw.oneTimeCharge']);
    expect(device.getCapabilityValue(CHARGE)).toBe('activate');
    expect(device.getStoreValue(STORE_KEY)).toEqual({
      hotWaterOnce: {
        previous: 55, boosted: 60, until: clock.now + HEAT_ONCE_MAX_MINUTES * MINUTE, capability: TARGET_2,
      },
    });

    clock.now += 20 * MINUTE;
    await poll(device, dump, { active: true, temp2: 60 });
    clock.now += 40 * MINUTE;
    await poll(device, dump, { active: false, temp2: 60 });
    await later(timers, AFTER_POLL_MS);
    expect(sent(device)).toEqual([temperature(60), ACTIVATE, temperature(55)]);
    expect(features(device).at(-1)).toBe('heating.dhw.temperature.temp2');
    expect(device.getCapabilityValue(TARGET_2)).toBe(55);
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
    expect(timers.timers.size).toBe(0);
  });

  test('a poll that does not report the charge restores nothing; the charge seen ended does', async () => {
    const { device, dump, timers } = await heatPump();
    const start = clock.now;
    await boostsOf(device).heatHotWaterOnce(60);
    clock.now += 20 * MINUTE;
    await poll(device, dump, { active: true, temp2: 60 });
    clock.now += 20 * MINUTE;
    const missing = JSON.parse(JSON.stringify(dump));
    missing.data = missing.data.filter((item) => item.feature !== 'heating.dhw.oneTimeCharge');
    missing.data.find((item) => item.feature === 'heating.dhw.temperature.temp2').properties.value.value = 60;
    await device.onFeaturesUpdated(missing, false);
    expect(device.getCapabilityValue(CHARGE)).toBeNull();
    await later(timers, AFTER_POLL_MS);
    expect(sent(device)).toEqual([temperature(60), ACTIVATE]);
    expect(device.getCapabilityValue(TARGET_2)).toBe(60);
    expect(device.getStoreValue(STORE_KEY).hotWaterOnce.until).toBe(start + HEAT_ONCE_MAX_MINUTES * MINUTE);
    expect([...timers.timers.values()].map((timer) => timer.at)).toEqual([start + HEAT_ONCE_MAX_MINUTES * MINUTE]);

    clock.now += 20 * MINUTE;
    await poll(device, dump, { active: false, temp2: 60 });
    await later(timers, AFTER_POLL_MS);
    expect(sent(device)).toEqual([temperature(60), ACTIVATE, temperature(55)]);
    expect(device.getCapabilityValue(TARGET_2)).toBe(55);
  });

  test('a poll right after the start that does not show the charge yet restores nothing', async () => {
    const { device, dump, timers } = await heatPump();
    await boostsOf(device).heatHotWaterOnce(60);
    clock.now += 30 * 1000;
    await poll(device, dump, { active: false, temp2: 60 });
    await later(timers, AFTER_POLL_MS);
    expect(sent(device)).toHaveLength(2);
    clock.now += 10 * MINUTE;
    await poll(device, dump, { active: true, temp2: 60 });
    clock.now += 30 * MINUTE;
    await poll(device, dump, { active: false, temp2: 60 });
    await later(timers, AFTER_POLL_MS);
    expect(sent(device).at(-1)).toEqual(temperature(55));
  });

  test('without a charge seen ending, temperature 2 goes back after the longest time', async () => {
    const { device, timers } = await heatPump();
    await boostsOf(device).heatHotWaterOnce(60);
    await later(timers, HEAT_ONCE_MAX_MINUTES * MINUTE - 1);
    expect(sent(device)).toHaveLength(2);
    await later(timers, 1);
    expect(sent(device)).toEqual([temperature(60), ACTIVATE, temperature(55)]);
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
  });

  test('on a device without temperature 2 the hot water target is raised', async () => {
    const { device, timers } = await boiler();
    expect(device.hasCapability(TARGET_2)).toBe(false);
    await boostsOf(device).heatHotWaterOnce(60);
    expect(sent(device)).toEqual([temperature(60), ACTIVATE]);
    expect(features(device)).toEqual(['heating.dhw.temperature.main', 'heating.dhw.oneTimeCharge']);
    expect(device.getStoreValue(STORE_KEY).hotWaterOnce).toMatchObject({ previous: 50, boosted: 60, capability: TARGET });
    await boostsOf(device).endAll();
    expect(sent(device).at(-1)).toEqual(temperature(50));
    expect(timers.timers.size).toBe(0);
  });

  test('a charge that already runs heats to the raised temperature and is not started again', async () => {
    const { device, dump, timers } = await heatPump();
    device.__values.set(CHARGE, 'activate');
    await boostsOf(device).heatHotWaterOnce(60);
    expect(sent(device)).toEqual([temperature(60)]);
    expect(device.log).toHaveBeenCalledWith('A one-time charge already runs; it heats to the raised set point');
    clock.now += 30 * 1000;
    await poll(device, dump, { active: false, temp2: 60 });
    await later(timers, AFTER_POLL_MS);
    expect(sent(device)).toEqual([temperature(60), temperature(55)]);
  });

  test('when the charge is refused after temperature 2 was raised, temperature 2 goes back right away', async () => {
    const { device, timers } = await heatPump();
    device.oAuth2Client.executeCommand
      .mockResolvedValueOnce({ data: { success: true } })
      .mockRejectedValueOnce(refused());
    await expect(boostsOf(device).heatHotWaterOnce(60)).rejects.toThrow('HTTP 400');
    expect(device.log).toHaveBeenCalledWith('The temporary change (hotWaterOnce) was only partly made; restoring it');
    await later(timers, 0);
    expect(sent(device)).toEqual([temperature(60), ACTIVATE, temperature(55)]);
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
  });

  test('a refused raise sends no charge and keeps no restore; a charge that may have started keeps it', async () => {
    const { device, timers } = await heatPump();
    device.oAuth2Client.executeCommand.mockRejectedValueOnce(refused());
    await expect(boostsOf(device).heatHotWaterOnce(60)).rejects.toThrow('HTTP 400');
    expect(sent(device)).toEqual([temperature(60)]);
    expect(device.getStoreValue(STORE_KEY)).toEqual({});

    device.oAuth2Client.executeCommand
      .mockResolvedValueOnce({ data: { success: true } })
      .mockRejectedValueOnce(failedOnItsSide());
    await expect(boostsOf(device).heatHotWaterOnce(60)).rejects.toThrow('Viessmann could not carry out the change right now');
    expect(device.getStoreValue(STORE_KEY).hotWaterOnce).toMatchObject({ previous: 55, boosted: 60 });
    await later(timers, 30 * MINUTE);
    polled(device);
    await later(timers, HEAT_ONCE_MAX_MINUTES * MINUTE);
    expect(sent(device).at(-1)).toEqual(temperature(55));
  });

  test('a second run while one is in effect keeps the temperature from before; a value outside the limits is refused', async () => {
    const { device, timers } = await heatPump();
    await boostsOf(device).heatHotWaterOnce(60);
    await boostsOf(device).heatHotWaterOnce(58);
    // The first charge is shown running: not started again
    expect(sent(device)).toEqual([temperature(60), ACTIVATE, temperature(58)]);
    expect(device.getStoreValue(STORE_KEY).hotWaterOnce).toMatchObject({ previous: 55, boosted: 58 });
    await expect(boostsOf(device).heatHotWaterOnce(65)).rejects.toThrow('The value of temperature is outside the range the heating system accepts.');
    expect(sent(device)).toHaveLength(3);
    await later(timers, HEAT_ONCE_MAX_MINUTES * MINUTE);
    expect(sent(device).at(-1)).toEqual(temperature(55));
  });

  test('a temperature changed in the meantime is left as it is', async () => {
    const { device } = await heatPump();
    await boostsOf(device).heatHotWaterOnce(60);
    device.__values.set(TARGET_2, 50);
    await boostsOf(device).endAll();
    expect(sent(device)).toHaveLength(2);
    expect(device.log).toHaveBeenCalledWith(`${TARGET_2} was changed in the meantime, leaving it as it is`);
  });

  test('after a restart, a charge seen ended puts temperature 2 back', async () => {
    const { device } = await heatPump();
    await boostsOf(device).heatHotWaterOnce(60);
    const store = device.getStore();
    boostsOf(device).stop();

    clock.now += 30 * MINUTE;
    const restarted = await heatPump();
    restarted.device.__store = { ...restarted.device.__store, ...store };
    restarted.device.__values.set(TARGET_2, 60);
    restarted.device.__values.set(CHARGE, 'activate');
    boostsOf(restarted.device).resume();
    await poll(restarted.device, restarted.dump, { active: false, temp2: 60 });
    await later(restarted.timers, AFTER_POLL_MS);
    expect(sent(restarted.device)).toEqual([temperature(55)]);
    expect(restarted.device.getStoreValue(STORE_KEY)).toEqual({});
  });

  test('the Flow card, and at most 12 per hour', async () => {
    const { device } = await heatPump();
    const mapping = FLOW_ACTIONS.HEAT_HOT_WATER_ONCE;
    await ACTIONS[mapping.kind]({ device, temperature: '60' }, mapping);
    expect(sent(device)).toEqual([temperature(60), ACTIVATE]);
    for (let i = 1; i < WRITE_LIMITS.hotWaterOnce; i++) await boostsOf(device).heatHotWaterOnce(i % 2 ? 59 : 60);
    await expect(boostsOf(device).heatHotWaterOnce(57)).rejects.toThrow('at most 12 per hour');
  });
});

describe('heating hot water once and the hot water boost on the same target (no temperature 2)', () => {
  const temperature = (value) => ['setTargetTemperature', { temperature: value }];
  // A boiler poll with the charge running or not and the hot water target as given
  const poll = (device, dump, { active, target }) => {
    const response = JSON.parse(JSON.stringify(dump));
    const feature = (path) => response.data.find((item) => item.feature === path);
    feature('heating.dhw.oneTimeCharge').properties.active.value = active;
    feature('heating.dhw.temperature.main').properties.value.value = target;
    return device.onFeaturesUpdated(response, false);
  };
  // Homey restarts: a new device object with the same store, showing `values`
  const restart = async (device, values) => {
    const store = device.getStore();
    boostsOf(device).stop();
    const restarted = await boiler();
    restarted.device.__store = { ...restarted.device.__store, ...store };
    for (const [name, value] of Object.entries(values)) restarted.device.__values.set(name, value);
    boostsOf(restarted.device).resume();
    return restarted;
  };

  test('heating once after a boost takes over its restore and puts back the target from before both', async () => {
    const { device } = await boiler();
    expect(device.getCapabilityValue(TARGET)).toBe(50);
    await boostsOf(device).boostHotWater(55, 180);
    clock.now += 10 * MINUTE;
    const { device: restarted, dump, timers } = await restart(device, { [TARGET]: 55 });

    await boostsOf(restarted).heatHotWaterOnce(60);
    expect(sent(restarted)).toEqual([temperature(60), ['activate', {}]]);
    expect(restarted.getStoreValue(STORE_KEY)).toEqual({
      hotWaterOnce: {
        previous: 50, boosted: 60, until: clock.now + HEAT_ONCE_MAX_MINUTES * MINUTE, capability: TARGET,
      },
    });
    expect(restarted.log).toHaveBeenCalledWith('The temporary change (hotWaterOnce) takes over the restore of hotWater');
    expect(timers.timers.size).toBe(1);

    clock.now += 20 * MINUTE;
    await poll(restarted, dump, { active: true, target: 60 });
    clock.now += 40 * MINUTE;
    await poll(restarted, dump, { active: false, target: 60 });
    await later(timers, AFTER_POLL_MS);
    expect(sent(restarted).at(-1)).toEqual(temperature(50));
    expect(restarted.getCapabilityValue(TARGET)).toBe(50);
    expect(restarted.getStoreValue(STORE_KEY)).toEqual({});
    expect(timers.timers.size).toBe(0);
    // The boost's own end comes and goes without a write
    await later(timers, 3 * 60 * MINUTE);
    expect(sent(restarted)).toHaveLength(3);
  });

  test('a boost after heating once takes over its restore and puts back the target from before both', async () => {
    const { device } = await boiler();
    await boostsOf(device).heatHotWaterOnce(60);
    clock.now += 10 * MINUTE;
    const { device: restarted, dump, timers } = await restart(device, { [TARGET]: 60, [CHARGE]: 'activate' });

    await boostsOf(restarted).boostHotWater(55, 30);
    expect(sent(restarted)).toEqual([temperature(55)]);
    expect(restarted.getStoreValue(STORE_KEY)).toEqual({ hotWater: { previous: 50, boosted: 55, until: clock.now + 30 * MINUTE } });
    expect(timers.timers.size).toBe(1);

    // The charge ends: nothing left that heating once would restore
    clock.now += 10 * MINUTE;
    await poll(restarted, dump, { active: false, target: 55 });
    await later(timers, AFTER_POLL_MS);
    expect(sent(restarted)).toHaveLength(1);
    await later(timers, 20 * MINUTE);
    expect(sent(restarted)).toEqual([temperature(55), temperature(50)]);
    expect(restarted.getCapabilityValue(TARGET)).toBe(50);
    expect(restarted.getStoreValue(STORE_KEY)).toEqual({});
  });

  test('a target changed in the meantime is not taken over and is left as it is', async () => {
    const { device } = await boiler();
    await boostsOf(device).boostHotWater(55, 60);
    device.__values.set(TARGET, 52);
    await boostsOf(device).heatHotWaterOnce(60);
    expect(Object.keys(device.getStoreValue(STORE_KEY)).sort()).toEqual(['hotWater', 'hotWaterOnce']);
    expect(device.getStoreValue(STORE_KEY).hotWaterOnce.previous).toBe(52);
    await boostsOf(device).endAll();
    expect(device.getCapabilityValue(TARGET)).toBe(52);
    expect(device.log).toHaveBeenCalledWith('Hot water target was changed in the meantime, leaving it as it is');
  });

  test('a take-over that is refused puts the other restore back as it was', async () => {
    const { device, timers } = await boiler();
    const start = clock.now;
    await boostsOf(device).boostHotWater(55, 60);
    device.oAuth2Client.executeCommand.mockRejectedValueOnce(refused());
    await expect(boostsOf(device).heatHotWaterOnce(60)).rejects.toThrow('HTTP 400');
    expect(device.getStoreValue(STORE_KEY)).toEqual({ hotWater: { previous: 50, boosted: 55, until: start + 60 * MINUTE } });
    expect([...timers.timers.values()].map((timer) => timer.at)).toEqual([start + 60 * MINUTE]);
    await later(timers, 60 * MINUTE);
    expect(sent(device).at(-1)).toEqual(temperature(50));
  });

  test('a take-over only partly made goes back to the boosted target, which the boost restores at its time', async () => {
    const { device, timers } = await boiler();
    await boostsOf(device).boostHotWater(55, 60);
    device.oAuth2Client.executeCommand
      .mockResolvedValueOnce({ data: { success: true } })
      .mockRejectedValueOnce(refused());
    await expect(boostsOf(device).heatHotWaterOnce(60)).rejects.toThrow('HTTP 400');
    await later(timers, 0);
    expect(sent(device)).toEqual([temperature(55), temperature(60), ['activate', {}], temperature(55)]);
    expect(device.getStoreValue(STORE_KEY)).toEqual({ hotWater: expect.objectContaining({ previous: 50, boosted: 55 }) });
    await later(timers, 60 * MINUTE);
    expect(sent(device).at(-1)).toEqual(temperature(50));
    expect(device.getCapabilityValue(TARGET)).toBe(50);
  });

  test('a take-over that may have taken effect keeps both restores; the boost restores its value when the write did not take', async () => {
    const { device, timers } = await boiler();
    const start = clock.now;
    await boostsOf(device).boostHotWater(55, 60);
    device.oAuth2Client.executeCommand.mockRejectedValueOnce(failedOnItsSide());
    await expect(boostsOf(device).heatHotWaterOnce(60)).rejects.toThrow('Viessmann could not carry out the change right now');
    expect(device.getStoreValue(STORE_KEY)).toEqual({
      hotWater: {
        previous: 50, boosted: 55, until: start + 60 * MINUTE, uncertainAt: start,
      },
      hotWaterOnce: {
        previous: 50, boosted: 60, until: start + HEAT_ONCE_MAX_MINUTES * MINUTE, capability: TARGET, uncertainAt: start,
      },
    });
    expect(device.log).toHaveBeenCalledWith('The restore of hotWater stays scheduled too');
    expect(device.getCapabilityValue(TARGET)).toBe(55);
    // The next poll shows that the raise did not take effect
    clock.now += 5 * MINUTE;
    polled(device);
    await later(timers, 55 * MINUTE);
    expect(sent(device).at(-1)).toEqual(temperature(50));
    expect(device.getCapabilityValue(TARGET)).toBe(50);
    await later(timers, HEAT_ONCE_MAX_MINUTES * MINUTE);
    expect(sent(device)).toHaveLength(3);
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
  });

  test('a take-over that may have taken effect and did is restored by the change that took', async () => {
    const { device, timers } = await boiler();
    await boostsOf(device).boostHotWater(55, 60);
    device.oAuth2Client.executeCommand.mockRejectedValueOnce(failedOnItsSide());
    await expect(boostsOf(device).heatHotWaterOnce(60)).rejects.toThrow('Viessmann could not carry out the change right now');
    // The next poll shows that the raise took effect
    clock.now += 5 * MINUTE;
    device.__values.set(TARGET, 60);
    polled(device);
    await later(timers, 55 * MINUTE);
    expect(sent(device)).toHaveLength(2);
    expect(device.log).toHaveBeenCalledWith('Hot water target was changed in the meantime, leaving it as it is');
    await later(timers, HEAT_ONCE_MAX_MINUTES * MINUTE);
    expect(sent(device).at(-1)).toEqual(temperature(50));
    expect(device.getCapabilityValue(TARGET)).toBe(50);
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
  });

  test('a boost taking over heating once that may have taken effect leaves heating once to restore its value', async () => {
    const { device, timers } = await boiler();
    await boostsOf(device).heatHotWaterOnce(60);
    device.oAuth2Client.executeCommand.mockRejectedValueOnce(failedOnItsSide());
    await expect(boostsOf(device).boostHotWater(55, 30)).rejects.toThrow('Viessmann could not carry out the change right now');
    expect(Object.keys(device.getStoreValue(STORE_KEY)).sort()).toEqual(['hotWater', 'hotWaterOnce']);
    expect(device.getCapabilityValue(TARGET)).toBe(60);
    clock.now += 5 * MINUTE;
    polled(device);
    await later(timers, 25 * MINUTE);
    expect(device.getCapabilityValue(TARGET)).toBe(60);
    await later(timers, HEAT_ONCE_MAX_MINUTES * MINUTE);
    expect(sent(device).at(-1)).toEqual(temperature(50));
    expect(device.getCapabilityValue(TARGET)).toBe(50);
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
  });

  test('a take-over whose raise went through keeps the take-over when the charge may have taken effect', async () => {
    const { device, timers } = await boiler();
    await boostsOf(device).boostHotWater(55, 60);
    device.oAuth2Client.executeCommand
      .mockResolvedValueOnce({ data: { success: true } })
      .mockRejectedValueOnce(failedOnItsSide());
    await expect(boostsOf(device).heatHotWaterOnce(60)).rejects.toThrow('Viessmann could not carry out the change right now');
    expect(Object.keys(device.getStoreValue(STORE_KEY))).toEqual(['hotWaterOnce']);
    expect(device.getCapabilityValue(TARGET)).toBe(60);
    clock.now += 5 * MINUTE;
    polled(device);
    await later(timers, HEAT_ONCE_MAX_MINUTES * MINUTE);
    expect(sent(device).at(-1)).toEqual(temperature(50));
  });

  test('with temperature 2 the two never take over from each other', async () => {
    const { device } = await heatPump();
    await boostsOf(device).boostHotWater(50, 60);
    await boostsOf(device).heatHotWaterOnce(60);
    expect(device.getStoreValue(STORE_KEY)).toMatchObject({
      hotWater: { previous: 45, boosted: 50 },
      hotWaterOnce: { previous: 55, boosted: 60, capability: TARGET_2 },
    });
    await boostsOf(device).endAll();
    expect([device.getCapabilityValue(TARGET), device.getCapabilityValue(TARGET_2)]).toEqual([45, 55]);
  });
});

describe('a restore after a change that may have taken effect (no clear answer)', () => {
  // A poll that shows the features' properties as given: { path: { property: value } }
  const pollWith = (device, dump, values) => {
    const response = JSON.parse(JSON.stringify(dump));
    for (const [path, properties] of Object.entries(values)) {
      const feature = response.data.find((item) => item.feature === path);
      for (const [name, value] of Object.entries(properties)) feature.properties[name].value = value;
    }
    return device.onFeaturesUpdated(response, false);
  };
  const HOT_WATER = 'heating.dhw.temperature.main';
  const WAITING = (kind) => `Waiting for a poll to show whether the temporary change (${kind}) took effect before restoring it`;

  test('a hot water boost that took effect without an answer waits for a poll at its time, then restores', async () => {
    const { device, dump, timers } = await heatPump();
    device.oAuth2Client.executeCommand.mockRejectedValueOnce(failedOnItsSide());
    await expect(boostsOf(device).boostHotWater(55, 5)).rejects.toThrow('Viessmann could not carry out the change right now');
    expect(device.getCapabilityValue(TARGET)).toBe(45);
    // A poll right after the change may not show it yet, and counts for nothing
    clock.now += 30 * 1000;
    await pollWith(device, dump, { [HOT_WATER]: { value: 45 } });
    await later(timers, 4.5 * MINUTE);
    expect(sent(device)).toHaveLength(1);
    expect(device.getStoreValue(STORE_KEY).hotWater).toMatchObject({ previous: 45, boosted: 55 });
    expect(device.log).toHaveBeenCalledWith(WAITING('hotWater'));
    // The next poll shows that it took effect: restored right after it
    clock.now += 5 * MINUTE;
    await pollWith(device, dump, { [HOT_WATER]: { value: 55 } });
    await later(timers, POLL_WAIT_MS);
    expect(sent(device).at(-1)).toEqual(['setTargetTemperature', { temperature: 45 }]);
    expect(device.getCapabilityValue(TARGET)).toBe(45);
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
    expect(timers.timers.size).toBe(0);
  });

  test('a curve shift that took effect without an answer is restored once a poll shows it', async () => {
    const { device, dump, timers } = await heatPump();
    device.oAuth2Client.executeCommand.mockRejectedValueOnce(failedOnItsSide());
    await expect(boostsOf(device).boostCurveShift(3, 5)).rejects.toThrow();
    expect(device.getCapabilityValue(SHIFT)).toBe(-8);
    await later(timers, 5 * MINUTE);
    expect(device.getStoreValue(STORE_KEY).curveShift).toMatchObject({ previous: -8, boosted: -5 });
    clock.now += 5 * MINUTE;
    await pollWith(device, dump, { 'heating.circuits.0.heating.curve': { shift: -5 } });
    await later(timers, POLL_WAIT_MS);
    expect(sent(device).at(-1)).toEqual(['setCurve', { slope: 0.9, shift: -8 }]);
    expect(device.getCapabilityValue(SHIFT)).toBe(-8);
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
  });

  test('an operating mode that took effect without an answer is restored once a poll shows it', async () => {
    const { device, dump, timers } = await boiler();
    device.oAuth2Client.executeCommand.mockRejectedValueOnce(failedOnItsSide());
    await expect(boostsOf(device).boostOperatingMode('forcedNormal', 5)).rejects.toThrow();
    expect(device.getCapabilityValue(MODE)).toBe('dhwAndHeating');
    await later(timers, 5 * MINUTE);
    expect(device.getStoreValue(STORE_KEY).operatingMode).toMatchObject({ previous: 'dhwAndHeating', boosted: 'forcedNormal' });
    clock.now += 5 * MINUTE;
    await pollWith(device, dump, { 'heating.circuits.0.operating.modes.active': { value: 'forcedNormal' } });
    await later(timers, POLL_WAIT_MS);
    expect(sent(device).at(-1)).toEqual(['setMode', { mode: 'dhwAndHeating' }]);
    expect(device.getCapabilityValue(MODE)).toBe('dhwAndHeating');
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
  });

  test('a short boost taking over heating once that took effect without an answer restores the target from before both', async () => {
    const { device, dump, timers } = await boiler();
    await boostsOf(device).heatHotWaterOnce(60);
    clock.now += 10 * MINUTE;
    device.oAuth2Client.executeCommand.mockRejectedValueOnce(failedOnItsSide());
    await expect(boostsOf(device).boostHotWater(55, 5)).rejects.toThrow();
    // A failed write is not shown: the target still shows heating once's value at the boost's end
    expect(device.getCapabilityValue(TARGET)).toBe(60);
    await later(timers, 5 * MINUTE);
    expect(Object.keys(device.getStoreValue(STORE_KEY)).sort()).toEqual(['hotWater', 'hotWaterOnce']);
    clock.now += 5 * MINUTE;
    await pollWith(device, dump, { [HOT_WATER]: { value: 55 }, 'heating.dhw.oneTimeCharge': { active: true } });
    await later(timers, POLL_WAIT_MS);
    expect(sent(device).at(-1)).toEqual(['setTargetTemperature', { temperature: 50 }]);
    // The charge ends: heating once finds the target changed and leaves it
    clock.now += 30 * MINUTE;
    await pollWith(device, dump, { [HOT_WATER]: { value: 50 }, 'heating.dhw.oneTimeCharge': { active: false } });
    await later(timers, AFTER_POLL_MS);
    expect(device.getCapabilityValue(TARGET)).toBe(50);
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
    expect(timers.timers.size).toBe(0);
  });

  test('without any poll the restore goes by the value shown after a day, and says so', async () => {
    const { device, timers } = await heatPump();
    const start = clock.now;
    device.oAuth2Client.executeCommand.mockRejectedValueOnce(failedOnItsSide());
    await expect(boostsOf(device).boostHotWater(55, 5)).rejects.toThrow();
    await later(timers, 5 * MINUTE);
    await later(timers, 60 * MINUTE);
    expect(device.getStoreValue(STORE_KEY).hotWater).toBeDefined();
    expect(device.log.mock.calls.filter(([line]) => line === WAITING('hotWater'))).toHaveLength(1);
    clock.now = start + GIVE_UP_MS;
    await timers.run();
    expect(device.log).toHaveBeenCalledWith('No poll has shown whether the temporary change (hotWater) took effect; restoring by the value shown');
    expect(device.log).toHaveBeenCalledWith('Hot water target was changed in the meantime, leaving it as it is');
    expect(sent(device)).toHaveLength(1);
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
    expect(timers.timers.size).toBe(0);
  });
});

describe('a program switch that stopped halfway', () => {
  const PROGRAM = 'thermostat_mode.heatingProgram';
  const COMFORT = 'heating.circuits.0.operating.programs.comfort';
  const ECO = 'heating.circuits.0.operating.programs.eco';
  const paths = (device) => device.oAuth2Client.executeCommand.mock.calls.map(([request]) => [request.feature, request.command]);
  // Comfort → eco: comfort is ended, then eco fails to start
  async function stoppedHalfway(error) {
    const { device, timers, dump } = await heatPump();
    // The command metadata of every feature, as read when the device was added
    device._commands = featureMapper.updatedCommands(dump, device._commands);
    watched(device);
    device.__values.set(PROGRAM, 'comfort');
    device.oAuth2Client.executeCommand.mockResolvedValueOnce({ data: { success: true } }).mockRejectedValueOnce(error);
    await expect(device.writeCapability(PROGRAM, 'eco')).rejects.toMatchObject({ code: 'command_partly_done' });
    return { device, timers };
  }
  // A poll shows the program a minute later
  async function pollShows(device, timers, program) {
    device.__values.set(PROGRAM, program);
    clock.now += MINUTE;
    polled(device);
    await later(timers, POLL_WAIT_MS);
  }

  test('shows the program as unknown and finishes the switch once a poll shows the device between programs', async () => {
    const { device, timers } = await stoppedHalfway(failedOnItsSide());
    expect(device.getCapabilityValue(PROGRAM)).toBeNull();
    expect(device.getStoreValue(STORE_KEY)).toEqual({
      programSwitch: {
        previous: 'comfort', boosted: 'eco', until: clock.now, uncertainAt: clock.now, circuit: '0', finish: true,
      },
    });
    // Nothing is sent before a poll shows where the device is
    await later(timers, 0);
    expect(paths(device)).toHaveLength(2);

    await pollShows(device, timers, 'normal');
    expect(paths(device)).toEqual([[COMFORT, 'deactivate'], [ECO, 'activate'], [ECO, 'activate']]);
    expect(device.getCapabilityValue(PROGRAM)).toBe('eco');
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
    expect(device.log).toHaveBeenCalledWith('Finishing the program switch to eco');
  });

  test('brings the previous program back when Viessmann refused the second step', async () => {
    const { device, timers } = await stoppedHalfway(refused());
    expect(device.getStoreValue(STORE_KEY).programSwitch.finish).toBe(false);
    await pollShows(device, timers, 'reduced');
    expect(paths(device)).toEqual([[COMFORT, 'deactivate'], [ECO, 'activate'], [COMFORT, 'activate']]);
    expect(device.getCapabilityValue(PROGRAM)).toBe('comfort');
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
  });

  test('a program shown by then is left as it is: the switch took effect, or someone chose one', async () => {
    const { device, timers } = await stoppedHalfway(failedOnItsSide());
    await pollShows(device, timers, 'eco');
    expect(paths(device)).toHaveLength(2);
    expect(device.log).toHaveBeenCalledWith('The program switch took effect after all');
    expect(device.getStoreValue(STORE_KEY)).toEqual({});

    const other = await stoppedHalfway(failedOnItsSide());
    await pollShows(other.device, other.timers, 'comfort');
    expect(paths(other.device)).toHaveLength(2);
    expect(other.device.log).toHaveBeenCalledWith('The program was changed in the meantime, leaving it as it is');
  });

  describe('while another program runs by then (holiday, standby, ...)', () => {
    // What the device lets the app switch on now, as the poll that shows the program says
    const canSwitchOn = (device, comfort, eco) => {
      for (const [path, isExecutable] of [[COMFORT, comfort], [ECO, eco]]) {
        device._commands[path] = { ...device._commands[path], activate: { ...device._commands[path].activate, isExecutable } };
      }
    };

    test.each(['holiday', 'holidayAtHome', 'standby', 'other'])('%s: a program that cannot be switched on is given up at once, and told', async (program) => {
      const { device, timers } = await stoppedHalfway(failedOnItsSide());
      canSwitchOn(device, true, false);
      await pollShows(device, timers, program);
      expect(paths(device)).toHaveLength(2);
      expect(device.getStoreValue(STORE_KEY)).toEqual({});
      expect(notified(device)).toEqual([expect.stringContaining('did not take the change')]);
      // Not tried again
      await later(timers, GIVE_UP_MS);
      expect(paths(device)).toHaveLength(2);
      expect(notified(device)).toHaveLength(1);
      expect(timers.timers.size).toBe(0);
    });

    test('one that can be switched on is switched on, once', async () => {
      const { device, timers } = await stoppedHalfway(refused());
      canSwitchOn(device, true, false);
      await pollShows(device, timers, 'holiday');
      expect(paths(device)).toEqual([[COMFORT, 'deactivate'], [ECO, 'activate'], [COMFORT, 'activate']]);
      expect(device.getCapabilityValue(PROGRAM)).toBe('comfort');
      await later(timers, GIVE_UP_MS);
      expect(paths(device)).toHaveLength(3);
      expect(device.getStoreValue(STORE_KEY)).toEqual({});
    });
  });

  test('a retry before the next poll sends only the step that is missing', async () => {
    const { device } = await stoppedHalfway(failedOnItsSide());
    await device.writeCapability(PROGRAM, 'eco');
    expect(paths(device)).toEqual([[COMFORT, 'deactivate'], [ECO, 'activate'], [ECO, 'activate']]);
  });

  test('the follow-up is not refused by the account\'s allowance for writes', async () => {
    const { device, timers } = await stoppedHalfway(failedOnItsSide());
    const window = ApiQuota.for(device.homey).writeWindow(device.getStoreValue('OAuth2SessionId'), () => clock.now);
    for (let i = 0; i < 40; i++) window.take();
    expect(window.waitTime()).toBeGreaterThan(0);
    await pollShows(device, timers, 'normal');
    expect(paths(device)).toEqual([[COMFORT, 'deactivate'], [ECO, 'activate'], [ECO, 'activate']]);
  });

  test('a follow-up that is refused is given up and told as a change the heating system did not take', async () => {
    const { device, timers } = await stoppedHalfway(failedOnItsSide());
    device.oAuth2Client.executeCommand.mockRejectedValueOnce(refused());
    await pollShows(device, timers, 'normal');
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
    expect(notified(device)).toEqual([expect.stringContaining('did not take the change')]);
  });

  test('survives a restart, and is left alone on another heating circuit', async () => {
    const { device, timers } = await stoppedHalfway(failedOnItsSide());
    boostsOf(device).stop();
    device._heatingCircuitId = 1;
    boostsOf(device).resume();
    await pollShows(device, timers, 'normal');
    await later(timers, STARTUP_DELAY_MS);
    expect(paths(device)).toHaveLength(2);
    expect(device.log).toHaveBeenCalledWith('The program switch was made on another heating circuit, leaving it as it is');
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
  });

  test('only a program switch is followed up', async () => {
    const { device } = await heatPump();
    await boostsOf(device).partlyWritten('target_temperature.hotWater', 45, 50, new Error('x'));
    await boostsOf(device).partlyWritten(PROGRAM, null, 'eco', new Error('x'));
    expect(device.getStoreValue(STORE_KEY) ?? {}).toEqual({});
  });
});

describe('ending boosts', () => {
  test('restores everything right away', async () => {
    const { device, timers } = await heatPump();
    await boostsOf(device).boostHotWater(55, 30);
    await boostsOf(device).boostCurveShift(2, 30);
    await boostsOf(device).endAll();
    expect(sent(device).slice(2)).toEqual([
      ['setTargetTemperature', { temperature: 45 }],
      ['setCurve', { slope: 0.9, shift: -8 }],
    ]);
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
    expect(timers.timers.size).toBe(0);
  });

  test('tries every restore and reports the first failure; the failed one is retried later', async () => {
    const { device, timers } = await heatPump();
    await boostsOf(device).boostHotWater(55, 30);
    await boostsOf(device).boostCurveShift(2, 30);
    device.oAuth2Client.executeCommand.mockRejectedValueOnce(new Error('HTTP 503'));
    await expect(boostsOf(device).endAll()).rejects.toThrow('HTTP 503');
    expect(Object.keys(device.getStoreValue(STORE_KEY))).toEqual(['hotWater']);
    expect([...timers.timers.values()].map((timer) => timer.at)).toEqual([clock.now + RETRY_MS]);
  });

  test('also restores the operating mode', async () => {
    const { device } = await boiler();
    await boostsOf(device).boostOperatingMode('forcedNormal', 30);
    await boostsOf(device).endAll();
    expect(sent(device)).toEqual([['setMode', { mode: 'forcedNormal' }], ['setMode', { mode: 'dhwAndHeating' }]]);
    expect(device.getStoreValue(STORE_KEY)).toEqual({});
  });

  test('with nothing running, nothing happens', async () => {
    const { device } = await heatPump();
    await expect(boostsOf(device).endAll()).resolves.toBeUndefined();
    expect(sent(device)).toEqual([]);
  });
});

test('a controller reads an odd store as no restores', () => {
  const controller = new BoostController({ getStoreValue: () => 'garbage' });
  expect(controller.restores()).toEqual({});
});
