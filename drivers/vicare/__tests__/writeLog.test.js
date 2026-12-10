/* eslint-env jest */

'use strict';

// The log line of a write from Homey (writeLog.js); the lines of real writes are tested in
// extraDevices.test.js.

const {
  loggedWrite, logUnchanged, noteCommand, commandText,
} = require('../writeLog');

const device = () => ({ log: jest.fn() });

test('a command shows its value, its named values, or its feature', () => {
  expect(commandText('heating.circuits.0.operating.modes.active', 'setMode', { mode: 'dhw' })).toBe('setMode dhw');
  expect(commandText('heating.circuits.0.heating.curve', 'setCurve', { slope: 1.4, shift: 2 })).toBe('setCurve slope=1.4 shift=2');
  expect(commandText('heating.circuits.0.operating.programs.comfortHeating', 'activate', {})).toBe('activate comfortHeating');
  expect(commandText('heating.dhw.oneTimeCharge', 'activate', undefined)).toBe('activate oneTimeCharge');
  const long = commandText('x', 'run', { body: 'a'.repeat(100) });
  expect(long.length).toBeLessThan(50);
  expect(long.endsWith('…')).toBe(true);
});

test('the write\'s result and error pass through unchanged, with one line each', async () => {
  const target = device();
  await expect(loggedWrite(target, 'target_temperature', 21, async () => {
    noteCommand('heating.circuits.0.operating.programs.normal', 'setTemperature', { targetTemperature: 21 })();
    return true;
  })).resolves.toBe(true);
  const error = Object.assign(new Error('refused'), { status: 409 });
  await expect(loggedWrite(target, 'thermostat_mode', 'off', async () => {
    noteCommand('heating.circuits.0.operating.modes.active', 'setMode', { mode: 'dhw' });
    throw error;
  })).rejects.toBe(error);
  await expect(loggedWrite(target, 'thermostat_mode', 'off', async () => {
    throw new Error('network');
  })).rejects.toThrow('network');
  logUnchanged(target, 'thermostat_mode', 'heat');
  expect(target.log.mock.calls.map(([line]) => line)).toEqual([
    '[write] target_temperature 21 → setTemperature 21',
    '[write] thermostat_mode off → setMode dhw failed (HTTP 409)',
    '[write] thermostat_mode off: nothing sent (error)',
    '[write] thermostat_mode heat: unchanged, nothing sent',
  ]);
});

test('outside a write from Homey (polls, Flows, temporary changes) nothing is noted', () => {
  expect(() => noteCommand('heating.dhw.oneTimeCharge', 'activate', {})()).not.toThrow();
});
