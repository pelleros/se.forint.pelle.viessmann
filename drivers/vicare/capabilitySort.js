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

// The maintenance action "Sort values": gives a device the capability order a newly added device
// gets (config/order.js). Homey shows capabilities in the order they were added, so each
// capability from the first one out of place on is removed and added again, one at a time with a
// short pause, with its options and last value. Insights history and Flows stay (tested on a dev
// twin); deviceMonitor.js runs it in the background.

const { featureMapper } = require('./featureMapper');
const { capabilityRank } = require('./derivedCapabilities');
const { CAPABILITY_ORDER } = require('./config');
const { capabilityOptionsOf, configuredOptions } = require('./capabilitySetup');

// The pause after each capability moved: many changes at once are said to make apps crash
const STEP_PAUSE = 500;

/**
 * The order a device's capabilities have on a newly added device: the order of new devices
 * (`produced`, from featureMapper.capabilitiesFor), and a capability it does not produce by the
 * place of its entry in CAPABILITY_ORDER, after those of the same place. Pure.
 * @param {string[]} current the device's capabilities, in their order now
 * @param {string[]} produced the capabilities a new device gets from the stored features, in order
 * @param {readonly string[]} [order] CAPABILITY_ORDER
 * @returns {string[]}
 */
function targetOrder(current, produced, order = CAPABILITY_ORDER) {
  /** @type {Map<string, number>} */
  const place = new Map();
  for (const name of produced) if (!place.has(name)) place.set(name, place.size);
  /** @param {string} name */
  const key = (name) => [capabilityRank(name, /** @type {string[]} */ (order)), place.get(name) ?? Number.MAX_SAFE_INTEGER, current.indexOf(name)];
  return [...current].sort((a, b) => {
    const [ka, kb] = [key(a), key(b)];
    return (ka[0] - kb[0]) || (ka[1] - kb[1]) || (ka[2] - kb[2]);
  });
}

/**
 * The capabilities to move, in the order to move them: from the first one out of place on, in
 * the target order (each one moved goes last, so the rest ends up in order). Empty when the order
 * is right. Pure.
 * @param {string[]} current
 * @param {string[]} target the same capabilities in the order wanted
 * @returns {string[]}
 */
function sortPlan(current, target) {
  const first = current.findIndex((name, index) => name !== target[index]);
  return first < 0 ? [] : target.slice(first);
}

/**
 * The capabilities of a device in the order now, the order wanted and what to move.
 * @param {any} device the ViessmannDevice
 * @returns {{ current: string[], target: string[], plan: string[] }}
 */
function planFor(device) {
  const current = device.getCapabilities();
  const produced = featureMapper.capabilitiesFor(device._features || [], device.getRoles(), device.getEnabledGroups(), device._constraints)
    .map(({ capability }) => capability.capabilityName);
  const target = targetOrder(current, produced);
  return { current, target, plan: sortPlan(current, target) };
}

/**
 * Waits on Homey's timer (cleared when the app stops), or a plain one without it.
 * @param {any} device
 * @param {number} ms
 * @returns {Promise<void>}
 */
function wait(device, ms) {
  const timer = typeof device.homey?.setTimeout === 'function' ? device.homey.setTimeout.bind(device.homey) : setTimeout;
  return new Promise((resolve) => {
    timer(resolve, ms);
  });
}

/**
 * The options a start gives a capability whose options Homey does not give, or null when there
 * are none (it then keeps Homey's own). Logged.
 * @param {any} device the ViessmannDevice
 * @param {string} name
 * @param {string} step the log prefix
 * @returns {Record<string, any> | null}
 */
function startOptions(device, name, step) {
  try {
    const options = configuredOptions(device, name);
    device.log(step, options ? 'options not readable, using the configured ones' : 'options not readable and none configured');
    return options;
  } catch (error) {
    device.error(step, 'options not readable and not configurable:', error);
    return null;
  }
}

/**
 * Moves the capabilities of the plan one at a time: removes it, adds it again (last), and gives
 * it back its options (before adding too, as a new capability gets them) and its last value
 * (without firing the app's triggers). A capability that cannot be added again is tried once
 * more; if that fails too, moving stops (the next start adds what is missing). Logs every step.
 * @param {any} device the ViessmannDevice
 * @param {string[]} plan
 * @param {{ pause?: number }} [options]
 * @returns {Promise<string[]>} the capabilities moved
 */
async function moveCapabilities(device, plan, { pause = STEP_PAUSE } = {}) {
  /** @type {string[]} */
  const moved = [];
  for (const [index, name] of plan.entries()) {
    if (device._uninitialized) {
      device.log('Sort values: the device was removed, stopping');
      break;
    }
    const step = `Sort values ${index + 1}/${plan.length} ${name}:`;
    // The options Homey has, else those a start gives it; never empty options, which would drop
    // its title, limits and values until the next start
    const options = capabilityOptionsOf(device, name) || startOptions(device, name, step);
    const value = device.getCapabilityValue(name);
    device.log(step, 'removing');
    await device.removeCapability(name);
    if (options) {
      try {
        await device.setCapabilityOptions(name, options);
      } catch (error) {
        device.log(step, 'options before adding not taken:', error instanceof Error ? error.message : error);
      }
    }
    device.log(step, 'adding');
    try {
      await device.addCapability(name);
    } catch (error) {
      device.error(step, 'could not add it, trying once more:', error);
      await wait(device, pause);
      await device.addCapability(name);
    }
    if (options) await device.setCapabilityOptions(name, options);
    if (value !== null && value !== undefined) await device.setCapabilityValue(name, value);
    device.log(step, 'done', value === null || value === undefined ? '(no value)' : '(value restored)');
    moved.push(name);
    if (pause > 0 && index < plan.length - 1) await wait(device, pause);
  }
  return moved;
}

module.exports = {
  targetOrder, sortPlan, planFor, moveCapabilities, STEP_PAUSE,
};
