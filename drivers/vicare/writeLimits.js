/*
 *
 *  Copyright (C) 2024 Per Rosengren
 *  This file is part of se.forint.pelle.viessmann project.
 *
 *  se.forint.pelle.viessmann project is free software: you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation, either version 3 of the License, or
 *  (at your option) any later version.
 *
 *  se.forint.pelle.viessmann project is distributed in the hope that it will be useful,
 *  but WITHOUT ANY WARRANTY; without even the implied warranty of
 *  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 *  GNU General Public License for more details.
 *
 *  You should have received a copy of the GNU General Public License
 *  along with se.forint.pelle.viessmann project.  If not, see <http://www.gnu.org/licenses/>.
 *
 */

// @ts-check

'use strict';

// Whether a Flow card may write to the heating controller now. The limits stop runaway Flows
// (a Flow that fires far more often than intended); normal use, such as a PV-surplus Flow every
// 5 minutes, stays well below them. One sliding window per device and kind of write, per hour
// (lib/rateLimiter.js), kept in memory.
//
// A card runs its write in limitedWrite: refused at once when the hourly limit is reached, and
// counted only when its first command is sent (commands.js → claimLimitedWrite, after the
// command's own checks and the account's allowance), so a write refused before sending never
// uses up one. A write that was sent counts, also when Viessmann refuses it: it used an API
// call. One card write of several commands counts once. Restoring a temporary change is never
// limited. A new kind of write is one entry in WRITE_LIMITS. The Viessmann account's daily quota
// and burst limit apply to every write, also from the device view, so they are in commands.js
// (writeQuota.js).

const { AsyncLocalStorage } = require('async_hooks');
const RateLimiter = require('../../lib/rateLimiter');
const { tryAgainIn } = require('../../lib/errorMessages');
const { userError } = require('./userErrors');

const HOUR = 60 * 60 * 1000;

/**
 * Writes per hour, by kind.
 * @type {Readonly<Record<string, number>>}
 */
const WRITE_LIMITS = Object.freeze({
  heatingCurve: 12,
  hotWaterBoost: 12,
  hotWaterCharge: 12,
  hotWaterHygiene: 12,
  operatingModeBoost: 12,
  hotWaterOnce: 12,
  command: 30,
});

/**
 * @typedef {import('./userErrors').MessageDevice & { _writeLimiters?: Record<string, RateLimiter> }} WriteDevice
 * @typedef {{ device: WriteDevice, kind: string, now: () => number, counted: boolean }} LimitedWrite
 */

/** @type {AsyncLocalStorage<LimitedWrite>} the card write a command is sent for */
const limitedWrites = new AsyncLocalStorage();

/**
 * The device's hourly window for `kind`.
 * @param {WriteDevice} device
 * @param {string} kind
 * @param {() => number} now
 * @returns {RateLimiter}
 */
function limiterFor(device, kind, now) {
  const limit = WRITE_LIMITS[kind];
  if (!limit) throw new Error(`No write limit for "${kind}"`);
  if (!device._writeLimiters) device._writeLimiters = {};
  if (!device._writeLimiters[kind]) device._writeLimiters[kind] = new RateLimiter(limit, HOUR, now);
  return device._writeLimiters[kind];
}

/**
 * Throws the user's text, counting nothing, when the device has reached its hourly limit for
 * `kind`.
 * @param {WriteDevice} device
 * @param {string} kind a key of WRITE_LIMITS
 * @param {() => number} [now]
 */
function checkWrite(device, kind, now = Date.now) {
  const wait = limiterFor(device, kind, now).waitTime();
  if (wait > 0) throw userError(device, 'rate_limited', { limit: WRITE_LIMITS[kind], retry: tryAgainIn(device.homey, wait) });
}

/**
 * Runs a Flow card's write of `kind`: refused at once when the device has reached its hourly
 * limit, and counted when `run` sends its first command (claimLimitedWrite).
 * @template T
 * @param {WriteDevice} device
 * @param {string} kind a key of WRITE_LIMITS
 * @param {() => Promise<T>} run
 * @param {() => number} [now]
 * @returns {Promise<T>}
 */
async function limitedWrite(device, kind, run, now = Date.now) {
  checkWrite(device, kind, now);
  return limitedWrites.run({
    device, kind, now, counted: false,
  }, run);
}

/**
 * For commands.js, right before a command is sent: throws the user's text when the card write it
 * belongs to has reached its hourly limit meanwhile; otherwise returns the function that counts
 * that write (once per limitedWrite). Undefined outside a card write, or once it is counted.
 * @returns {(() => void) | undefined}
 */
function claimLimitedWrite() {
  const write = limitedWrites.getStore();
  if (!write || write.counted) return undefined;
  checkWrite(write.device, write.kind, write.now);
  return () => {
    limiterFor(write.device, write.kind, write.now).take();
    write.counted = true;
  };
}

module.exports = {
  WRITE_LIMITS, checkWrite, limitedWrite, claimLimitedWrite,
};
