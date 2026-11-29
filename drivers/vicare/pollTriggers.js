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

// The trigger cards of a poll fire once all of its values are shown, so a Flow a trigger starts
// reads the same poll in every tag: the status text with the operating state, the problem alarm
// with a fault. While a poll's response is applied (featureUpdates.js on the ViCare device,
// onSharedFeatures on an extra device), the triggers it asks for are held, in order, and fired at
// the end. AsyncLocalStorage keeps them with their poll; a write, the event log or anything else
// outside a poll fires its triggers at once. Homey's own cards of its system capabilities fire
// when Homey sets the value, as before.

const { AsyncLocalStorage } = require('async_hooks');

/** @type {AsyncLocalStorage<Array<() => Promise<unknown>>>} the triggers of the poll being applied */
const HELD = new AsyncLocalStorage();

/**
 * Applies a poll's response with `apply`, then fires the triggers it asked for, in order (also
 * when applying failed half-way: the values shown so far keep their triggers, as before). A
 * trigger that fails is passed to `onError`; the others still fire.
 * @template T
 * @param {() => Promise<T>} apply
 * @param {(error: unknown) => void} onError
 * @returns {Promise<T>}
 */
async function applyingPoll(apply, onError) {
  /** @type {Array<() => Promise<unknown>>} */
  const held = [];
  try {
    return await HELD.run(held, apply);
  } finally {
    for (const fire of held) {
      try {
        await fire();
      } catch (error) {
        onError(error);
      }
    }
  }
}

/**
 * Fires triggers now, or after the values of the poll being applied.
 * @param {() => Promise<unknown>} fire
 * @returns {Promise<void>}
 */
async function fireAfterPoll(fire) {
  const held = HELD.getStore();
  if (held) {
    held.push(fire);
    return;
  }
  await fire();
}

module.exports = { applyingPoll, fireAfterPoll };
