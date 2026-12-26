/* eslint-env jest */

'use strict';

// heatingRod.js: whether the electric heating rod runs, from the runtime a device reports, first by
// itself and then through a whole device: a heat pump whose heating rod takes over a hot water
// charge from the compressor, poll by poll.

// eslint-disable-next-line global-require
jest.mock('homey-oauth2app', () => require('../../../test/helpers/fakeHomeyOAuth2App'));

const { HeatingRodRuntime, HOLD } = require('../heatingRod');
const { PATHS } = require('../config');
const { HOT_WATER_CHARGING } = require('../config/state');
const { polledFixtureDevice, recordTriggers, clone } = require('../../../test/helpers/polledFixtureDevice');

const MINUTE = 60 * 1000;
const POLL = 2 * MINUTE;
const time = (clock) => Date.parse(`2026-12-26T${clock}Z`);
const iso = (at) => new Date(at).toISOString();

const seconds = (levelOne, levelTwo) => ({
  levelOne: { type: 'number', value: levelOne, unit: 'seconds' },
  levelTwo: { type: 'number', value: levelTwo, unit: 'seconds' },
});

/*
  A response with the runtime `levels` reported at `at`; `heard` is when the newest of the other
  features was reported, `charging` whether hot water is charged and `chargingAt` since when.
*/
function response({
  levels, at, heard = at, charging, chargingAt = at,
}) {
  const data = [{
    feature: PATHS.OUTSIDE_TEMP, isEnabled: true, timestamp: heard && iso(heard), properties: { value: { value: 1 } },
  }];
  if (levels) {
    data.push({
      feature: PATHS.HEATING_ROD_RUNTIME, isEnabled: true, timestamp: at && iso(at), properties: levels,
    });
  }
  if (charging !== undefined) {
    data.push({
      feature: HOT_WATER_CHARGING, isEnabled: true, timestamp: iso(chargingAt), properties: { active: { type: 'boolean', value: charging } },
    });
  }
  return { data };
}

// Follows `rod` with a response read at `now`; returns whether the rod runs then
function follow(rod, now, options, pollInterval = POLL) {
  rod.update(response(options), { now, pollInterval });
  return rod.running(now);
}

// A rod that was seen running: the runtime grew from `1000` to `1300` between 10:00 and 10:05
function runningRod(options = {}) {
  const rod = new HeatingRodRuntime();
  follow(rod, time('10:00:30'), { levels: seconds(1000, 500), at: time('10:00:00'), ...options });
  follow(rod, time('10:04:30'), {
    levels: seconds(1000, 500), at: time('10:00:00'), heard: time('10:04:00'), ...options,
  });
  expect(follow(rod, time('10:05:30'), { levels: seconds(1300, 500), at: time('10:05:00'), ...options })).toBe(true);
  return rod;
}

describe('the runtime', () => {
  test('a longer runtime counts as running until the next report is overdue', () => {
    const rod = runningRod();
    expect(rod.running(time('10:05:00') + HOLD)).toBe(true);
    expect(rod.running(time('10:05:00') + HOLD + 1)).toBe(false);
    // The next report in time: still running, from that report on
    expect(follow(rod, time('10:10:30'), { levels: seconds(1300, 800), at: time('10:10:00') })).toBe(true);
    expect(rod.running(time('10:10:00') + HOLD)).toBe(true);
  });

  test('a rod that has not run for a while is off from the first response', () => {
    const rod = new HeatingRodRuntime();
    expect(follow(rod, time('10:00:00'), { levels: seconds(1000, 500), at: time('06:00:00'), heard: time('09:59:00') })).toBe(false);
  });

  test('the first response, also after a restart while the rod runs, only starts the comparison', () => {
    const rod = new HeatingRodRuntime();
    expect(follow(rod, time('10:05:30'), { levels: seconds(1300, 500), at: time('10:05:00') })).toBeNull();
    expect(follow(rod, time('10:07:30'), { levels: seconds(1300, 500), at: time('10:05:00'), heard: time('10:07:00') })).toBeNull();
    expect(follow(rod, time('10:10:30'), { levels: seconds(1600, 500), at: time('10:10:00') })).toBe(true);
  });

  test('a first response that is never followed by a longer runtime ends as off', () => {
    const rod = new HeatingRodRuntime();
    follow(rod, time('10:05:30'), { levels: seconds(1300, 500), at: time('10:05:00') });
    expect(follow(rod, time('10:12:30'), { levels: seconds(1300, 500), at: time('10:05:00'), heard: time('10:12:00') })).toBe(false);
  });

  test('a runtime that goes down says nothing, also when only one stage does; the next longer one does again', () => {
    for (const levels of [seconds(0, 0), seconds(1700, 0)]) {
      const rod = runningRod();
      expect(follow(rod, time('10:10:30'), { levels, at: time('10:10:00') })).toBeNull();
      const longer = seconds(levels.levelOne.value + 300, levels.levelTwo.value);
      expect(follow(rod, time('10:15:30'), { levels: longer, at: time('10:15:00') })).toBe(true);
    }
  });

  test('a stage that appears or disappears says nothing', () => {
    const { levelOne } = seconds(1600, 0);
    const rod = runningRod();
    expect(follow(rod, time('10:10:30'), { levels: { levelOne }, at: time('10:10:00') })).toBeNull();
    expect(follow(rod, time('10:15:30'), { levels: seconds(1900, 500), at: time('10:15:00') })).toBeNull();
  });

  test('a runtime that grew while the polls failed says nothing about now', () => {
    const rod = runningRod();
    expect(follow(rod, time('13:00:30'), { levels: seconds(6000, 500), at: time('13:00:00') })).toBeNull();
    expect(follow(rod, time('13:05:30'), { levels: seconds(6300, 500), at: time('13:05:00') })).toBe(true);
  });

  test('a runtime that grew while the heating system sent nothing says nothing about now', () => {
    const rod = runningRod();
    for (let now = time('10:07:30'); now < time('13:00:00'); now += POLL) {
      follow(rod, now, { levels: seconds(1300, 500), at: time('10:05:00') });
    }
    expect(rod.running(time('12:59:30'))).toBe(false);
    expect(follow(rod, time('13:00:30'), { levels: seconds(6000, 500), at: time('13:00:00') })).toBeNull();
  });

  test('a runtime that was gone for a while says nothing when it is back', () => {
    const rod = runningRod();
    expect(follow(rod, time('10:07:30'), { heard: time('10:07:00') })).toBeUndefined();
    expect(follow(rod, time('13:00:30'), { levels: seconds(6000, 500), at: time('13:00:00') })).toBeNull();
  });

  test('a report that adds less than the time since the one before it: the rod has stopped', () => {
    const rod = runningRod();
    expect(follow(rod, time('10:10:30'), { levels: seconds(1400, 500), at: time('10:10:00') })).toBe(false);
    // A minute less can be the time it takes to report: still running
    expect(follow(runningRod(), time('10:10:30'), { levels: seconds(1540, 500), at: time('10:10:00') })).toBe(true);
  });

  test('a rod that has stopped and starts again runs from the next report, also a partial one', () => {
    const rod = runningRod();
    expect(follow(rod, time('10:10:30'), { levels: seconds(1400, 500), at: time('10:10:00') })).toBe(false);
    expect(follow(rod, time('10:15:30'), { levels: seconds(1460, 500), at: time('10:15:00') })).toBe(true);
    // Known to run again, so the next partial report is a stop
    expect(follow(rod, time('10:20:30'), { levels: seconds(1520, 500), at: time('10:20:00') })).toBe(false);
  });

  test('a partial report after an unknown state stays unknown until a report shows more', () => {
    const first = () => {
      const rod = new HeatingRodRuntime();
      expect(follow(rod, time('10:05:30'), { levels: seconds(1300, 500), at: time('10:05:00') })).toBeNull();
      return rod;
    };
    const afterGap = () => {
      const rod = runningRod();
      expect(follow(rod, time('10:35:30'), { levels: seconds(1500, 500), at: time('10:35:00') })).toBeNull();
      return rod;
    };
    for (const [rod, runtime, start] of [[first(), 1300, time('10:05:00')], [afterGap(), 1500, time('10:35:00')]]) {
      const report = (minutes, added) => follow(rod, start + (minutes + 0.5) * MINUTE, { levels: seconds(runtime + added, 500), at: start + minutes * MINUTE });
      expect(report(5, 100)).toBeNull();
      // Not longer than any other report
      expect(rod.running(start + 5 * MINUTE + HOLD)).toBeNull();
      expect(rod.running(start + 5 * MINUTE + HOLD + 1)).toBe(false);
      // The next full interval: running
      expect(report(10, 400)).toBe(true);
    }
  });

  test('a rod that was off for a while before the first response has started with a partial report', () => {
    const rod = new HeatingRodRuntime();
    follow(rod, time('10:00:30'), { levels: seconds(1000, 500), at: time('09:50:00'), heard: time('10:00:00') });
    expect(follow(rod, time('10:02:30'), { levels: seconds(1060, 500), at: time('10:02:00') })).toBe(true);
  });

  test('a rod that starts between two reports runs, although it ran only part of the time', () => {
    const rod = new HeatingRodRuntime();
    follow(rod, time('10:00:30'), { levels: seconds(1000, 500), at: time('06:00:00'), heard: time('10:00:00') });
    expect(follow(rod, time('10:02:30'), { levels: seconds(1060, 500), at: time('10:02:00') })).toBe(true);
  });

  test('the same runtime reported again is no sign that the rod runs', () => {
    const rod = new HeatingRodRuntime();
    follow(rod, time('10:00:30'), { levels: seconds(1000, 500), at: time('06:00:00'), heard: time('10:00:00') });
    expect(follow(rod, time('10:02:30'), { levels: seconds(1000, 500), at: time('10:02:00') })).toBe(false);
  });

  test('with a long poll interval a longer runtime counts, but not after a poll that failed', () => {
    const interval = 15 * MINUTE;
    const start = { levels: seconds(1000, 500), at: time('06:00:00'), heard: time('10:00:00') };
    const rod = new HeatingRodRuntime();
    follow(rod, time('10:00:30'), start, interval);
    expect(follow(rod, time('10:15:30'), { levels: seconds(1500, 500), at: time('10:14:00') }, interval)).toBe(true);

    const missedOne = new HeatingRodRuntime();
    follow(missedOne, time('10:00:30'), start, interval);
    expect(follow(missedOne, time('10:30:30'), { levels: seconds(1500, 500), at: time('10:29:00') }, interval)).toBeNull();
  });

  test('a timestamp ahead of this clock, or none, counts as now', () => {
    for (const at of [time('10:30:00'), undefined]) {
      const rod = new HeatingRodRuntime();
      follow(rod, time('10:00:00'), { levels: seconds(1000, 500), at, heard: at });
      expect(follow(rod, time('10:02:00'), { levels: seconds(1100, 500), at: at && at + POLL, heard: at && at + POLL })).toBe(true);
      expect(rod.running(time('10:02:00') + HOLD)).toBe(true);
      expect(rod.running(time('10:02:00') + HOLD + 1)).toBe(false);
    }
  });

  test('a runtime in another unit, or without stages, says nothing', () => {
    const hours = { levelOne: { type: 'number', value: 1600, unit: 'hours' }, levelTwo: { type: 'number', value: 500, unit: 'seconds' } };
    for (const levels of [hours, { status: { type: 'string', value: 'connected' } }]) {
      const rod = runningRod();
      expect(follow(rod, time('10:10:30'), { levels, at: time('10:10:00') })).toBeNull();
      expect(rod.running(time('12:00:00'))).toBeNull();
      expect(follow(rod, time('10:15:30'), { levels: seconds(1900, 500), at: time('10:15:00') })).toBeNull();
    }
  });

  test('a device without a runtime has none to tell from', () => {
    const rod = new HeatingRodRuntime();
    expect(rod.running(time('10:00:00'))).toBeUndefined();
    expect(follow(rod, time('10:00:00'), { heard: time('10:00:00') })).toBeUndefined();
  });
});

describe('the end of hot water charging', () => {
  const charged = { charging: true, chargingAt: time('09:30:00') };
  const ended = { charging: false, chargingAt: time('10:06:00') };

  test('ends a run before the next report', () => {
    const rod = runningRod(charged);
    expect(follow(rod, time('10:07:30'), {
      levels: seconds(1300, 500), at: time('10:05:00'), heard: time('10:07:00'), ...ended,
    })).toBe(false);
  });

  test('a report whose time began before the end says nothing about now, the one after it does', () => {
    const rod = runningRod(charged);
    expect(follow(rod, time('10:10:30'), { levels: seconds(1360, 500), at: time('10:10:00'), ...ended })).toBe(false);
    // Heating the house now
    expect(follow(rod, time('10:15:30'), { levels: seconds(1660, 500), at: time('10:15:00'), ...ended })).toBe(true);
  });

  test('a rod that starts for the heating soon after the end runs from its first report, also a partial one', () => {
    const rod = runningRod(charged);
    expect(follow(rod, time('10:10:30'), { levels: seconds(1360, 500), at: time('10:10:00'), ...ended })).toBe(false);
    expect(follow(rod, time('10:15:30'), { levels: seconds(1420, 500), at: time('10:15:00'), ...ended })).toBe(true);
  });

  test('a report right after the end counts as from before it, when no poll came between', () => {
    const rod = new HeatingRodRuntime();
    follow(rod, time('10:04:30'), {
      levels: seconds(1000, 500), at: time('06:00:00'), heard: time('10:04:00'), ...charged,
    });
    expect(follow(rod, time('10:08:30'), { levels: seconds(1300, 500), at: time('10:08:00'), ...ended })).toBe(false);
  });

  test('a charge that ended long ago changes nothing for the heating', () => {
    runningRod({ charging: false, chargingAt: time('04:00:00') });
  });
});

describe('a heat pump whose heating rod takes over a hot water charge', () => {
  const VALUES = {
    state: 'measure_operating_state', text: 'measure_status_text', heating: 'measure_heating_active', rod: 'measure_heatingrod_active', compressor: 'measure_compressor_active',
  };
  let now;

  beforeEach(() => {
    jest.spyOn(Date, 'now').mockImplementation(() => now);
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const setFeature = (dump, name, at, properties) => {
    const feature = dump.data.find((item) => item.feature === name);
    feature.timestamp = iso(at);
    for (const [property, value] of Object.entries(properties)) feature.properties[property].value = value;
  };
  const runs = (dump, at) => setFeature(dump, PATHS.COMPRESSOR, at, { active: true, phase: 'heating' });
  const stops = (phase) => (dump, at) => setFeature(dump, PATHS.COMPRESSOR, at, { active: false, phase });
  const runtime = (levelOne, levelTwo) => (dump, at) => setFeature(dump, PATHS.HEATING_ROD_RUNTIME, at, { levelOne, levelTwo });
  const water = (value) => (dump, at) => setFeature(dump, PATHS.HOT_WATER_TEMP, at, { value });
  const charge = (active) => (dump, at) => setFeature(dump, HOT_WATER_CHARGING, at, { active });

  const shown = (device) => Object.fromEntries(Object.entries(VALUES).map(([key, name]) => [key, device.getCapabilityValue(name)]));

  // The heat pump at 10:14, charging hot water with the compressor
  async function heatPump() {
    now = time('10:14:24');
    const setup = await polledFixtureDevice({
      change: (dump) => {
        for (const feature of dump.data) feature.timestamp = iso(time('04:00:00'));
        runtime(879669, 637956)(dump, time('04:00:00'));
        charge(true)(dump, time('10:00:00'));
        runs(dump, time('10:02:00'));
        water(56.1)(dump, time('10:14:00'));
      },
    });
    return { ...setup, show: () => shown(setup.device) };
  }

  // Applies the reports up to `clock`, then polls at that time
  async function poll({ device, dump }, clock, reports = {}) {
    for (const [at, change] of Object.entries(reports)) change(dump, time(at));
    now = time(clock);
    await device.onFeaturesUpdated(await device.getFeatures({ useFilter: true }), false);
    return shown(device);
  }

  // Polls every two minutes until the rod is reported, 10:26:10, about ten minutes after the
  // compressor stopped
  async function untilTheRodReports(pump, changes) {
    await poll(pump, '10:16:44', changes);
    for (const minute of [18, 20, 22, 24]) await poll(pump, `10:${minute}:44`, { [`10:${minute}:00`]: water(56) });
    return poll(pump, '10:26:44', { '10:26:10': runtime(879894, 638318) });
  }

  test('poll by poll, from the compressor to the rod and the end of the charge', async () => {
    const pump = await heatPump();
    expect(pump.show()).toEqual({
      state: 'hotWater', text: expect.stringMatching(/^Hot water · compressor \d+ % · 56\.1 °C$/), heating: true, rod: false, compressor: true,
    });

    // The compressor stops; the runtime is still the one from before the charge
    const waiting = {
      state: 'hotWater', heating: true, rod: false, compressor: false,
    };
    expect(await poll(pump, '10:16:44', { '10:16:32': stops('pause') })).toEqual({ ...waiting, text: 'Hot water · 56.1 °C' });
    expect(await poll(pump, '10:18:44', { '10:18:10': water(56.4) })).toEqual({ ...waiting, text: 'Hot water · 56.4 °C' });
    expect(await poll(pump, '10:20:44', { '10:19:32': stops('off') })).toEqual({ ...waiting, text: 'Hot water · 56.4 °C' });
    expect(await poll(pump, '10:22:44', { '10:22:00': water(57) })).toEqual({ ...waiting, text: 'Hot water · 57 °C' });
    expect(await poll(pump, '10:24:44')).toEqual({ ...waiting, text: 'Hot water · 57 °C' });

    // The first report of the rod, then the same number until the next one
    const rod = {
      state: 'hotWater', heating: true, rod: true, compressor: false,
    };
    expect(await poll(pump, '10:26:44', { '10:26:10': runtime(879894, 638318) })).toEqual({ ...rod, text: 'Hot water · heating rod · 57 °C' });
    expect(await poll(pump, '10:28:44', { '10:28:00': water(58) })).toEqual({ ...rod, text: 'Hot water · heating rod · 58 °C' });
    expect(await poll(pump, '10:30:44')).toEqual({ ...rod, text: 'Hot water · heating rod · 58 °C' });
    expect(await poll(pump, '10:32:24', { '10:31:26': runtime(880211, 638318) })).toEqual({ ...rod, text: 'Hot water · heating rod · 58 °C' });
    expect(await poll(pump, '10:34:24', { '10:34:00': water(59.1) })).toEqual({ ...rod, text: 'Hot water · heating rod · 59.1 °C' });

    // The charge ends, and the rest of the runtime is reported after that
    const standby = {
      state: 'standby', text: 'Standby · hot water 59.1 °C', heating: false, rod: false, compressor: false,
    };
    expect(await poll(pump, '10:36:24', { '10:35:40': charge(false) })).toEqual(standby);
    expect(await poll(pump, '10:38:24', { '10:36:42': runtime(880465, 638318) })).toEqual(standby);
    expect(await poll(pump, '10:46:24')).toEqual(standby);
  });

  test('without a charge the same reports are heating with the rod', async () => {
    const pump = await heatPump();
    expect(await untilTheRodReports(pump, { '10:15:00': charge(false), '10:16:32': stops('off') })).toEqual({
      state: 'heating', text: 'Heating · heating rod · hot water 56 °C', heating: true, rod: true, compressor: false,
    });
    // No report after it: off again
    expect(await poll(pump, '10:34:24', { '10:34:00': water(56) })).toMatchObject({ state: 'standby', heating: false, rod: false });
  });

  test('a restart while the rod runs shows it again with the next report', async () => {
    const { dump } = await heatPump();
    for (const [at, change] of Object.entries({ '10:16:32': stops('off'), '10:26:10': runtime(879894, 638318) })) change(dump, time(at));
    now = time('10:27:00');
    const pump = await polledFixtureDevice({ change: (fresh) => Object.assign(fresh, clone(dump)) });
    expect(shown(pump.device)).toMatchObject({
      state: 'hotWater', text: 'Hot water · 56.1 °C', heating: true, rod: null,
    });
    expect(await poll(pump, '10:32:24', { '10:31:26': runtime(880211, 638318) })).toMatchObject({ state: 'hotWater', heating: true, rod: true });
  });

  // The cards about heating now and the operating state, as [id] or [id, state]
  const cardsOf = (device) => {
    const fired = recordTriggers(device);
    return () => fired.splice(0).filter(([id]) => /^(heating-st|operating-state)/.test(id))
      .map(([id, tokens]) => [id, tokens.state].filter(Boolean));
  };
  const START = [['heating-started'], ['operating-state-changed', 'hotWater']];
  const END = [['heating-stopped'], ['operating-state-changed', 'standby']];

  test('a whole charge fires its cards once: when it starts and when it ends', async () => {
    const pump = await heatPump();
    await poll(pump, '10:16:44', { '10:15:00': charge(false), '10:16:00': stops('off') });
    const fired = cardsOf(pump.device);

    // Charging starts a moment before the compressor
    await poll(pump, '10:18:44', { '10:18:30': charge(true) });
    expect(fired()).toEqual(START);
    await poll(pump, '10:20:44', { '10:19:10': runs });
    await poll(pump, '10:22:44', { '10:22:00': water(56.4) });
    // The compressor stops, the rod takes over and is known to run after its first report
    await poll(pump, '10:24:44', { '10:23:32': stops('pause') });
    for (const minute of [26, 28, 30, 32]) await poll(pump, `10:${minute}:44`, { [`10:${minute}:00`]: stops('off') });
    expect(shown(pump.device)).toMatchObject({ heating: true, rod: false });
    await poll(pump, '10:34:44', { '10:33:10': runtime(879894, 638318) });
    expect(shown(pump.device)).toMatchObject({ heating: true, rod: true });
    await poll(pump, '10:36:44');
    await poll(pump, '10:38:44', { '10:38:26': runtime(880211, 638318) });
    expect(fired()).toEqual([]);

    await poll(pump, '10:40:44', { '10:40:20': charge(false) });
    expect(fired()).toEqual(END);
    await poll(pump, '10:44:44', { '10:43:42': runtime(880325, 638318) });
    await poll(pump, '10:52:44', { '10:52:00': water(59) });
    expect(fired()).toEqual([]);
  });

  test('a charge between two times of heating the house fires only the operating state', async () => {
    const pump = await heatPump();
    await poll(pump, '10:16:44', { '10:15:00': charge(false) });
    const fired = cardsOf(pump.device);
    // The compressor pauses while the valve turns
    await poll(pump, '10:18:44', { '10:18:00': charge(true), '10:18:20': stops('pause') });
    await poll(pump, '10:20:44', { '10:19:00': runs });
    await poll(pump, '10:30:44', { '10:30:00': charge(false) });
    expect(fired()).toEqual([['operating-state-changed', 'hotWater'], ['operating-state-changed', 'heating']]);
  });

  test('a charge that ends before the compressor starts has a start and an end too', async () => {
    const pump = await heatPump();
    await poll(pump, '10:16:44', { '10:15:00': charge(false), '10:16:00': stops('off') });
    const fired = cardsOf(pump.device);
    await poll(pump, '10:18:44', { '10:18:30': charge(true) });
    await poll(pump, '10:20:44', { '10:20:30': charge(false) });
    expect(fired()).toEqual([...START, ...END]);
  });

  test('a restart during a charge, while the rod runs, fires nothing', async () => {
    const pump = await heatPump();
    await untilTheRodReports(pump, { '10:16:32': stops('off') });
    expect(shown(pump.device)).toMatchObject({ heating: true, rod: true });
    const fired = cardsOf(pump.device);
    // Homey keeps the values; what the app knew of the runtime is gone
    delete pump.device._heatingRod;
    expect(await poll(pump, '10:28:44', { '10:28:00': water(58) })).toMatchObject({ state: 'hotWater', heating: true, rod: null });
    expect(await poll(pump, '10:32:24', { '10:31:26': runtime(880211, 638318) })).toMatchObject({ heating: true, rod: true });
    expect(fired()).toEqual([]);
  });

  test('defrost and cooling are shown as such while the rod runs', async () => {
    const pump = await heatPump();
    await untilTheRodReports(pump, { '10:16:32': stops('off') });
    expect(await poll(pump, '10:27:44', { '10:27:10': (dump, at) => setFeature(dump, PATHS.COMPRESSOR, at, { active: true, phase: 'defrost' }) }))
      .toMatchObject({ state: 'defrost', heating: true, rod: true });
    expect(await poll(pump, '10:28:44', { '10:28:10': (dump, at) => setFeature(dump, PATHS.COMPRESSOR, at, { active: true, phase: 'cooling' }) }))
      .toMatchObject({ state: 'cooling', rod: true });
  });

  test('the value is empty when the runtime is no longer reported', async () => {
    const pump = await heatPump();
    pump.dump.data = pump.dump.data.filter((item) => item.feature !== PATHS.HEATING_ROD_RUNTIME);
    expect(await poll(pump, '10:16:44')).toMatchObject({ state: 'hotWater', rod: null });
    expect(pump.device.hasCapability('measure_heatingrod_active')).toBe(true);
  });

  test('following the rod reads nothing more from Viessmann', async () => {
    const { device } = await heatPump();
    now = time('10:16:44');
    await device.onFeaturesUpdated(await device.getFeatures({ useFilter: true }), false);
    expect(device.oAuth2Client.getFeatures).toHaveBeenCalledTimes(1);
  });
});
