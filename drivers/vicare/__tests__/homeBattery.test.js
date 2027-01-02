/* eslint-env jest */

'use strict';

// A home battery and its solar panels on Homey (extraDevice.js with energyStorage.js): one poll for
// both, values that say nothing any more emptied (failed polls, a system that stopped sending
// values), energy reported later, names the app does not know, and adding them.

// eslint-disable-next-line global-require
jest.mock('homey-oauth2app', () => require('../../../test/helpers/fakeHomeyOAuth2App'));

const { extraEntries } = require('../extraPairing');
const { translate } = require('../../../lib/errorMessages');
const { apiError } = require('../../../lib/apiError');
const { pollingKey, ENERGY_POLL_INTERVAL } = require('../pollPlan');
const { findFixtureDevice } = require('../../../test/helpers/fixtureDevices');
const {
  APP_VERSION, clone, extraHomey, addExtraDevice, fixtureClient,
} = require('../../../test/helpers/extraDevices');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const KINDS = ['battery', 'solarPanels'];
const t = (key, tags) => translate(undefined, key, tags);
const IDS = { installationId: 900001, gatewaySerial: '9999000000000001', deviceId: 'battery-1' };
const KEY = pollingKey(IDS);
const GRID = 'pcc.transfer.power.exchange';

const dumpOf = (fixture) => clone(findFixtureDevice(fixture).features);
const reported = (dump, path) => dump.data.find((item) => item.feature === path);
const values = (device) => Object.fromEntries(device.getCapabilities().map((name) => [name, device.getCapabilityValue(name)]));
const entryOf = (kind, dump, ids = IDS) => extraEntries(kind, {
  gateway: { installationId: ids.installationId, serial: ids.gatewaySerial },
  device: { id: ids.deviceId, modelId: 'E3_VitoCharge_06_Lag', roles: [] },
}, dump, { t, version: APP_VERSION })[0];

// Both devices of a battery system, polled from `dump`, which a test may change between polls
async function addSystem(fixture = 'pyvicare/Vitocharge03', setup = extraHomey()) {
  const dump = dumpOf(fixture);
  const client = fixtureClient(dump);
  const [battery, solar] = [
    await addExtraDevice(setup, 'battery', entryOf('battery', dump), client),
    await addExtraDevice(setup, 'solarPanels', entryOf('solarPanels', dump), client),
  ];
  const poll = () => setup.vicare._devicePollers.get(KEY).pollNow();
  await poll();
  return {
    setup, dump, client, battery, solar, poll,
  };
}

// The system sends new values: every feature, or one, gets a newer timestamp
const send = (dump, time, paths) => dump.data.filter((item) => !paths || paths.includes(item.feature))
  .forEach((item) => Object.assign(item, { timestamp: new Date(time).toISOString() }));

let now;
beforeEach(() => {
  now = Date.parse('2026-12-20T12:00:00Z');
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  jest.spyOn(Math, 'random').mockReturnValue(0.5); // never the extended poll
});
afterEach(() => jest.restoreAllMocks());

test('the battery and its solar panels share one request, every 5 minutes, and show their values', async () => {
  const {
    setup, client, battery, solar,
  } = await addSystem();
  expect(values(battery)).toEqual({
    measure_battery: 84,
    battery_charging_state: 'discharging',
    measure_power: -522,
    'meter_power.charged': 1879.163,
    'meter_power.discharged': 1801.122,
  });
  expect(values(solar)).toEqual({ measure_power: 0, meter_power: 15510.008 });
  const [request] = client.getFeatures.mock.calls.at(-1);
  expect(request).toMatchObject(IDS);
  expect(request.filter.split(',').sort()).toEqual([...new Set([...battery.pollPaths(), ...solar.pollPaths()])].sort());

  expect(setup.vicare._groupInterval(KEY)).toBe(ENERGY_POLL_INTERVAL);
  expect(setup.vicare.plannedCallsPerDay('session-1')).toBe(288);
  // No heating device: the heat pump's automatic interval stays 2 minutes
  expect(setup.vicare._calculatePollInterval()).toBe(2 * MINUTE);
  // Read-only, and nothing of a heating device
  for (const device of [battery, solar]) {
    expect(device.__listeners.size).toBe(0);
    expect(device.getStoreValue('ownHistory')).toBeUndefined();
    expect(JSON.stringify(device.log.mock.calls)).not.toContain('Insights');
    expect(device.error).not.toHaveBeenCalled();
  }
});

test('the battery\'s values keep Homey\'s own titles; only the two meters get one', async () => {
  const { battery } = await addSystem();
  expect([...new Set(battery.setCapabilityOptions.mock.calls.map(([name]) => name))].sort()).toEqual(['meter_power.charged', 'meter_power.discharged']);
});

test('failed polls that make the devices unavailable empty what they do now; the next poll shows it again', async () => {
  const {
    setup, client, battery, solar, poll,
  } = await addSystem();
  client.getFeatures.mockRejectedValueOnce(apiError({ status: 402, body: { errorType: 'PACKAGE_NOT_PAID_FOR' } }));
  await setup.vicare._devicePollers.get(KEY).start();
  expect(battery.getAvailable()).toBe(false);
  expect(values(battery)).toMatchObject({
    measure_battery: 84, battery_charging_state: null, measure_power: null, 'meter_power.charged': 1879.163,
  });
  expect(values(solar)).toEqual({ measure_power: null, meter_power: 15510.008 });
  Object.assign(setup.vicare._devicePollers.get(KEY), { failures: 0, retryAt: 0 });
  await poll();
  expect(battery.getAvailable()).toBe(true);
  expect(values(battery)).toMatchObject({ battery_charging_state: 'discharging', measure_power: -522 });
});

describe('a system that stopped sending values', () => {
  test('after 6 hours its current values are emptied and the device says why; new values show again', async () => {
    const {
      dump, battery, solar, poll,
    } = await addSystem();
    now += 6 * HOUR - MINUTE;
    await poll();
    expect(battery.getCapabilityValue('measure_power')).toBe(-522);
    now += MINUTE;
    await poll();
    expect(values(battery)).toEqual({
      measure_battery: null, battery_charging_state: null, measure_power: null, 'meter_power.charged': 1879.163, 'meter_power.discharged': 1801.122,
    });
    expect(values(solar)).toEqual({ measure_power: null, meter_power: 15510.008 });
    for (const device of [battery, solar]) expect(device.setWarning).toHaveBeenCalledWith(expect.stringContaining('no new values from the home battery system'));

    // Emptied once: a later poll with the same values does not show them in between
    battery.setCapabilityValue.mockClear();
    now += 5 * MINUTE;
    await poll();
    expect(battery.setCapabilityValue).not.toHaveBeenCalled();

    battery.unsetWarning.mockClear();
    send(dump, now);
    await poll();
    expect(values(battery)).toMatchObject({ measure_battery: 84, battery_charging_state: 'discharging', measure_power: -522 });
    expect(battery.unsetWarning).toHaveBeenCalled();
  });

  test('a battery at rest keeps its values as long as the power from the grid moves', async () => {
    const { dump, battery, poll } = await addSystem('pyvicare/Vitocharge05');
    for (let hour = 0; hour < 24; hour++) {
      now += HOUR;
      send(dump, now, [GRID]);
      await poll();
    }
    expect(values(battery)).toMatchObject({ measure_battery: 0, battery_charging_state: 'idle', measure_power: 0 });
    expect(battery.setWarning).not.toHaveBeenCalled();
  });

  test('a system that does not report the power from the grid keeps its values: they may just be quiet', async () => {
    const setup = extraHomey();
    const dump = dumpOf('pyvicare/Vitocharge03');
    dump.data = dump.data.filter((item) => item.feature !== GRID);
    const battery = await addExtraDevice(setup, 'battery', entryOf('battery', dump), fixtureClient(dump));
    now += 24 * HOUR;
    await setup.vicare._devicePollers.get(KEY).pollNow();
    expect(battery.getCapabilityValue('measure_power')).toBe(-522);
    expect(battery.setWarning).not.toHaveBeenCalled();
  });
});

test('energy the system reports later gives the battery its meter', async () => {
  const { dump, battery, poll } = await addSystem('pyvicare/Vitocharge05');
  expect(battery.hasCapability('meter_power.charged')).toBe(false);
  dump.data.push({ ...clone(reported(dump, 'ess.transfer.discharge.cumulated')), feature: 'ess.transfer.charge.cumulated' });
  await poll();
  expect(battery.getCapabilityValue('meter_power.charged')).toBe(3.982);
  expect(battery.getCapabilityOptions('meter_power.charged').title.en).toBe('Charged energy');
  expect(battery.getStoreValue('features')).toContain('ess.transfer.charge.cumulated');
});

test('a state the app does not know follows the power and is logged once', async () => {
  const { dump, battery, poll } = await addSystem();
  reported(dump, 'ess.operationState').properties.value.value = 'someNewState';
  await poll();
  await poll();
  expect(battery.getCapabilityValue('battery_charging_state')).toBe('discharging');
  const lines = battery.log.mock.calls.filter(([line]) => String(line).includes('someNewState'));
  expect(lines).toEqual([['Unknown value for battery_charging_state: someNewState']]);
});

describe('adding them', () => {
  const clientWith = (devices, dump) => ({
    getInstallations: jest.fn(async () => ({
      data: [{ id: IDS.installationId, gateways: [{ serial: IDS.gatewaySerial, installationId: IDS.installationId, devices }] }],
    })),
    getFeatures: jest.fn(async () => dump),
  });
  const system = { id: 'battery-1', deviceType: 'electricityStorage', modelId: 'E3_VitoCharge_06_Lag' };

  test('lists the battery and the solar panels of the account, and says when there are none', async () => {
    const { extra } = extraHomey();
    for (const [kind, name] of [['battery', 'Home battery'], ['solarPanels', 'Solar panels']]) {
      const client = clientWith([{ id: '0', deviceType: 'heating' }, system], dumpOf('pyvicare/Vitocharge03'));
      expect((await extra[kind].onPairListDevices({ oAuth2Client: client })).map((entry) => entry.name)).toEqual([name]);
      expect(client.getFeatures).toHaveBeenCalledTimes(1);
      expect(client.getFeatures).toHaveBeenCalledWith(IDS);
    }
    const heatingOnly = clientWith([{ id: '0', deviceType: 'heating' }], dumpOf('pyvicare/Vitocal250A'));
    await expect(extra.battery.onPairListDevices({ oAuth2Client: heatingOnly })).rejects.toThrow('no home battery the app can add');
    await expect(extra.solarPanels.onPairListDevices({ oAuth2Client: heatingOnly })).rejects.toThrow('no solar panels the app can add');
  });

  test('the first view does not call them an add-on, and says who should not add them', () => {
    const { extra } = extraHomey();
    for (const kind of KINDS) {
      const { title, paragraphs } = extra[kind].introTexts();
      expect(title).not.toBe('');
      expect(paragraphs.join(' ')).not.toContain('add-on');
      expect(paragraphs.at(-1)).toContain('Homey Energy would count them twice');
    }
  });
});
