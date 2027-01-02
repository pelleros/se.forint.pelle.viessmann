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

// What one read for every followed Viessmann device of a gateway needs to decide, without Homey or
// requests (gatewayReader.js makes the requests, and gatewayPart.js tells whether a device's part of an
// answer counts as its poll):
//   gatewayKey        which devices can be read together (same gateway, same login)
//   withinLength      which of them fit in one request
//   splitByDevice     what each device gets of an answer
//   GatewayRead       whether the gateway's request is used, and when it is tried again after it
//                     was refused

const { isNetworkError } = require('../../lib/http');
const { apiErrorState, isAuthenticationFailure } = require('../../lib/apiError');
const { POLL_TIMEOUT } = require('../../lib/DevicePoller');
const { featureEntries } = require('./heatingCircuit');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

// The longest filter of a gateway request: with it the whole address stays below 6,000 characters
const MAX_FILTER_LENGTH = 5800;
// After a refusal the gateway's request is tried again after an hour, then after twice as long each
// time, at most a day
const FIRST_RETRY = HOUR;
const LONGEST_RETRY = 24 * HOUR;
// How many times in a row a request may fail without a clear reason before the device whose turn it
// is tries its own
const UNCLEAR_LIMIT = 3;
// A device's own request in the same poll starts at the latest this long after the poll did, so
// that it ends (30 seconds at most) before the poll's deadline
const OWN_REQUEST_WITHIN = POLL_TIMEOUT - 40 * 1000;

/**
 * What is read together: the devices with the same key. Undefined for a device that does not know
 * its gateway or its login.
 * @param {any} device a Homey device of any of the app's drivers
 * @returns {string | undefined}
 */
function gatewayKey(device) {
  const sessionId = device?.getStoreValue?.('OAuth2SessionId');
  if (!sessionId || !device._installationId || !device._gatewaySerial) return undefined;
  return `${device._installationId}-${device._gatewaySerial}|${sessionId}`;
}

/**
 * The filter that asks for everything the members need, each name once.
 * @param {{ names: string[] }[]} members
 * @returns {string}
 */
function filterOf(members) {
  return [...new Set(members.flatMap((member) => member.names))].join(',');
}

/**
 * The members that fit in one request; those left out are read on their own. The ones that are
 * read least often anyway (rooms) are left out first.
 * @template {{ names: string[], ownInterval: number }} Member
 * @param {Member[]} members `ownInterval`: how seldom the member asks to be read, 0 for no wish
 * @param {number} [limit]
 * @returns {Member[]}
 */
function withinLength(members, limit = MAX_FILTER_LENGTH) {
  const chosen = [...members].sort((a, b) => a.ownInterval - b.ownInterval);
  while (chosen.length > 1 && filterOf(chosen).length > limit) chosen.pop();
  return members.filter((member) => chosen.includes(member));
}

/**
 * The id of the device a feature belongs to; undefined for a feature of the gateway itself, and for
 * one that names two devices.
 * @param {any} feature
 * @returns {string | undefined}
 */
function deviceOf(feature) {
  const named = feature.deviceId === undefined || feature.deviceId === null ? undefined : String(feature.deviceId);
  const addressed = typeof feature.uri === 'string' ? feature.uri.match(/\/devices\/([^/?#]+)/)?.[1] : undefined;
  if (named !== undefined && addressed !== undefined && named !== addressed) return undefined;
  return named ?? addressed;
}

/**
 * An answer for the gateway as one list of features per device: devices can have features of the
 * same name. Features of no device are left out. Throws for an answer that is no list.
 * @param {any} response
 * @returns {Map<string, any[]>}
 */
function splitByDevice(response) {
  if (!Array.isArray(response?.data)) throw new Error('The answer for the gateway holds no list of features');
  /** @type {Map<string, any[]>} */
  const parts = new Map();
  for (const feature of featureEntries(response.data)) {
    const device = deviceOf(feature);
    if (device === undefined) continue;
    const part = parts.get(device);
    if (part) part.push(feature);
    else parts.set(device, [feature]);
  }
  return parts;
}

/**
 * The features with the names a device asks for itself: what its own request would have given.
 * @param {any[]} features
 * @param {string[]} names
 * @returns {any[]}
 */
function named(features, names) {
  const wanted = new Set(names);
  return features.filter((feature) => wanted.has(feature.feature));
}

/**
 * What a failed gateway request says about the request itself: 'refused' (an answer that says no),
 * 'unclear' (an error of the server, no answer in time, or one that can't be used), or null when
 * the failure has nothing to do with it: no connection, the login, the calls of the day, or the
 * gateway being offline.
 * @param {any} error
 * @returns {'refused' | 'unclear' | null}
 */
function faultOf(error) {
  // Errors of the login say whether it was rejected (lib/apiError.js → tokenError)
  if (isNetworkError(error) || isAuthenticationFailure(error) || typeof error?.authenticationFailed === 'boolean' || apiErrorState(error)) return null;
  const status = Number(error?.status);
  return status >= 400 && status < 500 && status !== 408 ? 'refused' : 'unclear';
}

/** The request for one gateway and login: whether it works, and the one that is running. */
class GatewayRead {

  constructor() {
    // When the gateway was last asked and answered (epoch ms)
    this.askedAt = 0;
    // Failures in a row without a clear reason
    this.unclear = 0;
    // How long the last refusal put the request aside (0: it works, or was never tried)
    this.pause = 0;
    this.asideUntil = 0;
    /** @type {{ asked: any[], answer: Promise<any> } | undefined} the request that is running */
    this.running = undefined;
  }

  /**
   * @param {number} now
   * @returns {boolean}
   */
  isAside(now) {
    return now < this.asideUntil;
  }

  // Whether the devices count as read with one request (intervals and planned calls): not before a
  // request that was refused has worked again
  get works() {
    return this.pause === 0;
  }

  /**
   * @param {number} now
   */
  worked(now) {
    this.askedAt = now;
    this.unclear = 0;
    this.pause = 0;
    this.asideUntil = 0;
  }

  /**
   * @param {any} error
   */
  failed(error) {
    if (faultOf(error) === 'unclear') this.unclear += 1;
  }

  /**
   * Whether the request itself may be at fault, which the own request of the device whose turn it
   * is then shows: at once after a refusal, else after a few failures in a row (one while it was
   * put aside before).
   * @param {any} error
   * @returns {boolean}
   */
  mayBeAtFault(error) {
    const fault = faultOf(error);
    return fault === 'refused' || (fault === 'unclear' && this.unclear >= (this.works ? UNCLEAR_LIMIT : 1));
  }

  // The device's own request failed too, so the gateway's was not at fault
  cleared() {
    this.unclear = 0;
  }

  /**
   * The device's own request worked where the gateway's did not: every device is read on its own
   * for a while. Devices that shared the failed request say so once.
   * @param {number} now
   * @returns {boolean} whether this put it aside
   */
  putAside(now) {
    if (this.isAside(now)) return false;
    this.pause = Math.min(this.pause * 2 || FIRST_RETRY, LONGEST_RETRY);
    this.asideUntil = now + this.pause;
    this.unclear = 0;
    return true;
  }

  // A device was added on the gateway: the next turn tries the request
  tryAgain() {
    this.asideUntil = 0;
  }

}

module.exports = {
  gatewayKey,
  withinLength,
  filterOf,
  splitByDevice,
  named,
  faultOf,
  GatewayRead,
  MAX_FILTER_LENGTH,
  FIRST_RETRY,
  LONGEST_RETRY,
  UNCLEAR_LIMIT,
  OWN_REQUEST_WITHIN,
};
