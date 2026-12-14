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

// The hot water hygiene function's Flow action: run it now (`activate`), through commands.js
// like every other write. The heating system heats the hot water to the hygiene temperature set
// on it, and ends the run by itself. Viessmann takes the command only while the function is
// switched on; the app never switches it on or off (that is done in the ViCare app), so while it
// is off the card says so instead of sending. A run shown as running is left alone.

const { PATHS } = require('./config');
const { checkFeatureCommand, sendFeatureCommand } = require('./commands');
const { userError } = require('./userErrors');
const { takeWrite } = require('./writeLimits');
const { knownFeatures } = require('./featureCards');
const { shownIsCurrent } = require('./echoGuard');

const HYGIENE = PATHS.HOT_WATER_HYGIENE;
const RUNNING = 'measure_dhw_active.hygiene';
const COMMAND = 'activate';

/**
 * Whether the hygiene function is switched off: the feature's `enabled` as the device last
 * reported it, else (no report yet) its commands, where only `enable` can run while it is off.
 * False when neither tells. Pure.
 * @param {Record<string, any> | undefined} feature the hygiene feature as last reported
 * @param {Record<string, any> | undefined} commands its command metadata
 * @returns {boolean}
 */
function isSwitchedOff(feature, commands) {
  const enabled = feature?.properties?.enabled?.value;
  if (typeof enabled === 'boolean') return !enabled;
  return commands?.enable?.isExecutable === true && commands?.[COMMAND]?.isExecutable === false;
}

/**
 * Runs the hot water hygiene function now. Throws the user's text when the function is switched
 * off, the command cannot run now or the card's hourly limit is reached; sends nothing while the
 * device shows a run and that is current (echoGuard.js).
 * @param {any} device
 * @param {{ now?: () => number }} [options]
 */
async function runHygiene(device, { now = Date.now } = {}) {
  const feature = knownFeatures(device).find((known) => known?.feature === HYGIENE);
  const commands = device._commands?.[HYGIENE];
  if (isSwitchedOff(feature, commands)) throw userError(device, 'hygiene_switched_off');
  if (device.getCapabilityValue(RUNNING) === true && shownIsCurrent(device, [RUNNING])) {
    device.log('Hot water hygiene is already running; nothing sent');
    return;
  }
  checkFeatureCommand(device, HYGIENE, COMMAND, {});
  takeWrite(device, 'hotWaterHygiene', now);
  await sendFeatureCommand(device, HYGIENE, COMMAND, {});
}

module.exports = { runHygiene, isSwitchedOff, RUNNING };
