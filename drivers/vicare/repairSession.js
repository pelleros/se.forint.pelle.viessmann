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

// Repair (login_oauth2 in driver.compose.json) is homey-oauth2app's: it logs in, starts the device
// again with the new login and says that all went well. The browser may still be logged in to
// Viessmann, so the login can go through by itself with the same account as before, and nothing is
// repaired when that account does not own the Client ID. So Repair ends with what the device's
// first poll with the new login says: that account problem as Repair's error, or else success. It
// makes no API call of its own.

const { apiStateMessage } = require('../../lib/errorMessages');
const { apiErrorState, API_STATES } = require('../../lib/apiError');

// Repair waits at most this long for the first poll; a problem found later shows on the device
const FIRST_POLL_WAIT = 10 * 1000;

/**
 * Waits for a promise, but not longer than `ms`. Never rejects.
 * @param {any} homey
 * @param {Promise<unknown> | undefined} promise
 * @param {number} ms
 * @returns {Promise<void>}
 */
async function settledWithin(homey, promise, ms) {
  let timer;
  await Promise.race([
    Promise.resolve(promise).catch(() => {}),
    new Promise((resolve) => {
      timer = homey.setTimeout(resolve, ms);
    }),
  ]);
  homey.clearTimeout(timer);
}

/**
 * Why the new login does not help the repaired device, in the user's language, or null.
 * @param {any} pollHost the ViCare driver, which polls for every device (driver.js)
 * @param {any} device started again with the new login
 * @returns {Promise<string | null>}
 */
async function loginProblem(pollHost, device) {
  await settledWithin(pollHost.homey, device._firstPoll, FIRST_POLL_WAIT);
  const error = pollHost.lastPollError(device.getPollingKey());
  return apiErrorState(error) === API_STATES.CLIENT_NOT_OWNED ? apiStateMessage(pollHost.homey, error) : null;
}

/**
 * Runs the SDK's onRepair with its 'authorized' (the login worked, Repair is done) held until the
 * repaired device's first poll has answered, and replaced by the error when there is a loginProblem.
 * @param {any} socket the repair session
 * @param {any} device
 * @param {{ sdkOnRepair: () => Promise<void> | void, getPollHost: () => any, onError: (...args: any[]) => void }} options
 * @returns {Promise<void>}
 */
async function repairDevice(socket, device, { sdkOnRepair, getPollHost, onError }) {
  const emit = socket.emit.bind(socket);
  socket.emit = async (/** @type {string} */ event, /** @type {unknown[]} */ ...args) => {
    if (event !== 'authorized') return emit(event, ...args);
    let problem = null;
    try {
      problem = await loginProblem(getPollHost(), device);
    } catch (error) {
      onError('Could not check the repaired login:', error);
    }
    return problem ? emit('error', problem) : emit(event, ...args);
  };
  await sdkOnRepair();
}

module.exports = { repairDevice, FIRST_POLL_WAIT };
