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

// Whether a request from Homey (a capability listener: the device view, voice, Google Home, the
// Matter bridge, Homey's own Flow cards) only repeats the value the device shows. It does while
// that value is current: a poll or a write showed it less than ECHO_WINDOW ago. Then nothing is
// sent, so a bridge or voice assistant repeating a value costs no API call. Later, Homey's copy
// may be behind a change made in the ViCare app or on the panel, and the request is sent (one
// call; a write that would find the value in effect sends it again, `shownMayBeBehind`). The app's
// own Flow cards follow the same rule where they would send nothing for a value in effect
// (capabilityWrites.writeCapability, heatingCurve.writeCurve, boost.js). The ViCare device and the
// extra devices use it alike.

const { sameValue } = require('./writeChecks');

// How long a value a poll or a write showed counts as current
const ECHO_WINDOW = 60 * 1000;

/**
 * Notes when a write showed these (configured or derived) capabilities on the device
 * (capabilityWrites.showWrittenValues).
 * @param {{ _writtenAt?: Map<string, number> }} device
 * @param {string[]} capabilityNames
 * @param {number} [now]
 */
function noteWritten(device, capabilityNames, now = Date.now()) {
  if (!(device._writtenAt instanceof Map)) device._writtenAt = new Map();
  for (const name of capabilityNames) device._writtenAt.set(name, now);
}

/**
 * Whether the values the device shows for these (configured or derived) capabilities are current:
 * a poll, or a write of one of them, showed them less than ECHO_WINDOW ago.
 * @param {{ _writtenAt?: Map<string, number>, getMonitor?: () => any }} device
 * @param {string[]} capabilityNames
 * @param {number} [now]
 * @returns {boolean}
 */
function shownIsCurrent(device, capabilityNames, now = Date.now()) {
  const shownAt = [...capabilityNames.map((name) => device._writtenAt?.get(name)), device.getMonitor?.()?.health?.lastUpdateAt];
  return shownAt.some((at) => typeof at === 'number' && now - at < ECHO_WINDOW);
}

/**
 * Whether a request only repeats the value the device shows while that value is current: the
 * same value (numbers within rounding), shown by a poll or a write less than ECHO_WINDOW ago.
 * @param {{ getCapabilityValue: (name: string) => any, _writtenAt?: Map<string, number>,
 *   getMonitor?: () => any }} device
 * @param {string} capabilityName the capability asked for
 * @param {any} value
 * @param {{ writtenName?: string, now?: number }} [options] `writtenName`: the configured
 *   capability a write of it goes through (extra devices)
 * @returns {boolean}
 */
function isEcho(device, capabilityName, value, { writtenName = capabilityName, now = Date.now() } = {}) {
  return sameValue(value, device.getCapabilityValue(capabilityName)) && shownIsCurrent(device, [writtenName], now);
}

module.exports = {
  isEcho, shownIsCurrent, noteWritten, ECHO_WINDOW,
};
