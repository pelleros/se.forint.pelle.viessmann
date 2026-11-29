/* eslint-env jest */

'use strict';

// A request from Homey that only repeats the value the device shows (echoGuard.js): nothing is sent
// while that value is current, a request is sent when Homey's copy may be behind.

const { isEcho, noteWritten, ECHO_WINDOW } = require('../echoGuard');

const NOW = Date.parse('2026-11-29T12:00:00Z');
const device = ({ values = {}, lastUpdateAt = null } = {}) => ({
  getCapabilityValue: (name) => values[name],
  getMonitor: () => ({ health: { lastUpdateAt } }),
});

test('the same value shortly after a poll is an echo; another value never is', () => {
  const polled = device({ values: { target_temperature: 21 }, lastUpdateAt: NOW - 10 * 1000 });
  expect(isEcho(polled, 'target_temperature', 21, { now: NOW })).toBe(true);
  // Numbers within rounding count as the same, as for the write checks
  expect(isEcho(polled, 'target_temperature', 21.001, { now: NOW })).toBe(true);
  expect(isEcho(polled, 'target_temperature', 22, { now: NOW })).toBe(false);
});

test('a value shown longer ago than the window may be behind the heating system: not an echo', () => {
  const stale = device({ values: { thermostat_mode: 'heat' }, lastUpdateAt: NOW - ECHO_WINDOW });
  expect(isEcho(stale, 'thermostat_mode', 'heat', { now: NOW })).toBe(false);
  expect(isEcho(device({ values: { thermostat_mode: 'heat' } }), 'thermostat_mode', 'heat', { now: NOW })).toBe(false);
});

test('a write shown a moment ago makes the same request an echo, by the capability it went through', () => {
  const written = device({ values: { target_temperature: 50 } });
  noteWritten(written, ['target_temperature.hotWater'], NOW - 5 * 1000);
  expect(isEcho(written, 'target_temperature', 50, { now: NOW })).toBe(false);
  expect(isEcho(written, 'target_temperature', 50, { now: NOW, writtenName: 'target_temperature.hotWater' })).toBe(true);
  expect(isEcho(written, 'target_temperature', 50, { now: NOW + ECHO_WINDOW, writtenName: 'target_temperature.hotWater' })).toBe(false);
});
