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

// What the app knows about one Viessmann device that is read together with the others of its gateway
// (gatewayReader.js): whether its part of an answer counts as its poll, or the device is read with
// its own request. An answer for the gateway may lack a device that is offline, or still hold its
// old values, and neither may pass as news: the device's own request then tells what is wrong.

const { newestTimestamp } = require('./frozenValues');
const { featureEntries } = require('./heatingCircuit');
const { named, FIRST_RETRY } = require('./gatewayPoll');

// A part with nothing new for this long no longer counts: the device's own request then tells a quiet
// device from one that is offline
const QUIET_LIMIT = 30 * 60 * 1000;

module.exports = class GatewayPart {

  constructor() {
    /** @type {number | undefined} the newest timestamp seen of the values the device asks for */
    this.newest = undefined;
    // When that last moved, or the device's own request last worked (epoch ms; 0: never)
    this.newsAt = 0;
    // The last own request failed: only news brings the device back, not its old values
    this.ownFailed = false;
    // The last answer for the gateway had nothing of the device, or only older values than it has
    this.absent = false;
  }

  /**
   * The device's own request worked.
   * @param {any} response
   * @param {string[]} names
   * @param {number} now
   */
  ownRead(response, names, now) {
    const newest = newestTimestamp({ data: named(featureEntries(response?.data), names) });
    if (newest !== undefined) this.newest = newest;
    this.newsAt = now;
    this.ownFailed = false;
  }

  ownReadFailed() {
    this.ownFailed = true;
  }

  /**
   * Whether the device's part of an answer counts as its poll: it has something new, or had
   * recently while its own request did not fail since. An answer for the gateway may hold the old
   * values of a device that is offline, and they must not pass as news. The first read is always
   * the device's own. Only the names the device asks for itself count, also in a full read.
   * @param {any[]} features the device's part, empty when the answer lacks it
   * @param {string[]} names
   * @param {number} now
   * @returns {boolean}
   */
  counts(features, names, now) {
    const own = named(features, names);
    const newest = newestTimestamp({ data: own });
    const known = this.newest;
    this.absent = own.length === 0 || (newest !== undefined && known !== undefined && newest < known);
    if (this.absent) return false;
    if (newest !== undefined && newest !== known) {
      this.newest = newest;
      if (known !== undefined) {
        this.newsAt = now;
        this.ownFailed = false;
        return true;
      }
    }
    return !this.ownFailed && !this.isQuiet(now);
  }

  /**
   * Nothing new for a while (or never read): only the device's own request tells whether it is well.
   * @param {number} now
   * @returns {boolean}
   */
  isQuiet(now) {
    return now - this.newsAt >= QUIET_LIMIT;
  }

  /**
   * Whether the device is read with its own request on its turn. One that is absent from the answers
   * is, as long as others keep asking for it: it comes back with the first answer that has it.
   * @param {number} now
   * @param {number} askedAt when the gateway was last asked
   * @returns {boolean}
   */
  readsAlone(now, askedAt) {
    return this.ownFailed || this.isQuiet(now) || (this.absent && now - askedAt < FIRST_RETRY);
  }

};

module.exports.QUIET_LIMIT = QUIET_LIMIT;
