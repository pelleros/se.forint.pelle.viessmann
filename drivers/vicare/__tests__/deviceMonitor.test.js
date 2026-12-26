/* eslint-env jest */

'use strict';

// What a device does with a poll beyond copying values (deviceMonitor.js): computed values,
// alarm_problem and the warning, fault and logbook triggers, notifications, write checks, the
// health for the settings page and the maintenance action.

// eslint-disable-next-line global-require
jest.mock('homey-oauth2app', () => require('../../../test/helpers/fakeHomeyOAuth2App'));

const ViessmannDevice = require('../device');
const { PATHS } = require('../config');
const { FROZEN_AFTER } = require('../frozenValues');
const { REFRESH_INTERVAL } = require('../deviceMonitor');
const { apiError } = require('../../../lib/apiError');
const pl = require('../../../locales/pl.json');
const { clientNotOwnedBody, expectNoAccountIds } = require('../../../test/helpers/clientNotOwned');

const MINUTE = 60 * 1000;
const NOW = Date.parse('2026-11-26T11:00:00Z');

const errors = (...codes) => ({
  feature: PATHS.DEVICE_ERRORS, isEnabled: true, timestamp: '2026-11-26T10:59:00.000Z', properties: { entries: { value: codes.map((code) => ({ errorCode: code, priority: 'error' })) } },
});
const temperature = (value, timestamp = '2026-11-26T10:59:00.000Z') => ({
  feature: PATHS.HOT_WATER_TEMP, isEnabled: true, timestamp, properties: { value: { value } },
});
const target = (value) => ({
  feature: PATHS.HOT_WATER_TARGET, isEnabled: true, properties: { value: { value } }, commands: { setTargetTemperature: { params: {} } },
});
const gas = (unit) => ({
  feature: PATHS.GAS_TOTAL,
  isEnabled: true,
  properties: { day: { unit, value: [1, 31] }, dayValueReadAt: { value: '2026-11-26T06:00:00.000Z' } },
});

async function createDevice(features = [PATHS.HOT_WATER_TEMP, PATHS.HOT_WATER_TARGET, PATHS.GAS_TOTAL]) {
  const device = new ViessmannDevice();
  const events = [];
  device.driver = {
    getTriggerCard: () => null,
    triggerEvent: jest.fn(async (id, _, tokens) => events.push([id, tokens])),
    _pausePolling: jest.fn(async () => {}),
    _resumePolling: jest.fn(() => true),
    _readDeviceMetadata: jest.fn(() => ({ features: [PATHS.HOT_WATER_TEMP, PATHS.OUTSIDE_TEMP], heatingCircuitId: '0' })),
  };
  device.homey = {
    clock: { getTimezone: () => 'Europe/Stockholm' },
    i18n: { getLanguage: () => 'en' },
    notifications: { createNotification: jest.fn(async () => {}) },
    __: (key) => key,
  };
  device.setWarning = jest.fn(async () => {});
  device.unsetWarning = jest.fn(async () => {});
  device.getName = () => 'Heat pump';
  device._roles = ['type:heatpump'];
  device._features = features;
  device.__store = { installationId: 1, gatewaySerial: 'g', deviceId: '0' };
  device.oAuth2Client = {
    executeCommand: jest.fn(async () => ({ data: { success: true } })),
    getFeatures: jest.fn(async () => ({ data: [temperature(45), { feature: PATHS.OUTSIDE_TEMP, isEnabled: true, properties: { value: { value: 3 } } }] })),
  };
  await device.initializeCapabilities();
  await device.registerCapabilityListeners();
  device.getMonitor().registerListeners();
  return { device, events };
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(NOW);
});

afterEach(() => {
  jest.useRealTimers();
});

test('every device gets the problem alarm and the maintenance action', async () => {
  const { device } = await createDevice([PATHS.HOT_WATER_TEMP]);
  expect(device.getCapabilities()).toEqual(expect.arrayContaining(['alarm_problem', 'button.refreshFeatures']));
  expect(device.getCapabilityOptions('button.refreshFeatures')).toMatchObject({ maintenanceAction: true });
});

describe('faults', () => {
  test('a fault sets alarm_problem and the warning, and is triggered and notified once', async () => {
    const { device, events } = await createDevice();
    await device.onFeaturesUpdated({ data: [temperature(45), errors('F.160')] });
    await device.onFeaturesUpdated({ data: [temperature(45), errors('F.160')] });

    expect(device.getCapabilityValue('alarm_problem')).toBe(true);
    expect(device.setWarning).toHaveBeenCalledTimes(1);
    expect(device.setWarning).toHaveBeenCalledWith(expect.stringContaining('F.160'));
    expect(events).toEqual([['fault-reported', { code: 'F.160', priority: 'error' }]]);
    expect(device.homey.notifications.createNotification).toHaveBeenCalledTimes(1);
    expect(device.getStoreValue('knownMessages')).toEqual({ faults: ['F.160'], logbook: null, events: null });

    await device.onFeaturesUpdated({ data: [temperature(45), errors()] });
    expect(device.getCapabilityValue('alarm_problem')).toBe(false);
    expect(device.unsetWarning).toHaveBeenCalledTimes(1);
  });

  test('the fault trigger fires after the poll\'s values: its Flow sees the problem alarm on', async () => {
    const { device } = await createDevice();
    const seen = [];
    device.driver.triggerEvent.mockImplementation(async (id) => seen.push([id, device.getCapabilityValue('alarm_problem')]));
    await device.onFeaturesUpdated({ data: [temperature(45), errors('F.160')] });
    expect(seen).toEqual([['fault-reported', true]]);
  });

  test('a fault already reported before a restart is not reported again', async () => {
    const { device, events } = await createDevice();
    device.__store.knownMessages = { faults: ['F.160'], logbook: null };
    device._monitor = undefined;
    await device.onFeaturesUpdated({ data: [temperature(45), errors('F.160')] });
    expect(device.getCapabilityValue('alarm_problem')).toBe(true);
    expect(events).toEqual([]);
  });

  test('a logbook that was empty when first seen fires the trigger for its first entry, once', async () => {
    const { device, events } = await createDevice([PATHS.HOT_WATER_TEMP, PATHS.LOGBOOK]);
    const logbook = (...entries) => ({
      feature: PATHS.LOGBOOK,
      isEnabled: true,
      properties: {
        entries: {
          type: 'array',
          value: entries.map(([timestamp, event]) => ({
            timestamp, event, actor: 'SEK_PUMPE1', status: 1, circuit: 'Heizkreis',
          })),
        },
      },
    });
    await device.onFeaturesUpdated({ data: [temperature(45), logbook()] });
    expect(events).toEqual([]);
    await device.onFeaturesUpdated({ data: [temperature(45), logbook(['2026-11-26T10:58:00.000Z', 'Start'])] });
    await device.onFeaturesUpdated({ data: [temperature(45), logbook(['2026-11-26T10:58:00.000Z', 'Start'])] });
    expect(events).toEqual([['logbook-entry-added', {
      event: 'Start', actor: 'SEK_PUMPE1', status: 1, circuit: 'Heizkreis',
    }]]);
  });

  test('without triggers (switching circuits) nothing is fired, but the alarm still shows; the next poll reports the fault', async () => {
    const { device, events } = await createDevice();
    await device.onFeaturesUpdated({ data: [temperature(45), errors('F.160')] }, false, { triggers: false });
    expect(events).toEqual([]);
    expect(device.getCapabilityValue('alarm_problem')).toBe(true);
    expect(device.getStoreValue('knownMessages')).toBeUndefined();

    // Faults are not per circuit: a new one is reported once, with the next poll
    await device.onFeaturesUpdated({ data: [temperature(45), errors('F.160')] });
    await device.onFeaturesUpdated({ data: [temperature(45), errors('F.160')] });
    expect(events).toEqual([['fault-reported', { code: 'F.160', priority: 'error' }]]);
    expect(device.homey.notifications.createNotification).toHaveBeenCalledTimes(1);
  });
});

test('values that stop updating set the alarm and a warning with advice', async () => {
  const { device } = await createDevice();
  await device.onFeaturesUpdated({ data: [temperature(45)] });
  jest.setSystemTime(NOW + FROZEN_AFTER);
  await device.onFeaturesUpdated({ data: [temperature(45)] });
  expect(device.getCapabilityValue('alarm_problem')).toBe(true);
  expect(device.setWarning).toHaveBeenCalledWith(expect.stringContaining('Vitoconnect'));
  expect(device.setWarning).toHaveBeenCalledWith(expect.stringContaining('26 Nov, 11:59'));

  await device.onFeaturesUpdated({ data: [temperature(46, '2026-11-26T17:00:00.000Z')] });
  expect(device.getCapabilityValue('alarm_problem')).toBe(false);
  expect(device.unsetWarning).toHaveBeenCalled();
});

describe('the power now', () => {
  const power = (watts, timestamp = '2026-11-26T10:59:00.000Z') => ({
    feature: PATHS.POWER_CONSUMPTION, isEnabled: true, timestamp, properties: { value: { value: watts, unit: 'watt' } },
  });

  test('is unknown while the values are frozen, so that Homey Energy does not count it on', async () => {
    const { device } = await createDevice([PATHS.HOT_WATER_TEMP, PATHS.POWER_CONSUMPTION]);
    await device.onFeaturesUpdated({ data: [temperature(45), power(1500)] });
    expect(device.getCapabilityValue('measure_power')).toBe(1500);
    jest.setSystemTime(NOW + FROZEN_AFTER);
    await device.onFeaturesUpdated({ data: [temperature(45), power(1500)] });
    expect(device.getCapabilityValue('alarm_problem')).toBe(true);
    expect(device.getCapabilityValue('measure_power')).toBeNull();
    // New values again: the power is shown again
    await device.onFeaturesUpdated({ data: [temperature(46, '2026-11-26T17:00:00.000Z'), power(1200, '2026-11-26T17:00:00.000Z')] });
    expect(device.getCapabilityValue('measure_power')).toBe(1200);
  });

  test('is unknown while the device is unavailable', async () => {
    const { device } = await createDevice([PATHS.HOT_WATER_TEMP, PATHS.POWER_CONSUMPTION]);
    await device.onFeaturesUpdated({ data: [temperature(45), power(1500)] });
    await device.clearPower();
    expect(device.getCapabilityValue('measure_power')).toBeNull();
  });
});

describe('the device\'s warning after a start', () => {
  test('a warning Homey kept from before the start is cleared by the first poll without a problem', async () => {
    const { device } = await createDevice();
    await device.onFeaturesUpdated({ data: [temperature(45)] });
    expect(device.unsetWarning).toHaveBeenCalledTimes(1);
    // Only once: later polls without a problem call nothing
    await device.onFeaturesUpdated({ data: [temperature(46)] });
    expect(device.unsetWarning).toHaveBeenCalledTimes(1);
    expect(device.setWarning).not.toHaveBeenCalled();
  });

  test('a warning Homey refused to set is set again on the next poll', async () => {
    const { device } = await createDevice();
    device.setWarning.mockRejectedValueOnce(new Error('device_not_found'));
    await device.onFeaturesUpdated({ data: [temperature(45), errors('F.4')] }).catch(() => {});
    await device.onFeaturesUpdated({ data: [temperature(45), errors('F.4')] });
    expect(device.setWarning).toHaveBeenCalledTimes(2);
    await device.onFeaturesUpdated({ data: [temperature(45), errors('F.4')] });
    expect(device.setWarning).toHaveBeenCalledTimes(2);
  });
});

describe('writes', () => {
  test('a write two polls in a row do not show is told to the user once; a later match clears it', async () => {
    const { device } = await createDevice();
    await device.__listeners.get('target_temperature.hotWater')(50);
    expect(device.getCapabilityValue('target_temperature.hotWater')).toBe(50);

    jest.setSystemTime(NOW + 2 * MINUTE);
    await device.onFeaturesUpdated({ data: [temperature(45), target(48)] });
    expect(device.setWarning).not.toHaveBeenCalled();
    expect(device.homey.notifications.createNotification).not.toHaveBeenCalled();

    jest.setSystemTime(NOW + 4 * MINUTE);
    await device.onFeaturesUpdated({ data: [temperature(45), target(48)] });
    expect(device.setWarning).toHaveBeenCalledWith(expect.stringContaining('the set point "Hot water" is 48 °C instead of 50 °C'));
    expect(device.homey.notifications.createNotification).toHaveBeenCalledTimes(1);
    expect(device.homey.notifications.createNotification).toHaveBeenCalledWith({ excerpt: expect.stringContaining('did not take') });
    // Not an alarm: the heating system works, it just kept its value
    expect(device.getCapabilityValue('alarm_problem')).toBe(false);

    await device.onFeaturesUpdated({ data: [temperature(45), target(50)] });
    expect(device.unsetWarning).toHaveBeenCalled();
  });

  test('a stale first poll and then the written value: no message', async () => {
    const { device } = await createDevice();
    await device.__listeners.get('target_temperature.hotWater')(50);
    jest.setSystemTime(NOW + 2 * MINUTE);
    await device.onFeaturesUpdated({ data: [temperature(45), target(45)] });
    jest.setSystemTime(NOW + 4 * MINUTE);
    await device.onFeaturesUpdated({ data: [temperature(45), target(50)] });
    jest.setSystemTime(NOW + 6 * MINUTE);
    await device.onFeaturesUpdated({ data: [temperature(45), target(45)] });
    expect(device.homey.notifications.createNotification).not.toHaveBeenCalled();
    expect(device.setWarning).not.toHaveBeenCalled();
  });

  test('while the values are frozen a write is not judged: no message', async () => {
    const { device } = await createDevice();
    // The newest feature timestamp stays at 10:59 for longer than FROZEN_AFTER
    await device.onFeaturesUpdated({ data: [temperature(45), target(45)] });
    jest.setSystemTime(NOW + FROZEN_AFTER);
    await device.onFeaturesUpdated({ data: [temperature(45), target(45)] });
    expect(device.getCapabilityValue('alarm_problem')).toBe(true);
    device.homey.notifications.createNotification.mockClear();

    await device.__listeners.get('target_temperature.hotWater')(50);
    for (let minutes = 2; minutes <= 10; minutes += 2) {
      jest.setSystemTime(NOW + FROZEN_AFTER + minutes * MINUTE);
      await device.onFeaturesUpdated({ data: [temperature(45), target(45)] });
    }
    expect(device.homey.notifications.createNotification).not.toHaveBeenCalled();
    expect(device.setWarning).not.toHaveBeenCalledWith(expect.stringContaining('instead of'));
  });

  test('a write the poll shows is confirmed silently', async () => {
    const { device } = await createDevice();
    await device.__listeners.get('target_temperature.hotWater')(50);
    jest.setSystemTime(NOW + 2 * MINUTE);
    await device.onFeaturesUpdated({ data: [temperature(45), target(50)] });
    expect(device.setWarning).not.toHaveBeenCalled();
  });

  test('a refused write (403) says it may be temporary', async () => {
    const { device } = await createDevice();
    device.oAuth2Client.executeCommand.mockRejectedValueOnce(Object.assign(new Error('Viessmann HTTP 403: Write access or API permission denied — Unknown'), { status: 403 }));
    await expect(device.__listeners.get('target_temperature.hotWater')(50)).rejects.toThrow('This is sometimes a temporary fault at Viessmann');
  });
});

test('the daily figures use the device\'s poll interval: polled hourly, the midnight baseline is kept', async () => {
  const { device } = await createDevice([PATHS.COMPRESSOR_STATS]);
  device.driver._calculatePollInterval = jest.fn(() => 60 * MINUTE);
  const stats = (starts) => ({
    feature: PATHS.COMPRESSOR_STATS, isEnabled: true, properties: { starts: { value: starts }, hours: { value: 100, unit: 'hour' } },
  });
  // 23:30 and 00:30 in Stockholm: an hour apart, longer than the default gap of 35 minutes
  jest.setSystemTime(Date.parse('2026-11-26T22:30:00Z'));
  await device.onFeaturesUpdated({ data: [stats(10)] });
  jest.setSystemTime(Date.parse('2026-11-26T23:30:00Z'));
  await device.onFeaturesUpdated({ data: [stats(12)] });
  expect(device.driver._calculatePollInterval).toHaveBeenCalledWith(device);
  expect(device.getCapabilityValue('measure_compressor_number.compressorStartsToday')).toBe(2);
});

describe('state that Homey failed to save', () => {
  // The next setStoreValue of `key` fails once, as Homey's store may
  function failOnce(device, key) {
    const save = device.setStoreValue.getMockImplementation();
    let failed = false;
    device.setStoreValue.mockImplementation(async (name, value) => {
      if (name === key && !failed) {
        failed = true;
        throw new Error('store failed');
      }
      return save(name, value);
    });
  }

  test('a new fault still fires, and the known faults are saved again with the next poll', async () => {
    const { device, events } = await createDevice();
    failOnce(device, 'knownMessages');
    await device.onFeaturesUpdated({ data: [temperature(45), errors('F.160')] });
    expect(events).toEqual([['fault-reported', { code: 'F.160', priority: 'error' }]]);
    expect(device.getStoreValue('knownMessages')).toBeUndefined();
    expect(device.error).toHaveBeenCalledWith('Could not save knownMessages, saving again with the next poll:', expect.any(Error));

    await device.onFeaturesUpdated({ data: [temperature(45), errors('F.160')] });
    expect(events).toHaveLength(1);
    expect(device.getStoreValue('knownMessages')).toEqual({ faults: ['F.160'], logbook: null, events: null });
  });

  test('the day\'s counters are saved again with the next poll, not only on the first of the day', async () => {
    const { device } = await createDevice([PATHS.COMPRESSOR_STATS]);
    const stats = (starts) => ({
      feature: PATHS.COMPRESSOR_STATS, isEnabled: true, properties: { starts: { value: starts }, hours: { value: 100, unit: 'hour' } },
    });
    failOnce(device, 'dailyCounters');
    await device.onFeaturesUpdated({ data: [stats(10)] });
    expect(device.getStoreValue('dailyCounters')).toBeUndefined();
    jest.setSystemTime(NOW + 2 * MINUTE);
    await device.onFeaturesUpdated({ data: [stats(11)] });
    expect(device.getStoreValue('dailyCounters')).toEqual(device.getMonitor().computed.dailyCounters);
    expect(device.getStoreValue('dailyCounters')).not.toEqual({});
  });

  test('a unit Homey refuses does not stop the other values or the counters', async () => {
    const { device } = await createDevice([PATHS.GAS_TOTAL, PATHS.COMPRESSOR_STATS]);
    const setOptions = device.setCapabilityOptions.getMockImplementation();
    device.setCapabilityOptions.mockImplementation(async (name, options) => {
      if (name === 'measure_gas_yesterday.total') throw new Error('refused');
      return setOptions(name, options);
    });
    await device.onFeaturesUpdated({
      data: [gas('kilowattHour'), {
        feature: PATHS.COMPRESSOR_STATS, isEnabled: true, properties: { starts: { value: 10 }, hours: { value: 100, unit: 'hour' } },
      }],
    });
    expect(device.error).toHaveBeenCalledWith('Could not update the unit of measure_gas_yesterday.total:', expect.any(Error));
    expect(device.getCapabilityValue('measure_gas_yesterday.total')).toBe(31);
    expect(device.getStoreValue('dailyCounters')).toEqual(device.getMonitor().computed.dailyCounters);
  });
});

test('gas yesterday takes the unit the device reports', async () => {
  const { device } = await createDevice();
  await device.onFeaturesUpdated({ data: [temperature(45), gas('kilowattHour')] });
  expect(device.getCapabilityValue('measure_gas_yesterday.total')).toBe(31);
  expect(device.getCapabilityOptions('measure_gas_yesterday.total').units).toBe('kWh');
});

test('gas today takes the unit the device reports, and keeps it on the next start', async () => {
  const { device } = await createDevice();
  await device.onFeaturesUpdated({ data: [temperature(45), gas('kilowattHour')] });
  expect(device.getCapabilityValue('measure_gas_today.total')).toBe(1);
  expect(device.getCapabilityOptions('measure_gas_today.total').units).toBe('kWh');
  await device.updateCapabilityOptions();
  expect(device.getCapabilityOptions('measure_gas_today.total').units).toBe('kWh');
  expect(device.getCapabilityOptions('measure_gas_yesterday.total').units).toBe('kWh');
});

test('gas today is emptied, not 0, once the day values are from yesterday', async () => {
  const { device } = await createDevice();
  await device.onFeaturesUpdated({ data: [temperature(45), gas('cubicMeter')] });
  expect(device.getCapabilityValue('measure_gas_today.total')).toBe(1);
  // 00:30 the next day in Stockholm, the day values still read the day before
  jest.setSystemTime(Date.parse('2026-11-26T23:30:00Z'));
  await device.onFeaturesUpdated({ data: [temperature(45), gas('cubicMeter')] });
  expect(device.getCapabilityValue('measure_gas_today.total')).toBeNull();
  expect(device.getCapabilityValue('measure_gas_yesterday.total')).toBeNull();
});

test('the health shows the last update and the last error', async () => {
  const { device } = await createDevice();
  device.recordPollError(new Error('Viessmann HTTP 502: Bad gateway'));
  await device.onFeaturesUpdated({ data: [temperature(45)] });
  expect(device.getMonitor().health).toEqual({ lastUpdateAt: NOW, lastError: { message: 'Viessmann HTTP 502: Bad gateway', at: NOW } });
});

test('the health says Repair in Homey\'s language when only a new login helps', async () => {
  const { device } = await createDevice();
  device.homey.__ = (key) => key.split('.').reduce((node, part) => node?.[part], pl);
  device.recordPollError(Object.assign(new Error('Viessmann HTTP 401: Authentication failed, open the device and choose Repair'), { status: 401 }));
  expect(device.getMonitor().health.lastError.message).toBe(pl.errors.repair);
});

test('the health says, without any id, that the account does not own the Client ID', async () => {
  const { device } = await createDevice();
  device.homey.__ = (key) => key.split('.').reduce((node, part) => node?.[part], pl);
  device.recordPollError(apiError({ status: 403, body: clientNotOwnedBody() }));
  expect(device.getMonitor().health.lastError.message).toBe(pl.errors.client_not_owned);
  expectNoAccountIds(device.getMonitor().health);
});

describe('the maintenance action', () => {
  const press = (device) => device.__listeners.get('button.refreshFeatures')(true);
  const notifications = (device) => device.homey.notifications.createNotification.mock.calls.map(([{ excerpt }]) => excerpt);

  test('reads the features once, adds new ones, says so and is rate limited', async () => {
    const { device } = await createDevice([PATHS.HOT_WATER_TEMP]);
    await expect(press(device)).resolves.toBe(true);
    await device.getMonitor().refreshing;
    expect(device.oAuth2Client.getFeatures).toHaveBeenCalledTimes(1);
    expect(device.getStoreValue('features')).toEqual([PATHS.HOT_WATER_TEMP, PATHS.OUTSIDE_TEMP]);
    expect(device.getCapabilityValue('measure_temperature.outside')).toBe(3);
    expect(device.driver._pausePolling).toHaveBeenCalled();
    expect(device.driver._resumePolling).toHaveBeenCalled();
    expect(notifications(device)).toEqual(['Heat pump: the Viessmann features have been read again. New values: 1.']);

    await expect(press(device)).rejects.toThrow('The Viessmann features were read a moment ago. Try again in 10 minutes.');
    jest.setSystemTime(NOW + REFRESH_INTERVAL - 30 * 1000);
    await expect(press(device)).rejects.toThrow('The Viessmann features were read a moment ago. Try again in 1 minute.');
    jest.setSystemTime(NOW + REFRESH_INTERVAL);
    await press(device);
    await device.getMonitor().refreshing;
    expect(device.oAuth2Client.getFeatures).toHaveBeenCalledTimes(2);
    expect(notifications(device)[1]).toBe('Heat pump: the Viessmann features have been read again. There are no new values.');
  });

  test('answers before the read is done, and a second press starts no second read', async () => {
    const { device } = await createDevice([PATHS.HOT_WATER_TEMP]);
    let answer;
    device.oAuth2Client.getFeatures.mockImplementationOnce(() => new Promise((resolve) => {
      answer = resolve;
    }));
    await expect(press(device)).resolves.toBe(true);
    expect(device.getMonitor().refreshing).not.toBeNull();
    await expect(press(device)).resolves.toBe(true);
    expect(device.oAuth2Client.getFeatures).toHaveBeenCalledTimes(1);
    expect(notifications(device)).toEqual([]);
    answer({ data: [temperature(45)] });
    await device.getMonitor().refreshing;
    expect(device.getMonitor().refreshing).toBeNull();
    expect(notifications(device)).toHaveLength(1);
  });

  test('a read that failed says why and can be tried again right away', async () => {
    const { device } = await createDevice([PATHS.HOT_WATER_TEMP]);
    device.error = jest.fn();
    const offline = Object.assign(new Error('Viessmann HTTP 400: DEVICE_COMMUNICATION_ERROR'), { status: 400, apiReason: 'GATEWAY_OFFLINE' });
    device.oAuth2Client.getFeatures.mockRejectedValueOnce(offline).mockRejectedValueOnce(new Error('socket hang up'));
    await expect(press(device)).resolves.toBe(true);
    await device.getMonitor().refreshing;
    expect(notifications(device)).toEqual([
      'Heat pump: the Viessmann features could not be read again. The Viessmann gateway is offline. Check that it has power and an internet connection.',
    ]);
    expect(device.error).toHaveBeenCalledWith('Could not refresh the features:', offline);

    await press(device);
    await device.getMonitor().refreshing;
    expect(notifications(device)[1]).toBe('Heat pump: the Viessmann features could not be read again. Try again in a few minutes.');
    expect(device.driver._pausePolling).not.toHaveBeenCalled();

    await press(device);
    await device.getMonitor().refreshing;
    expect(device.oAuth2Client.getFeatures).toHaveBeenCalledTimes(3);
    expect(device.getCapabilityValue('measure_temperature.outside')).toBe(3);
  });

  test('a refresh that could not be applied resumes polling, says so and can be tried again', async () => {
    const { device } = await createDevice([PATHS.HOT_WATER_TEMP]);
    device.error = jest.fn();
    jest.spyOn(device, 'applyCircuitMetadata').mockRejectedValueOnce(new Error('setCapabilityOptions failed'));
    await press(device);
    await device.getMonitor().refreshing;
    expect(device.driver._resumePolling).toHaveBeenCalled();
    expect(notifications(device)).toEqual(['Heat pump: the Viessmann features could not be read again. Try again in a few minutes.']);
    await press(device);
    await device.getMonitor().refreshing;
    expect(device.oAuth2Client.getFeatures).toHaveBeenCalledTimes(2);
  });
});
