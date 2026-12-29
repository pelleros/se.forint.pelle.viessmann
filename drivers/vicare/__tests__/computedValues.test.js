/* eslint-env jest */

'use strict';

// The values a device computes itself (computedValues.js): power in W from the device's own
// reading, Viessmann's figures (consumption, solar yield) for today so far and for yesterday, and
// which daily figures of the starts counters a device gets (the counting itself:
// dailyCounters.test.js). Each is empty (null) without a sound basis.

const {
  ComputedValues, powerInWatts, todayConsumption, yesterdayConsumption,
} = require('../computedValues');
const { localDate } = require('../dailyCounters');
const { PATHS } = require('../config');
const { loadPyViCareFixtures } = require('../../../test/helpers/pyvicareFixtures');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const TZ = 'Europe/Stockholm';
// 26 Nov 2026, 12:00 in Stockholm (UTC+1)
const NOON = Date.parse('2026-11-26T11:00:00Z');

const feature = (path, properties, extra = {}) => ({
  feature: path, isEnabled: true, properties, ...extra,
});
const power = (value, unit = 'kilowatt', status = 'connected') => ({ status: { value: status }, value: { type: 'number', unit, value } });
const days = (values, readAt, unit = 'kilowattHour') => ({
  day: { type: 'array', unit, value: values },
  dayValueReadAt: { type: 'string', value: readAt },
});
const stats = (starts, hours) => ({ starts: { value: starts }, hours: { value: hours, unit: 'hour' } });

describe('power', () => {
  test.each([
    [power(0.916), 916],
    [power(736, 'watt'), 736],
    [power(0), 0],
    [power(6.7, 'ampere'), undefined],
    [power(null), undefined],
    [{}, undefined],
    [undefined, undefined],
  ])('%j is %p W', (properties, watts) => {
    expect(powerInWatts(properties)).toBe(watts);
  });

  const read = (data, roles = ['type:heatpump']) => new ComputedValues().read({ data }, roles, { now: NOON, timeZone: TZ }).values.get('measure_power');

  test('the device\'s own consumption comes first, the inverter output second', () => {
    expect(read([feature(PATHS.POWER_CONSUMPTION, power(0.916)), feature(PATHS.INVERTER_POWER, power(736, 'watt'))])).toEqual({ value: 916 });
    expect(read([feature(PATHS.INVERTER_POWER, power(736, 'watt'))])).toEqual({ value: 736 });
    expect(read([feature(PATHS.POWER_CONSUMPTION, power(null, 'kilowatt', 'notConnected')), feature(PATHS.INVERTER_POWER, power(1508, 'watt'))]))
      .toEqual({ value: 1508 });
    // A unit the app does not know is no value: the other source, or empty
    expect(read([feature(PATHS.POWER_CONSUMPTION, power(4, 'ampere')), feature(PATHS.INVERTER_POWER, power(800, 'watt'))])).toEqual({ value: 800 });
    expect(read([feature(PATHS.POWER_CONSUMPTION, power(4, 'ampere'))])).toEqual({ value: null });
  });

  test('a datapoint that is gone empties the value; a response without mapped features keeps it', () => {
    expect(read([feature(PATHS.HOT_WATER_TEMP, { value: { value: 45 } })])).toEqual({ value: null });
    expect(read([feature('some.unmapped.feature', { value: { value: 1 } })])).toBeUndefined();
  });
});

describe('yesterday\'s consumption', () => {
  test('day[1] is yesterday when the values were read today (Homey\'s time zone)', () => {
    expect(yesterdayConsumption(days([1.2, 5.5, 4.2], '2026-11-26T06:10:00Z'), NOON, TZ)).toEqual({ value: 5.5, units: 'kWh' });
    // 23:30 UTC on the 25th is 00:30 on the 26th in Stockholm
    expect(yesterdayConsumption(days([0, 5.5], '2026-11-25T23:30:00Z'), NOON, TZ)).toEqual({ value: 5.5, units: 'kWh' });
    expect(yesterdayConsumption(days([0, 5.5], '2026-11-25T23:30:00Z'), NOON, 'UTC')).toEqual({ value: null, units: 'kWh' });
  });

  test('values read before today are stale: no figure, whatever day[1] says', () => {
    expect(yesterdayConsumption(days([3, 5.5], '2026-11-25T20:00:00Z'), NOON, TZ)).toEqual({ value: null, units: 'kWh' });
    expect(yesterdayConsumption(days([3, 5.5], '2026-11-22T20:00:00Z'), NOON, TZ)).toEqual({ value: null, units: 'kWh' });
    expect(yesterdayConsumption(days([3, 5.5], 'not a date'), NOON, TZ)).toEqual({ value: null, units: 'kWh' });
    expect(yesterdayConsumption(days([3], '2026-11-26T06:00:00Z'), NOON, TZ)).toEqual({ value: null, units: 'kWh' });
  });

  test('the unit comes from the response; an unknown unit gives nothing', () => {
    expect(yesterdayConsumption(days([0.5, 1.4], '2026-11-26T06:00:00Z', 'cubicMeter'), NOON, TZ)).toEqual({ value: 1.4, units: 'm³' });
    expect(yesterdayConsumption(days([0, 2500], '2026-11-26T06:00:00Z', 'wattHour'), NOON, TZ)).toEqual({ value: 2.5, units: 'kWh' });
    expect(yesterdayConsumption(days([0, 2], '2026-11-26T06:00:00Z', 'liter'), NOON, TZ)).toEqual({ value: null, units: undefined });
  });

  test('electricity is only shown in kWh; gas in the unit the device reports', () => {
    const computed = new ComputedValues();
    const { values } = computed.read({
      data: [
        feature(PATHS.ELECTRICITY_TOTAL, days([0, 5.5], '2026-11-26T06:00:00Z')),
        feature(PATHS.ELECTRICITY_HEATING, days([0, 2], '2026-11-26T06:00:00Z', 'cubicMeter')),
        feature(PATHS.GAS_TOTAL, days([0, 31], '2026-11-26T06:00:00Z', 'kilowattHour')),
        feature(PATHS.GAS_HEATING, days([0, 1.4], '2026-11-25T06:00:00Z', 'cubicMeter')),
      ],
    }, [], { now: NOON, timeZone: TZ });
    expect(values.get('measure_electricity_yesterday.total')).toEqual({ value: 5.5, units: 'kWh' });
    expect(values.get('measure_electricity_yesterday.heating')).toEqual({ value: null });
    expect(values.get('measure_gas_yesterday.total')).toEqual({ value: 31, units: 'kWh' });
    expect(values.get('measure_gas_yesterday.heating')).toEqual({ value: null, units: 'm³' });
    // Not reported at all: empty
    expect(values.get('measure_gas_yesterday.hotWater')).toEqual({ value: null });
  });

  test('without a known time zone there is no figure', () => {
    const { values } = new ComputedValues().read({ data: [feature(PATHS.ELECTRICITY_TOTAL, days([0, 5.5], '2026-11-26T06:00:00Z'))] }, [], { now: NOON });
    expect(values.get('measure_electricity_yesterday.total')).toEqual({ value: null, units: 'kWh' });
  });
});

describe('today\'s consumption so far', () => {
  test('day[0] is today when the values were read today (Homey\'s time zone)', () => {
    expect(todayConsumption(days([1.2, 5.5, 4.2], '2026-11-26T10:40:00Z'), NOON, TZ)).toEqual({ value: 1.2, units: 'kWh' });
    // Nothing used yet today is a figure too
    expect(todayConsumption(days([0, 5.5], '2026-11-26T06:00:00Z'), NOON, TZ)).toEqual({ value: 0, units: 'kWh' });
  });

  test('values read before today are stale: no figure, not 0', () => {
    // Read yesterday evening: day[0] is yesterday's
    expect(todayConsumption(days([3, 5.5], '2026-11-25T20:00:00Z'), NOON, TZ)).toEqual({ value: null, units: 'kWh' });
    expect(todayConsumption(days([0, 5.5], '2026-11-25T20:00:00Z'), NOON, TZ)).toEqual({ value: null, units: 'kWh' });
    expect(todayConsumption(days([3, 5.5], '2026-11-22T20:00:00Z'), NOON, TZ)).toEqual({ value: null, units: 'kWh' });
    expect(todayConsumption(days([3, 5.5], 'not a date'), NOON, TZ)).toEqual({ value: null, units: 'kWh' });
    expect(todayConsumption({ day: { unit: 'kilowattHour', value: [3] } }, NOON, TZ)).toEqual({ value: null, units: 'kWh' });
  });

  test('values read more than a few minutes ahead of the clock give no figure', () => {
    expect(todayConsumption(days([1.2], '2026-11-26T11:04:00Z'), NOON, TZ)).toEqual({ value: 1.2, units: 'kWh' });
    expect(todayConsumption(days([1.2], '2026-11-26T11:06:00Z'), NOON, TZ)).toEqual({ value: null, units: 'kWh' });
    expect(todayConsumption(days([1.2], '2026-11-26T20:00:00Z'), NOON, TZ)).toEqual({ value: null, units: 'kWh' });
  });

  test('a missing or negative figure for today gives nothing', () => {
    const readAt = '2026-11-26T10:00:00Z';
    expect(todayConsumption(days([], readAt), NOON, TZ)).toEqual({ value: null, units: 'kWh' });
    expect(todayConsumption(days([null, 5.5], readAt), NOON, TZ)).toEqual({ value: null, units: 'kWh' });
    expect(todayConsumption(days(['1.2', 5.5], readAt), NOON, TZ)).toEqual({ value: null, units: 'kWh' });
    expect(todayConsumption(days([-0.1, 5.5], readAt), NOON, TZ)).toEqual({ value: null, units: 'kWh' });
    expect(todayConsumption(days('1.2', readAt), NOON, TZ)).toEqual({ value: null, units: 'kWh' });
    expect(todayConsumption({ dayValueReadAt: { value: readAt } }, NOON, TZ)).toEqual({ value: null, units: undefined });
    expect(todayConsumption(undefined, NOON, TZ)).toEqual({ value: null, units: undefined });
  });

  test('the unit comes from the response: kWh or m³; an unknown unit gives nothing', () => {
    const readAt = '2026-11-26T10:00:00Z';
    expect(todayConsumption(days([4.9, 6.2], readAt, 'cubicMeter'), NOON, TZ)).toEqual({ value: 4.9, units: 'm³' });
    expect(todayConsumption(days([12.4, 31], readAt, 'kilowattHour'), NOON, TZ)).toEqual({ value: 12.4, units: 'kWh' });
    expect(todayConsumption(days([1250, 2500], readAt, 'wattHour'), NOON, TZ)).toEqual({ value: 1.25, units: 'kWh' });
    expect(todayConsumption(days([2, 2], readAt, 'liter'), NOON, TZ)).toEqual({ value: null, units: undefined });
  });

  test('around midnight the day is Homey\'s, not UTC\'s', () => {
    // 00:05 on the 26th in Stockholm is 23:05 UTC on the 25th
    const afterMidnight = Date.parse('2026-11-25T23:05:00Z');
    // Read at 23:55 on the 25th in Stockholm: yesterday's figure
    expect(todayConsumption(days([7.5, 5.5], '2026-11-25T22:55:00Z'), afterMidnight, TZ)).toEqual({ value: null, units: 'kWh' });
    // Read at 00:02 on the 26th in Stockholm: today's
    expect(todayConsumption(days([0.1, 7.5], '2026-11-25T23:02:00Z'), afterMidnight, TZ)).toEqual({ value: 0.1, units: 'kWh' });
    // The same reading in UTC is from the 25th, a day before noon on the 26th
    expect(todayConsumption(days([0.1, 7.5], '2026-11-25T23:02:00Z'), NOON, 'UTC')).toEqual({ value: null, units: 'kWh' });
    expect(todayConsumption(days([0.1, 7.5], '2026-11-25T23:02:00Z'), NOON, TZ)).toEqual({ value: 0.1, units: 'kWh' });
  });

  test('today and yesterday come from the same feature; electricity only in kWh, gas in the unit the device reports', () => {
    const { values } = new ComputedValues().read({
      data: [
        feature(PATHS.ELECTRICITY_TOTAL, days([1.2, 5.5], '2026-11-26T10:00:00Z')),
        feature(PATHS.ELECTRICITY_HEATING, days([1, 2], '2026-11-26T10:00:00Z', 'cubicMeter')),
        feature(PATHS.GAS_TOTAL, days([4.9, 6.2], '2026-11-26T10:00:00Z', 'cubicMeter')),
        feature(PATHS.GAS_HEATING, days([12.4, 31], '2026-11-26T10:00:00Z', 'kilowattHour')),
        feature(PATHS.GAS_DHW, days([0.7, 0.7], '2026-11-25T18:00:00Z', 'cubicMeter')),
      ],
    }, [], { now: NOON, timeZone: TZ });
    expect(values.get('measure_electricity_today.total')).toEqual({ value: 1.2, units: 'kWh' });
    expect(values.get('measure_electricity_yesterday.total')).toEqual({ value: 5.5, units: 'kWh' });
    expect(values.get('measure_electricity_today.heating')).toEqual({ value: null });
    expect(values.get('measure_gas_today.total')).toEqual({ value: 4.9, units: 'm³' });
    expect(values.get('measure_gas_yesterday.total')).toEqual({ value: 6.2, units: 'm³' });
    expect(values.get('measure_gas_today.heating')).toEqual({ value: 12.4, units: 'kWh' });
    // Read yesterday: neither figure, the unit stays known
    expect(values.get('measure_gas_today.hotWater')).toEqual({ value: null, units: 'm³' });
    expect(values.get('measure_gas_yesterday.hotWater')).toEqual({ value: null, units: 'm³' });
    // Not reported at all: empty
    expect(values.get('measure_electricity_today.hotWater')).toEqual({ value: null });
  });

  test('without a known time zone there is no figure', () => {
    const { values } = new ComputedValues().read({ data: [feature(PATHS.GAS_TOTAL, days([4.9, 6.2], '2026-11-26T10:00:00Z', 'cubicMeter'))] }, [], { now: NOON });
    expect(values.get('measure_gas_today.total')).toEqual({ value: null, units: 'm³' });
  });
});

describe('the unit as a property of its own, beside the day values', () => {
  const READ_AT = '2026-11-26T10:00:00Z';
  const ownUnit = (values, unit, readAt = READ_AT) => ({
    day: { type: 'array', value: values },
    dayValueReadAt: { type: 'string', value: readAt },
    unit: { type: 'string', value: unit },
  });

  test('is read like the one on the day values; an unknown or missing one gives nothing', () => {
    expect(todayConsumption(ownUnit([0.419, 2.1], 'kilowattHour'), NOON, TZ)).toEqual({ value: 0.419, units: 'kWh' });
    expect(yesterdayConsumption(ownUnit([1.3, 1.5], 'cubicMeter'), NOON, TZ)).toEqual({ value: 1.5, units: 'm³' });
    expect(todayConsumption(ownUnit([1.3, 1.5], 'cubicMeter', '2026-11-25T10:00:00Z'), NOON, TZ)).toEqual({ value: null, units: 'm³' });
    expect(todayConsumption(ownUnit([1, 2], 'liter'), NOON, TZ)).toEqual({ value: null, units: undefined });
    expect(todayConsumption(ownUnit([1, 2], undefined), NOON, TZ)).toEqual({ value: null, units: undefined });
  });

  test('comes after the one on the day values', () => {
    expect(todayConsumption({ ...days([1250, 0], READ_AT, 'wattHour'), unit: { value: 'cubicMeter' } }, NOON, TZ)).toEqual({ value: 1.25, units: 'kWh' });
    expect(todayConsumption({ ...days([1, 0], READ_AT, 'liter'), unit: { value: 'kilowattHour' } }, NOON, TZ)).toEqual({ value: null, units: undefined });
  });

  test('gives gas in the unit reported, electricity and solar yield only in kWh', () => {
    const { values } = new ComputedValues().read({
      data: [
        feature(PATHS.GAS_TOTAL, ownUnit([1.3, 1.5], 'cubicMeter')),
        feature(PATHS.GAS_HEATING, ownUnit([22, 33], 'kilowattHour')),
        feature(PATHS.ELECTRICITY_TOTAL, ownUnit([0.1, 0.2], 'kilowattHour')),
        feature(PATHS.ELECTRICITY_HEATING, ownUnit([1, 2], 'cubicMeter')),
        feature(PATHS.SOLAR_YIELD, ownUnit([1, 2], 'cubicMeter')),
      ],
    }, [], { now: NOON, timeZone: TZ });
    expect(values.get('measure_gas_today.total')).toEqual({ value: 1.3, units: 'm³' });
    expect(values.get('measure_gas_yesterday.total')).toEqual({ value: 1.5, units: 'm³' });
    expect(values.get('measure_gas_today.heating')).toEqual({ value: 22, units: 'kWh' });
    expect(values.get('measure_gas_yesterday.heating')).toEqual({ value: 33, units: 'kWh' });
    expect(values.get('measure_electricity_today.total')).toEqual({ value: 0.1, units: 'kWh' });
    expect(values.get('measure_electricity_yesterday.total')).toEqual({ value: 0.2, units: 'kWh' });
    expect(values.get('measure_electricity_today.heating')).toEqual({ value: null });
    expect(values.get('measure_solar_today')).toEqual({ value: null });
  });

  test('every enabled feature with day values in the fixtures has a unit the app knows', () => {
    const paths = Object.entries(PATHS).filter(([name]) => /^(GAS|ELECTRICITY)_|^SOLAR_YIELD$/.test(name)).map(([, path]) => path);
    const figures = loadPyViCareFixtures().flatMap(({ name, dump }) => dump.data
      .filter((item) => paths.includes(item.feature) && item.isEnabled && item.properties?.day)
      .map(({ feature: path, properties }) => [name, path, todayConsumption({ ...properties, dayValueReadAt: { value: READ_AT } }, NOON, TZ)]));
    expect(figures.length).toBeGreaterThan(50);
    expect(figures.filter(([, , { value, units }]) => value === null || units === undefined)).toEqual([]);
  });
});

describe('the solar yield', () => {
  const fixtures = loadPyViCareFixtures();
  const reported = ({ dump }) => dump.data.find(({ feature: path }) => path === PATHS.SOLAR_YIELD);
  const solar = (properties, now = NOON) => {
    const { values } = new ComputedValues().read({ data: [feature(PATHS.SOLAR_YIELD, properties)] }, [], { now, timeZone: TZ });
    return [values.get('measure_solar_today'), values.get('measure_solar_yesterday')];
  };

  test.each([
    ['Vitodens343F_B3UF.json', 'on the day values', 0.3, 0],
    ['Solar.json', 'as a property of its own', 19.773, 20.642],
  ])('%s, with the unit %s: today and yesterday in kWh', (name, _, today, yesterday) => {
    const { properties } = reported(fixtures.find((fixture) => fixture.name === name));
    expect(solar({ ...properties, dayValueReadAt: { value: '2026-11-26T10:36:00Z' } }))
      .toEqual([{ value: today, units: 'kWh' }, { value: yesterday, units: 'kWh' }]);
    // As stored in the fixture, read long ago: neither figure
    expect(solar(properties)).toEqual([{ value: null, units: 'kWh' }, { value: null, units: 'kWh' }]);
  });

  test('is empty while the day values are stale or do not say when they were read', () => {
    const empty = [{ value: null, units: 'kWh' }, { value: null, units: 'kWh' }];
    const evening = days([5.2, 3.1], '2026-11-25T20:00:00Z');
    expect(solar(evening, Date.parse('2026-11-25T21:00:00Z'))).toEqual([{ value: 5.2, units: 'kWh' }, { value: 3.1, units: 'kWh' }]);
    // 00:05 the next day in Stockholm, until the first figures of the new day
    expect(solar(evening, Date.parse('2026-11-25T23:05:00Z'))).toEqual(empty);
    expect(solar(days([0, 5.2], '2026-11-25T23:04:00Z'), Date.parse('2026-11-25T23:05:00Z'))).toEqual([{ value: 0, units: 'kWh' }, { value: 5.2, units: 'kWh' }]);
    const { dayValueReadAt, ...unread } = evening;
    expect(solar(unread)).toEqual(empty);
    expect(solar(days([5.2, 3.1], 'not a date'))).toEqual(empty);
  });

  test('is only shown in kWh', () => {
    expect(solar(days([1250, 3000], '2026-11-26T10:00:00Z', 'wattHour'))).toEqual([{ value: 1.25, units: 'kWh' }, { value: 3, units: 'kWh' }]);
    expect(solar(days([1, 2], '2026-11-26T10:00:00Z', 'cubicMeter'))).toEqual([{ value: null }, { value: null }]);
  });

  test('has no figure where the feature is switched off or missing, as without solar collectors', () => {
    const withoutSolar = fixtures.filter((fixture) => !reported(fixture)?.isEnabled);
    expect(withoutSolar).toHaveLength(fixtures.length - 2);
    for (const { dump } of withoutSolar) {
      const { values } = new ComputedValues().read(dump, [], { now: NOON, timeZone: TZ });
      expect(values.get('measure_solar_today')?.value ?? null).toBeNull();
      expect(values.get('measure_solar_yesterday')?.value ?? null).toBeNull();
    }
  });
});

describe('ComputedValues', () => {
  test('daily figures need the role of their counter, and report when the state should be stored', () => {
    const computed = new ComputedValues();
    const response = { data: [feature(PATHS.COMPRESSOR_STATS, stats(100, 10.5)), feature(PATHS.BURNER_STATS, stats(50, 3))] };
    const boiler = computed.read(response, ['type:boiler'], { now: NOON, timeZone: TZ });
    expect(boiler.values.has('measure_compressor_number.compressorStartsToday')).toBe(false);
    expect(boiler.values.get('measure_burner_number.burnerStartsToday')).toEqual({ value: null });
    expect(boiler.countersChanged).toBe(true);
    expect(Object.keys(computed.dailyCounters)).toEqual([PATHS.BURNER_STATS]);
    expect(computed.read(response, ['type:boiler'], { now: NOON + MINUTE, timeZone: TZ }).countersChanged).toBe(false);
  });

  test('the device\'s poll interval decides how long the gap around midnight may be', () => {
    const at = Date.parse('2026-11-26T22:30:00Z'); // 23:30 in Stockholm
    const stored = () => ({
      [PATHS.BURNER_STATS]: {
        date: localDate(at, TZ), at, starts: 45, hours: 3, base: { starts: 40, hours: 2 }, yesterday: null,
      },
    });
    const response = { data: [feature(PATHS.BURNER_STATS, stats(46, 3))] };
    const now = at + HOUR; // 00:30, an hour after the last poll
    const hourly = new ComputedValues({ dailyCounters: stored() }).read(response, [], { now, timeZone: TZ, pollInterval: HOUR });
    expect(hourly.values.get('measure_burner_number.burnerStartsToday')).toEqual({ value: 1 });
    expect(hourly.values.get('measure_burner_number.burnerStartsYesterday')).toEqual({ value: 5 });
    const unknown = new ComputedValues({ dailyCounters: stored() }).read(response, [], { now, timeZone: TZ });
    expect(unknown.values.get('measure_burner_number.burnerStartsToday')).toEqual({ value: null });
  });

  test('a whole day without starts and run time is 0 minutes per start, for the compressor and the burner', () => {
    const beforeMidnight = Date.parse('2026-11-26T22:58:00Z'); // 23:58 in Stockholm
    const afterMidnight = beforeMidnight + 4 * MINUTE;
    // The counters at yesterday's midnight (base) and at its last reading (starts, hours)
    const day = (path, base, end) => ({
      [path]: {
        date: localDate(beforeMidnight, TZ), at: beforeMidnight, ...end, base, yesterday: null,
      },
    });
    const read = (dailyCounters, path, end) => new ComputedValues({ dailyCounters })
      .read({ data: [feature(path, stats(end.starts, end.hours))] }, ['type:heatpump'], { now: afterMidnight, timeZone: TZ }).values;

    // Neither started nor ran
    const still = { starts: 100, hours: 10.5 };
    const compressor = read(day(PATHS.COMPRESSOR_STATS, still, still), PATHS.COMPRESSOR_STATS, still);
    expect(compressor.get('measure_compressor_number.compressorStartsYesterday')).toEqual({ value: 0 });
    expect(compressor.get('measure_compressor_number.compressorRuntimePerStartYesterday')).toEqual({ value: 0 });
    const burner = read(day(PATHS.BURNER_STATS, { starts: 50, hours: 3 }, { starts: 50, hours: 3 }), PATHS.BURNER_STATS, { starts: 50, hours: 3 });
    expect(burner.get('measure_burner_number.burnerStartsYesterday')).toEqual({ value: 0 });
    expect(burner.get('measure_burner_number.burnerRuntimePerStartYesterday')).toEqual({ value: 0 });
    // Ran without a new start: empty
    const ran = read(day(PATHS.BURNER_STATS, { starts: 50, hours: 3 }, { starts: 50, hours: 5 }), PATHS.BURNER_STATS, { starts: 50, hours: 5 });
    expect(ran.get('measure_burner_number.burnerStartsYesterday')).toEqual({ value: 0 });
    expect(ran.get('measure_burner_number.burnerRuntimePerStartYesterday')).toEqual({ value: null });
    // An incomplete day (no baseline at its midnight): empty
    const partial = read(day(PATHS.COMPRESSOR_STATS, null, still), PATHS.COMPRESSOR_STATS, still);
    expect(partial.get('measure_compressor_number.compressorRuntimePerStartYesterday')).toEqual({ value: null });
  });

  test('stored state survives a restart: today\'s figure continues', () => {
    const dailyCounters = {
      [PATHS.BURNER_STATS]: {
        date: localDate(NOON, TZ), at: NOON - HOUR, starts: 45, hours: 3, base: { starts: 40, hours: 2 }, yesterday: { starts: 12, hours: 4 },
      },
    };
    const { values } = new ComputedValues({ dailyCounters }).read({ data: [feature(PATHS.BURNER_STATS, stats(50, 3))] }, [], { now: NOON, timeZone: TZ });
    expect(values.get('measure_burner_number.burnerStartsToday')).toEqual({ value: 10 });
    expect(values.get('measure_burner_number.burnerStartsYesterday')).toEqual({ value: 12 });
    // 4 whole hours are too little to divide over 12 starts
    expect(values.get('measure_burner_number.burnerRuntimePerStartYesterday')).toEqual({ value: null });
  });
});
