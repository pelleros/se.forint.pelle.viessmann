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

// The listeners homey-oauth2app's OAuth2Device.onInit adds for a device to its login's OAuth2
// client ('save', 'destroy', 'expired'). Every device of a login shares that client, which lives
// on while one of them remains, and the listeners keep a deleted device in memory with all it
// holds. The library never removes them and does not say which are whose, so a device notes its
// own and removes exactly those when it is deleted (not when it is unloaded: then the app stops).
//
// A device's listeners are the ones that appear on the client between the start of its onInit
// and the start of its onOAuth2Init. The library adds them in between without a pause (no await),
// so no other device can add one meanwhile; when the client is new, the library's own 'destroy'
// listener comes first and the device's last. When that does not hold (another version of the
// library), nothing is noted and nothing is removed: the device stays in memory, as before.

const CLIENT_EVENTS = Object.freeze(['save', 'destroy', 'expired']);

/**
 * @typedef {{ listeners: (event: string) => Function[], removeListener: (event: string, listener: Function) => any }} SharedClient
 * @typedef {{ client: SharedClient | null, listeners: Map<string, Function[]> }} ListenersBefore
 * @typedef {{ client: SharedClient, listeners: Map<string, Function> }} OwnListeners
 */

/**
 * At the start of the device's onInit, before OAuth2Device.onInit: the listeners its login's
 * client has now (none when the library has not made the client yet; it is never made here).
 * Null when that cannot be told.
 * @param {any} device
 * @returns {ListenersBefore | null}
 */
function listenersBefore(device) {
  try {
    const { OAuth2SessionId: sessionId, OAuth2ConfigId: configId } = device.getStore();
    if (!sessionId || !configId) return null;
    const { app } = device.homey;
    const client = app.hasOAuth2Client({ sessionId, configId }) ? app.getOAuth2Client({ sessionId, configId }) : null;
    return { client, listeners: new Map(CLIENT_EVENTS.map((event) => [event, client ? client.listeners(event) : []])) };
  } catch (error) {
    return null;
  }
}

/**
 * At the start of the device's onOAuth2Init, before its first await: the device's own listener
 * for each event, the last one added since `before`. Null when one of them is missing or the
 * device has another client than the one seen before.
 * @param {any} device
 * @param {ListenersBefore | null | undefined} before
 * @returns {OwnListeners | null}
 */
function ownListeners(device, before) {
  try {
    const client = device.oAuth2Client;
    if (!before || typeof client?.listeners !== 'function' || (before.client && before.client !== client)) return null;
    /** @type {Map<string, Function>} */
    const own = new Map();
    for (const event of CLIENT_EVENTS) {
      const seen = before.listeners.get(event) || [];
      const added = client.listeners(event).filter((/** @type {Function} */ listener) => !seen.includes(listener));
      if (added.length === 0) return null;
      own.set(event, added[added.length - 1]);
    }
    return { client, listeners: own };
  } catch (error) {
    return null;
  }
}

/**
 * When the device is deleted: removes its own listeners from the client, and only those. A
 * failure is logged; the device is deleted anyway.
 * @param {any} device
 * @param {OwnListeners | null | undefined} own
 */
function releaseClient(device, own) {
  if (!own) return;
  for (const [event, listener] of own.listeners) {
    try {
      own.client.removeListener(event, listener);
    } catch (error) {
      device.error(`Could not remove the device's ${event} listener from its login:`, error);
    }
  }
}

module.exports = {
  CLIENT_EVENTS, listenersBefore, ownListeners, releaseClient,
};
