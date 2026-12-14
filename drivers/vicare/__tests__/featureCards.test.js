/* eslint-env jest */

'use strict';

// The generic Flow cards (featureCards.js): read any feature value, run any command, with
// autocomplete from what the device reports, and few API calls.

// eslint-disable-next-line global-require
jest.mock('homey-oauth2app', () => require('../../../test/helpers/fakeHomeyOAuth2App'));

const { polledFixtureDevice } = require('../../../test/helpers/polledFixtureDevice');
const featureCards = require('../featureCards');
const { ApiQuota, WRITE_BURST_LIMIT } = require('../../../lib/apiQuota');
const nl = require('../../../locales/nl.json');

const MINUTE = 60 * 1000;

let clock;
beforeEach(() => {
  clock = { now: Date.parse('2026-11-26T12:00:00Z') };
  jest.spyOn(Date, 'now').mockImplementation(() => clock.now);
});
afterEach(() => jest.restoreAllMocks());

const heatPump = () => polledFixtureDevice({ clock });
// The API calls the device made after its first poll: the filter, or 'all' for a complete read
const apiReads = (device) => device.oAuth2Client.getFeatures.mock.calls.map(([request]) => request.filter ?? 'all');
const choice = (path, property = 'value') => ({ name: path, path, property });

describe('reading a value', () => {
  test('a value every poll requests comes from the last poll, without an API call', async () => {
    const { device } = await heatPump();
    await expect(featureCards.readNumber(device, choice('heating.sensors.temperature.outside'))).resolves.toEqual({ number: -3.2 });
    expect(apiReads(device)).toStrictEqual([]);
  });

  test('another value is read from the API once and reused for 1.5 poll intervals', async () => {
    const { device } = await heatPump();
    const overheat = choice('heating.evaporators.0.sensors.temperature.overheat');
    await expect(featureCards.readNumber(device, overheat)).resolves.toEqual({ number: 5.4 });
    clock.now += 3 * MINUTE;
    await featureCards.readNumber(device, overheat);
    expect(apiReads(device)).toEqual(['heating.evaporators.0.sensors.temperature.overheat']);
    clock.now += 1;
    await featureCards.readNumber(device, overheat);
    expect(apiReads(device)).toHaveLength(2);
  });

  test('reuses a value for 1.5 of the device\'s own update interval, not the automatic one', async () => {
    const { device } = await heatPump();
    // The automatic interval would be 2 minutes; this device updates every 30
    device.driver._calculatePollInterval = jest.fn((polled) => (polled === device ? 30 * MINUTE : 2 * MINUTE));
    const overheat = choice('heating.evaporators.0.sensors.temperature.overheat');
    await featureCards.readNumber(device, overheat);
    clock.now += 45 * MINUTE;
    await featureCards.readNumber(device, overheat);
    expect(apiReads(device)).toHaveLength(1);
    clock.now += 1;
    await featureCards.readNumber(device, overheat);
    expect(apiReads(device)).toHaveLength(2);
    expect(device.driver._calculatePollInterval).toHaveBeenCalledWith(device);
  });

  test('a read refused for an expired login says Repair in Homey\'s language', async () => {
    const { device } = await heatPump();
    device.homey.__ = (key) => key.split('.').reduce((node, part) => node?.[part], nl);
    const expired = Object.assign(new Error('Viessmann HTTP 401: Authentication failed, open the device and choose Repair'), { status: 401 });
    device.oAuth2Client.getFeatures.mockRejectedValueOnce(expired);
    const error = await featureCards.readNumber(device, choice('heating.evaporators.0.sensors.temperature.overheat')).catch((caught) => caught);
    expect(error).toEqual(expect.objectContaining({ message: nl.errors.repair, status: 401, cause: expired }));
  });

  test('reads any property of a feature, also on the device\'s other heating circuit', async () => {
    const { device } = await polledFixtureDevice({ clock, fixture: 'pyvicare/Vitocal250A_TwoCircuits.json', heatingCircuitId: '1' });
    const levels = choice('heating.circuits.0.temperature.levels', 'max');
    const { number } = await featureCards.readNumber(device, levels);
    expect(typeof number).toBe('number');
    expect(apiReads(device)).toEqual(['heating.circuits.1.temperature.levels']);
  });

  test('as text: strings as they are, numbers and booleans as text', async () => {
    const { device } = await heatPump();
    await expect(featureCards.readText(device, choice('heating.circuits.0.circulation.pump', 'status'))).resolves.toEqual({ text: 'on' });
    await expect(featureCards.readText(device, choice('heating.dhw.temperature.main'))).resolves.toEqual({ text: '45' });
    await expect(featureCards.readText(device, choice('heating.dhw.oneTimeCharge', 'active'))).resolves.toEqual({ text: 'false' });
  });

  test('lists and objects become JSON text', async () => {
    const { device } = await heatPump();
    const { text } = await featureCards.readText(device, choice('heating.circuits.0.heating.schedule', 'entries'));
    expect(JSON.parse(text)).toEqual(expect.any(Object));
  });

  test('fails clearly when the value is missing, not a number or unknown', async () => {
    const { device } = await heatPump();
    await expect(featureCards.readNumber(device, choice('heating.circuits.0.circulation.pump', 'status')))
      .rejects.toThrow('The value of heating.circuits.0.circulation.pump is not a number.');
    await expect(featureCards.readNumber(device, choice('heating.dhw.temperature.main', 'nothing')))
      .rejects.toThrow('heating.dhw.temperature.main has no value nothing.');
    await expect(featureCards.readNumber(device, choice('heating.does.not.exist')))
      .rejects.toThrow('The device does not report heating.does.not.exist.');
    await expect(featureCards.readNumber(device, undefined)).rejects.toThrow('Choose an entry from the list.');
    featureCards.recordFeatures(device, { data: [{ feature: 'x.y', isEnabled: true, properties: { value: { type: 'number', value: null } } }] });
    await expect(featureCards.readNumber(device, choice('x.y'))).rejects.toThrow('No current value from Viessmann yet');
  });
});

describe('choosing a value', () => {
  test('lists the device\'s values from one complete read, reused for an hour', async () => {
    const { device } = await heatPump();
    const all = await featureCards.valueChoices(device, '');
    expect(all.length).toBe(50);
    const outside = await featureCards.valueChoices(device, 'sensors temperature outside');
    expect(outside).toEqual([expect.objectContaining({
      name: 'heating.sensors.temperature.outside',
      description: '-3.2 celsius',
      path: 'heating.sensors.temperature.outside',
      property: 'value',
    }), expect.objectContaining({ name: 'heating.sensors.temperature.outside · status' })]);
    expect(apiReads(device)).toEqual(['all']);
    clock.now += 59 * MINUTE;
    await featureCards.valueChoices(device, 'outside');
    expect(apiReads(device)).toEqual(['all']);
    clock.now += MINUTE + 1;
    await featureCards.valueChoices(device, 'outside');
    expect(apiReads(device)).toEqual(['all', 'all']);
  });

  test('overlapping queries while someone types share one complete read', async () => {
    const { device } = await heatPump();
    const queries = ['o', 'ou', 'out', 'outs'].map((query) => featureCards.valueChoices(device, query));
    const results = await Promise.all(queries);
    expect(apiReads(device)).toEqual(['all']);
    expect(results[3].length).toBeGreaterThan(0);
    // A value read while a complete read runs waits for it instead of making its own call
    clock.now += 61 * MINUTE;
    const listing = featureCards.valueChoices(device, 'outside');
    const overheat = featureCards.readNumber(device, choice('heating.evaporators.0.sensors.temperature.overheat'));
    await Promise.all([listing, overheat]);
    expect(apiReads(device)).toEqual(['all', 'all']);
  });

  test('a failed complete read fails the waiting queries, and the next query reads again', async () => {
    const { device } = await heatPump();
    device.oAuth2Client.getFeatures.mockRejectedValueOnce(new Error('HTTP 503'));
    const queries = [featureCards.valueChoices(device, 'a'), featureCards.valueChoices(device, 'b')];
    await expect(Promise.all(queries)).rejects.toThrow('HTTP 503');
    expect(apiReads(device)).toEqual(['all']);
    await expect(featureCards.valueChoices(device, 'outside')).resolves.not.toEqual([]);
    expect(apiReads(device)).toEqual(['all', 'all']);
  });

  test('overlapping reads of the same value share one call', async () => {
    const { device } = await heatPump();
    const overheat = choice('heating.evaporators.0.sensors.temperature.overheat');
    await Promise.all([featureCards.readNumber(device, overheat), featureCards.readNumber(device, overheat)]);
    expect(apiReads(device)).toEqual(['heating.evaporators.0.sensors.temperature.overheat']);
  });

  test('the number card lists numbers only; properties other than value are named', async () => {
    const { device } = await heatPump();
    const curve = await featureCards.valueChoices(device, 'heating.curve', { numbers: true });
    expect(curve.map((item) => item.name)).toEqual(['heating.circuits.0.heating.curve · shift', 'heating.circuits.0.heating.curve · slope']);
    const pump = await featureCards.valueChoices(device, 'circulation.pump', { numbers: true });
    expect(pump).toEqual([]);
  });

  test('an extended poll counts as a complete read', async () => {
    const { device, dump } = await heatPump();
    await device.onFeaturesUpdated(JSON.parse(JSON.stringify(dump)), true);
    await featureCards.valueChoices(device, 'outside');
    expect(apiReads(device)).toStrictEqual([]);
  });

  test('shows the device\'s real heating circuit', async () => {
    const { device } = await polledFixtureDevice({ clock, fixture: 'pyvicare/Vitocal250A_TwoCircuits.json', heatingCircuitId: '1' });
    const names = (await featureCards.valueChoices(device, 'heating.circuits.')).map((item) => item.name);
    expect(names.length).toBeGreaterThan(0);
    expect(names.filter((name) => !/^heating\.circuits\.1[. ]/.test(name))).toEqual([]);
  });
});

describe('commands', () => {
  test('lists the executable commands with their parameters', async () => {
    const { device } = await heatPump();
    const [curve] = featureCards.commandChoices(device, 'setCurve');
    expect(curve).toEqual({
      name: 'heating.circuits.0.heating.curve · setCurve',
      description: 'slope: number 0–3.5 step 0.1, shift: number -15–40 step 1',
      path: 'heating.circuits.0.heating.curve',
      command: 'setCurve',
    });
    const names = featureCards.commandChoices(device, '').map((item) => item.name);
    expect(names).toContain('heating.dhw.oneTimeCharge · activate');
    expect(names).not.toContain('device.serial · setPrin');
    expect(featureCards.commandChoices(device, 'oneTimeCharge activate')[0].description).toBe('{}');
  });

  test('runs a command, checked against the device\'s limits, on the device\'s circuit', async () => {
    const { device } = await heatPump();
    const [curve] = featureCards.commandChoices(device, 'setCurve');
    await featureCards.runCommand(device, curve, ' {"slope": 1.1, "shift": 2} ');
    expect(device.oAuth2Client.executeCommand).toHaveBeenCalledWith(expect.objectContaining({
      feature: 'heating.circuits.0.heating.curve', command: 'setCurve', body: { slope: 1.1, shift: 2 },
    }));
    const [activate] = featureCards.commandChoices(device, 'oneTimeCharge activate');
    await featureCards.runCommand(device, activate, '');
    expect(device.oAuth2Client.executeCommand).toHaveBeenLastCalledWith(expect.objectContaining({ command: 'activate', body: {} }));
  });

  test('refuses what it cannot send, before sending anything', async () => {
    const { device } = await heatPump();
    const [curve] = featureCards.commandChoices(device, 'setCurve');
    await expect(featureCards.runCommand(device, curve, '{slope: 1}')).rejects.toThrow('The parameters must be a JSON object');
    await expect(featureCards.runCommand(device, curve, '[1]')).rejects.toThrow('The parameters must be a JSON object');
    await expect(featureCards.runCommand(device, curve, '{"slope": 1, "shift": 2, "speed": 3}'))
      .rejects.toThrow('The command has no parameter speed.');
    await expect(featureCards.runCommand(device, curve, '{"slope": 9, "shift": 2}')).rejects.toThrow('The value of slope is outside the range the heating system accepts.');
    await expect(featureCards.runCommand(device, curve, '{"shift": 2}')).rejects.toThrow('The command needs a value for slope.');
    await expect(featureCards.runCommand(device, { name: 'x' }, '{}')).rejects.toThrow('Choose an entry from the list.');
    device._commands = undefined;
    await expect(featureCards.runCommand(device, curve, '{"slope": 1, "shift": 2}')).rejects.toThrow('The commands of the device are not known yet');
    expect(device.oAuth2Client.executeCommand).not.toHaveBeenCalled();
    expect(device._writeLimiters?.command?.times ?? []).toEqual([]);
  });

  test('at most 30 commands per hour', async () => {
    const { device } = await heatPump();
    const [activate] = featureCards.commandChoices(device, 'oneTimeCharge activate');
    // A minute apart: the account's limit of 20 writes per 10 minutes (writeQuota.js) never applies
    for (let i = 0; i < 30; i++) {
      await featureCards.runCommand(device, activate, '{}');
      clock.now += MINUTE;
    }
    await expect(featureCards.runCommand(device, activate, '{}')).rejects.toThrow('at most 30 per hour');
  });

  test('a write the account cannot spare uses no write of the hour; one Viessmann refuses does', async () => {
    const { device } = await heatPump();
    const [activate] = featureCards.commandChoices(device, 'oneTimeCharge activate');
    const window = ApiQuota.for(device.homey).writeWindow(device.getStoreValue('OAuth2SessionId'));
    for (let i = 0; i < WRITE_BURST_LIMIT; i++) window.take();
    await expect(featureCards.runCommand(device, activate, '{}')).rejects.toMatchObject({ code: 'write_burst' });
    expect(device.oAuth2Client.executeCommand).not.toHaveBeenCalled();
    expect(device._writeLimiters.command.times).toEqual([]);

    // Sent and refused by Viessmann: it used an API call, so it counts
    clock.now += 11 * MINUTE;
    device.oAuth2Client.executeCommand.mockResolvedValueOnce({ data: { success: false, reason: 'DEVICE_BUSY' } });
    await expect(featureCards.runCommand(device, activate, '{}')).rejects.toThrow('DEVICE_BUSY');
    expect(device._writeLimiters.command.times).toHaveLength(1);
  });
});
