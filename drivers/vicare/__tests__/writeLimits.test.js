/* eslint-env jest */

'use strict';

// lib/errorMessages.js (translations) loads homey-oauth2app through lib/apiError.js
// eslint-disable-next-line global-require
jest.mock('homey-oauth2app', () => require('../../../test/helpers/fakeHomeyOAuth2App'));

const {
  WRITE_LIMITS, checkWrite, limitedWrite, claimLimitedWrite,
} = require('../writeLimits');

// A card write that sends one command (as commands.js does right before sending)
const send = () => claimLimitedWrite()?.();

test('the limits per hour stop runaway Flows, not a Flow every 5 minutes', () => {
  expect(WRITE_LIMITS).toEqual({
    heatingCurve: 12, hotWaterBoost: 12, hotWaterCharge: 12, hotWaterHygiene: 12, operatingModeBoost: 12, hotWaterOnce: 12, command: 30,
  });
});

test('counts per device and kind, and says when the next write is possible', async () => {
  let now = 0;
  const clock = () => now;
  const first = {};
  const second = {};
  // A runaway Flow: a write every 4 minutes
  for (let i = 0; i < WRITE_LIMITS.hotWaterBoost; i++) {
    await limitedWrite(first, 'hotWaterBoost', async () => send(), clock);
    now += 4 * 60 * 1000;
  }
  // At 48 minutes; the first write leaves the window at 60
  await expect(limitedWrite(first, 'hotWaterBoost', async () => send(), clock)).rejects.toThrow('(at most 12 per hour). Try again in 12 minutes.');
  // Under a minute to wait: one minute, in the singular
  now = 59 * 60 * 1000 + 30 * 1000;
  expect(() => checkWrite(first, 'hotWaterBoost', clock)).toThrow('(at most 12 per hour). Try again in 1 minute.');
  now = 60 * 60 * 1000;
  expect(() => checkWrite(first, 'hotWaterBoost', clock)).not.toThrow();
  expect(() => checkWrite(first, 'hotWaterCharge', clock)).not.toThrow();
  expect(() => checkWrite(second, 'hotWaterBoost', clock)).not.toThrow();
});

test('a write counts only when a command is sent, and once for several commands', async () => {
  const device = {};
  // Refused before sending (a value outside the limits, the account's allowance)
  await expect(limitedWrite(device, 'command', async () => {
    throw new Error('refused');
  })).rejects.toThrow('refused');
  expect(device._writeLimiters.command.times).toEqual([]);
  // Nothing to send
  await limitedWrite(device, 'command', async () => {});
  expect(device._writeLimiters.command.times).toEqual([]);
  // Two commands of one card write
  await limitedWrite(device, 'command', async () => {
    send();
    send();
  });
  expect(device._writeLimiters.command.times).toHaveLength(1);
  // Outside a card write nothing is counted
  expect(claimLimitedWrite()).toBeUndefined();
  expect(device._writeLimiters.command.times).toHaveLength(1);
});

test('a limit reached while the write waited refuses it at the send', async () => {
  const device = {};
  let claim;
  await limitedWrite(device, 'hotWaterHygiene', async () => {
    for (let i = 0; i < WRITE_LIMITS.hotWaterHygiene; i++) await limitedWrite(device, 'hotWaterHygiene', async () => send());
    claim = () => claimLimitedWrite();
    expect(claim).toThrow('at most 12 per hour');
  });
});

test('a kind without a limit is a programming error', () => {
  expect(() => checkWrite({}, 'nothing')).toThrow('No write limit for "nothing"');
});
