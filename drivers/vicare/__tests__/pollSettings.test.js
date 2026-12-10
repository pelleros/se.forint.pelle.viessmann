/* eslint-env jest */

'use strict';

// The device settings "Update interval" and "Event log": the poll interval they give, the API
// calls a day per Viessmann login they plan (a choice over Viessmann's limit is refused), and the
// event log with its Flow triggers.

// eslint-disable-next-line global-require
jest.mock('homey-oauth2app', () => require('../../../test/helpers/fakeHomeyOAuth2App'));

const ViessmannDriver = require('../driver');
const ViessmannDevice = require('../device');
const { PATHS } = require('../config');

const MINUTE = 60 * 1000;
const NOW = Date.parse('2026-11-26T11:00:00Z');

function createDriver() {
  const driver = new ViessmannDriver();
  const devices = [];
  driver.getDevices = jest.fn(() => devices);
  const cards = new Map();
  driver.homey.flow = {
    getDeviceTriggerCard: jest.fn((id) => {
      const card = {
        trigger: jest.fn(async () => {}),
        registerRunListener: jest.fn((listener) => {
          card.listener = listener;
        }),
      };
      cards.set(id, card);
      return card;
    }),
    getConditionCard: jest.fn(() => ({ registerRunListener: jest.fn() })),
    getActionCard: jest.fn(() => ({ registerRunListener: jest.fn() })),
  };
  return { driver, devices, cards };
}

function createDevice(driver, { session = 'session-1', settings = {} } = {}) {
  const device = new ViessmannDevice();
  device.driver = driver;
  device.homey = {
    __: (key) => key,
    setTimeout: jest.fn((fn, ms) => ({ fn, ms })),
    clearTimeout: jest.fn(),
    clock: { getTimezone: () => 'UTC' },
  };
  device.__store = {
    installationId: 1, gatewaySerial: 'gw', deviceId: '0', OAuth2SessionId: session, knownMessages: { faults: [], logbook: null, events: null },
  };
  device.__settings = {
    heatingCircuit: 'auto', pollInterval: 'auto', eventLog: 'off', ...settings,
  };
  device._installationId = 1;
  device._gatewaySerial = 'gw';
  device._deviceId = '0';
  device._features = [PATHS.HOT_WATER_TEMP];
  device._roles = [];
  device.oAuth2Client = { getEventsHistory: jest.fn(async () => ({ data: [] })) };
  return device;
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(NOW);
});

afterEach(() => {
  jest.useRealTimers();
});

describe('update interval', () => {
  test('automatic shares 2 minutes per device; a chosen interval is used as it is', () => {
    const { driver, devices } = createDriver();
    const auto = createDevice(driver);
    const fixed = createDevice(driver, { settings: { pollInterval: '10' } });
    devices.push(auto, fixed);
    expect(driver._calculatePollInterval(auto)).toBe(4 * MINUTE);
    expect(driver._calculatePollInterval(fixed)).toBe(10 * MINUTE);
    // Devices without the setting (older code paths) keep the automatic interval
    expect(driver._calculatePollInterval({})).toBe(4 * MINUTE);
  });

  test('planned calls a day count the devices of the same login, with polls and event log reads', () => {
    const { driver, devices } = createDriver();
    const a = createDevice(driver, { settings: { pollInterval: '5', eventLog: '30' } });
    const b = createDevice(driver);
    const other = createDevice(driver, { session: 'session-2', settings: { pollInterval: '2' } });
    devices.push(a, b, other);
    // a: 288 + 48; b: automatic, 6 minutes with three devices = 240
    expect(driver.plannedCallsPerDay('session-1')).toBe(288 + 48 + 240);
    expect(driver.plannedCallsPerDay('session-1', { device: b, settings: { pollInterval: '2', eventLog: '15' } })).toBe(288 + 48 + 720 + 96);
  });

  test('a choice over Viessmann\'s daily limit is refused before anything changes', async () => {
    const { driver, devices } = createDriver();
    const a = createDevice(driver, { settings: { pollInterval: '2' } });
    const b = createDevice(driver);
    devices.push(a, b);
    driver._startPolling = jest.fn(async () => {});

    await expect(b.onSettings({ newSettings: { ...b.__settings, pollInterval: '2' }, changedKeys: ['pollInterval'] }))
      .rejects.toThrow('this Viessmann account would need about 1440 API calls a day');
    expect(driver._startPolling).not.toHaveBeenCalled();
    expect(b.getPollSetting('pollInterval')).toBe('auto');

    await b.onSettings({ newSettings: { ...b.__settings, pollInterval: '5' }, changedKeys: ['pollInterval'] });
    expect(b.getPollSetting('pollInterval')).toBe('5');
    expect(driver._startPolling).toHaveBeenCalledWith(b, b.getPollingKey());
    expect(driver._calculatePollInterval(b)).toBe(5 * MINUTE);
  });
});

describe('an account already over the plan (devices added since)', () => {
  // A on 2 minutes with the event log every 15 (816 a day), B on 3 minutes (480), C automatic:
  // 240 with three devices, together 1,536
  function overPlan() {
    const { driver, devices } = createDriver();
    const a = createDevice(driver, { settings: { pollInterval: '2', eventLog: '15' } });
    const b = createDevice(driver, { settings: { pollInterval: '3' } });
    const c = createDevice(driver);
    devices.push(a, b, c);
    driver._startPolling = jest.fn(async () => {});
    expect(driver.plannedCallsPerDay('session-1')).toBe(1536);
    return {
      driver, a, b, c,
    };
  }

  test('a change that plans fewer calls is taken, also while still over the plan', async () => {
    const { a } = overPlan();
    await a.onSettings({ newSettings: { ...a.__settings, eventLog: 'off' }, changedKeys: ['eventLog'] });
    expect(a.getPollSetting('eventLog')).toBe('off');
  });

  test('a change that plans more is still refused', async () => {
    const { b } = overPlan();
    await expect(b.onSettings({ newSettings: { ...b.__settings, pollInterval: '2' }, changedKeys: ['pollInterval'] }))
      .rejects.toThrow('API calls a day');
    expect(b.getPollSetting('pollInterval')).toBe('3');
  });

  test('adding a device tells the user when the account now plans too many calls', async () => {
    const { c } = overPlan();
    c.homey.notifications = { createNotification: jest.fn(async () => {}) };
    c.getName = () => 'Heat pump';
    await c.onOAuth2Added();
    expect(c.homey.notifications.createNotification).toHaveBeenCalledWith({ excerpt: expect.stringContaining('Heat pump') });
    expect(c.homey.notifications.createNotification.mock.calls[0][0].excerpt).toMatch(/1536.*1400/);
  });

  test('adding a device within the plan says nothing', async () => {
    const { driver, devices } = createDriver();
    const only = createDevice(driver);
    devices.push(only);
    only.homey.notifications = { createNotification: jest.fn(async () => {}) };
    await only.onOAuth2Added();
    expect(only.homey.notifications.createNotification).not.toHaveBeenCalled();
  });
});

describe('event log', () => {
  const event = (minutesAgo, errorCode, extra = {}) => ({
    eventType: 'device-error',
    eventTimestamp: new Date(NOW - minutesAgo * MINUTE).toISOString(),
    body: {
      errorCode, errorDescription: `Text of ${errorCode}`, active: true, deviceId: '0', ...extra,
    },
  });

  async function deviceWithEventLog(minutes = '30') {
    const { driver, devices, cards } = createDriver();
    await driver._registerTriggerCards();
    const device = createDevice(driver, { settings: { eventLog: minutes } });
    devices.push(device);
    return { device, cards };
  }

  test('is off by default: nothing is read', async () => {
    const { driver } = createDriver();
    const device = createDevice(driver);
    device.getMonitor().scheduleEventLog();
    expect(device.homey.setTimeout).not.toHaveBeenCalled();
  });

  test('turned on, it starts from now and triggers new events of this device once', async () => {
    const { device, cards } = await deviceWithEventLog();
    device.getMonitor().scheduleEventLog();
    expect(device.homey.setTimeout).toHaveBeenCalledWith(expect.any(Function), 30 * MINUTE);
    expect(device.getStoreValue('knownMessages').events).toEqual({ at: NOW, keys: [] });

    jest.setSystemTime(NOW + 30 * MINUTE);
    device.oAuth2Client.getEventsHistory.mockResolvedValueOnce({
      data: [event(-10, 'F.160'), event(-20, 'S.123', { active: false }), event(-15, 'F.1', { deviceId: 'RoomControl-1' }), event(5, 'old')],
    });
    await device.getMonitor().readEventLog();

    expect(device.oAuth2Client.getEventsHistory).toHaveBeenCalledWith({ installationId: 1, gatewaySerial: 'gw', start: new Date(NOW).toISOString() });
    expect(cards.get('event-logged').trigger.mock.calls.map(([, tokens]) => tokens)).toEqual([
      {
        code: 'F.160', description: 'Text of F.160', type: 'device-error', active: true,
      },
      {
        code: 'S.123', description: 'Text of S.123', type: 'device-error', active: false,
      },
    ]);
    expect(cards.get('event-code-logged').trigger).toHaveBeenCalledWith(device, { description: 'Text of F.160', type: 'device-error', active: true }, { code: 'F.160' });

    // The same events again: nothing new
    device.oAuth2Client.getEventsHistory.mockResolvedValueOnce({ data: [event(-10, 'F.160'), event(-20, 'S.123', { active: false })] });
    await device.getMonitor().readEventLog();
    expect(cards.get('event-logged').trigger).toHaveBeenCalledTimes(2);
  });

  test('the code card fires only for its code', async () => {
    const { cards } = await deviceWithEventLog();
    const { listener } = cards.get('event-code-logged');
    await expect(listener({ code: ' f.160 ' }, { code: 'F.160' })).resolves.toBe(true);
    await expect(listener({ code: 'F.16' }, { code: 'F.160' })).resolves.toBe(false);
  });

  test('a failed read is logged and does not stop the device', async () => {
    const { device } = await deviceWithEventLog('60');
    device.oAuth2Client.getEventsHistory.mockRejectedValueOnce(new Error('Viessmann HTTP 403'));
    await expect(device.getMonitor().readEventLog()).resolves.toBeUndefined();
    expect(device.error).toHaveBeenCalledWith('Could not update the event log:', expect.any(Error));
  });

  test('reads nothing while the device is unavailable or its poller waits, and goes on afterwards', async () => {
    const { device } = await deviceWithEventLog();
    const poller = { failures: 0, retryAt: 0 };
    device.driver._devicePollers.set(device.getPollingKey(), poller);
    const read = () => device.getMonitor().readEventLog();

    device.__available = false;
    await read();
    device.__available = true;
    poller.failures = 2;
    await read();
    poller.failures = 0;
    poller.retryAt = Date.now() + 10 * MINUTE;
    await read();
    expect(device.oAuth2Client.getEventsHistory).not.toHaveBeenCalled();

    poller.retryAt = Date.now() - 1;
    await read();
    expect(device.oAuth2Client.getEventsHistory).toHaveBeenCalledTimes(1);
  });

  test('stops with the device', async () => {
    const { device } = await deviceWithEventLog();
    device.driver._stopPolling = jest.fn(async () => {});
    device.getMonitor().scheduleEventLog();
    await device.onOAuth2Deleted();
    expect(device.homey.clearTimeout).toHaveBeenCalled();
  });
});
