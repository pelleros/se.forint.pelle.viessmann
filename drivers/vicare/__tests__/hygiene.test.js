/* eslint-env jest */

'use strict';

// The hot water hygiene function (hygiene.js, config/hotWater.js): whether it runs, its triggers,
// and the Flow action that runs it now, which says so when the function is switched off.

// eslint-disable-next-line global-require
jest.mock('homey-oauth2app', () => require('../../../test/helpers/fakeHomeyOAuth2App'));

const { polledFixtureDevice } = require('../../../test/helpers/polledFixtureDevice');
const { runHygiene, isSwitchedOff, RUNNING } = require('../hygiene');
const { FLOW_ACTIONS, FLOW_CONDITIONS, FLOW_TRIGGERS } = require('../flowCards');
const { runAction, checkCondition } = require('../flowHandlers');
const { WRITE_LIMITS } = require('../writeLimits');

const MINUTE = 60 * 1000;
const HYGIENE = 'heating.dhw.hygiene';
const BOILER = ['type:boiler', 'type:heating', 'type:dhw'];

let clock;
beforeEach(() => {
  clock = { now: Date.parse('2026-12-14T12:00:00Z') };
  jest.spyOn(Date, 'now').mockImplementation(() => clock.now);
});
afterEach(() => jest.restoreAllMocks());

/**
 * A Vitodens 200 E3, whose hygiene function is switched on and not running; `properties` changes
 * what its hygiene feature reports, `commands` what its commands say.
 */
const hygieneFeature = (dump) => dump.data.find((feature) => feature.feature === HYGIENE);
const switchedOn = ({ properties, commands } = {}) => polledFixtureDevice({
  fixture: 'vitodens_200_e3_features.json',
  roles: BOILER,
  clock,
  change: (dump) => {
    const feature = hygieneFeature(dump);
    if (properties) feature.properties = properties;
    if (commands) Object.assign(feature.commands, commands);
  },
});
// A Vitodens 200 (DH), whose hygiene function is switched off
const switchedOff = () => polledFixtureDevice({ fixture: 'vitodens_200_dh_features.json', roles: BOILER, clock });

const sent = (device) => device.oAuth2Client.executeCommand.mock.calls.map(([request]) => [request.feature, request.command, request.body]);
const poll = async (device, dump, change) => {
  const response = JSON.parse(JSON.stringify(dump));
  change?.(hygieneFeature(response));
  await device.onFeaturesUpdated(response, false);
};

describe('whether the hygiene function runs', () => {
  test('shows the running state where the function is switched on', async () => {
    const { device, dump } = await switchedOn();
    expect(device.hasCapability(RUNNING)).toBe(true);
    expect(device.getCapabilityValue(RUNNING)).toBe(false);

    await poll(device, dump, (feature) => {
      feature.properties.active.value = true;
    });
    expect(device.getCapabilityValue(RUNNING)).toBe(true);
  });

  test('is not running while the function is switched off', async () => {
    const { device } = await switchedOff();
    expect(device.hasCapability(RUNNING)).toBe(true);
    expect(device.getCapabilityValue(RUNNING)).toBe(false);
  });

  test('keeps its value while the device tells neither, and has none once the feature is gone', async () => {
    const { device, dump } = await switchedOn();
    await poll(device, dump, (feature) => {
      feature.properties = {};
    });
    expect(device.getCapabilityValue(RUNNING)).toBe(false);
    await poll(device, dump, (feature) => {
      feature.isEnabled = false;
    });
    expect(device.getCapabilityValue(RUNNING)).toBe(null);
  });

  test('a device without the hygiene function does not get it', async () => {
    const { device } = await polledFixtureDevice({ clock });
    expect(device.hasCapability(RUNNING)).toBe(false);
  });

  test('a run that starts or stops fires the started and stopped triggers', async () => {
    const { device, dump } = await switchedOn();
    const started = { trigger: jest.fn(async () => {}) };
    const stopped = { trigger: jest.fn(async () => {}) };
    device.driver.getValueTriggers = (name) => (name === RUNNING ? [
      { card: started, mapping: FLOW_TRIGGERS.HOT_WATER_HYGIENE_STARTED },
      { card: stopped, mapping: FLOW_TRIGGERS.HOT_WATER_HYGIENE_STOPPED },
    ] : []);

    await poll(device, dump, (feature) => {
      feature.properties.active.value = true;
    });
    expect(started.trigger).toHaveBeenCalledTimes(1);
    expect(stopped.trigger).not.toHaveBeenCalled();
    await poll(device, dump);
    expect(stopped.trigger).toHaveBeenCalledTimes(1);
    expect(started.trigger).toHaveBeenCalledTimes(1);
  });

  test('the condition answers whether it runs', async () => {
    const { device, dump } = await switchedOn();
    expect(await checkCondition({ device }, FLOW_CONDITIONS.HOT_WATER_HYGIENE_RUNNING)).toBe(false);
    await poll(device, dump, (feature) => {
      feature.properties.active.value = true;
    });
    expect(await checkCondition({ device }, FLOW_CONDITIONS.HOT_WATER_HYGIENE_RUNNING)).toBe(true);
  });
});

describe('Run hot water hygiene now', () => {
  test('sends activate', async () => {
    const { device } = await switchedOn();
    await runAction({ device }, FLOW_ACTIONS.RUN_HOT_WATER_HYGIENE);
    expect(sent(device)).toEqual([[HYGIENE, 'activate', {}]]);
  });

  test('says to switch the function on in the ViCare app while it is off, and sends nothing', async () => {
    const { device } = await switchedOff();
    await expect(runHygiene(device)).rejects.toMatchObject({
      code: 'hygiene_switched_off',
      message: 'The hot water hygiene function is switched off. Switch it on in the ViCare app first.',
    });
    expect(sent(device)).toEqual([]);
  });

  test('a run shown as running sends nothing while that is current, and is sent once it may be behind', async () => {
    const { device, dump } = await switchedOn();
    await poll(device, dump, (feature) => {
      feature.properties.active.value = true;
    });
    await runHygiene(device);
    expect(sent(device)).toEqual([]);
    expect(device.log).toHaveBeenCalledWith('Hot water hygiene is already running; nothing sent');

    clock.now += 5 * MINUTE;
    await runHygiene(device);
    expect(sent(device)).toEqual([[HYGIENE, 'activate', {}]]);
  });

  test('a command the device cannot run now is refused with the command check\'s text', async () => {
    const { device } = await switchedOn({ commands: { activate: { name: 'activate', isExecutable: false, params: {} } } });
    await expect(runHygiene(device)).rejects.toMatchObject({ code: 'command_not_executable' });
    expect(sent(device)).toEqual([]);
  });

  test('at most WRITE_LIMITS.hotWaterHygiene runs an hour', async () => {
    const { device } = await switchedOn();
    for (let i = 0; i < WRITE_LIMITS.hotWaterHygiene; i++) await runHygiene(device);
    await expect(runHygiene(device)).rejects.toMatchObject({ code: 'rate_limited' });
    expect(sent(device)).toHaveLength(WRITE_LIMITS.hotWaterHygiene);
  });

  test('whether the function is off: from what the device reported, else from its commands', () => {
    expect(isSwitchedOff({ properties: { enabled: { value: false } } }, undefined)).toBe(true);
    expect(isSwitchedOff({ properties: { enabled: { value: true }, active: { value: false } } }, undefined)).toBe(false);
    // Not reported yet: only enable can run while it is off
    const off = { enable: { isExecutable: true }, activate: { isExecutable: false } };
    const on = { enable: { isExecutable: false }, activate: { isExecutable: true } };
    expect(isSwitchedOff(undefined, off)).toBe(true);
    expect(isSwitchedOff(undefined, on)).toBe(false);
    expect(isSwitchedOff(undefined, undefined)).toBe(false);
    // What the device reported counts over its commands
    expect(isSwitchedOff({ properties: { enabled: { value: true } } }, off)).toBe(false);
  });
});
