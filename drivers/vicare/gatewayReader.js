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

// Reads every followed Viessmann device of a gateway with one request, on a gateway where a home
// battery or solar panels have been added: they are then updated as often as the heat pump, at no
// calls of their own. Everywhere else each Viessmann device is read with its own request.
//
// Every Viessmann device keeps its own poller (lib/DevicePoller.js), with its interval, backoff and
// pauses. The device whose turn it is asks the gateway for all of them, and for each one found in the
// answer that counts as its poll (DevicePoller.take): its next turn comes an interval later. So
// as long as the answers hold every device, only the one with the shortest interval asks. A device
// the answers lack, or have nothing new from for a while, gets its turn and is read on its own, and
// says what is wrong as it always does. What counts is decided in gatewayPart.js, and when the
// request is not used in gatewayPoll.js. The devices do not know how they were read.

const { isExtendedPoll } = require('./pollPlan');
const {
  gatewayKey, withinLength, filterOf, splitByDevice, named, GatewayRead, OWN_REQUEST_WITHIN,
} = require('./gatewayPoll');

/**
 * What the Homey devices of one Viessmann device ask for (driver.js → _asking).
 * @typedef {object} Asking
 * @property {string} deviceKey
 * @property {any} source the Homey device whose login the request uses
 * @property {any} [main] the ViCare device
 * @property {any[]} followers the extra devices
 * @property {string[]} extraPaths
 * @property {number} ownInterval how seldom the extra devices ask to be read, 0 for no wish
 * @property {import('./gatewayPart')} part
 */

/**
 * @typedef {Asking & { names: string[] }} Member with the names its own request asks for
 * @typedef {Member & { poller: any, pauses: number }} AskedMember as it was when asked for
 * @typedef {Asking & { features: { data: any[] }, extended: boolean }} PollAnswer `extended`: holds
 *   every feature, for the ViCare device to find new ones in
 */

module.exports = class GatewayReader {

  /**
   * @param {object} host
   * @param {() => Asking[]} host.askings what every followed Viessmann device asks for now
   * @param {(asking: Asking) => Promise<PollAnswer>} host.readOwn a device's own request
   * @param {(deviceKey: string) => any} host.pollerOf
   * @param {(...args: any[]) => void} host.log
   * @param {(...args: any[]) => void} host.error
   */
  constructor(host) {
    this.host = host;
    /** @type {Map<string, GatewayRead>} by gatewayKey */
    this.reads = new Map();
  }

  /**
   * @param {string} gateway
   * @returns {GatewayRead}
   */
  readOf(gateway) {
    let read = this.reads.get(gateway);
    if (!read) {
      read = new GatewayRead();
      this.reads.set(gateway, read);
    }
    return read;
  }

  /**
   * The devices that one request can read, by gateway and login: at least two, one of them a home
   * battery or solar panels.
   * @returns {Map<string, Member[]>}
   */
  groups() {
    /** @type {Map<string, Asking[]>} */
    const byGateway = new Map();
    for (const asking of this.host.askings()) {
      const gateway = gatewayKey(asking.source);
      if (gateway !== undefined) byGateway.set(gateway, [...(byGateway.get(gateway) || []), asking]);
    }
    /** @type {Map<string, Member[]>} */
    const groups = new Map();
    for (const [gateway, askings] of byGateway) {
      const shares = askings.some(({ followers }) => followers.some((follower) => follower.sharesGatewayRead?.()));
      if (!shares || askings.length < 2) continue;
      const members = withinLength(askings.map((asking) => ({
        ...asking, names: asking.source.featureFilter(asking.extraPaths).split(','),
      })));
      if (members.length > 1) groups.set(gateway, members);
    }
    return groups;
  }

  /**
   * The devices that are read with one request now, as lists of polling keys: for the intervals and
   * the planned calls. Without those read on their own because the request was refused or the
   * answers lack them.
   * @returns {string[][]}
   */
  shared() {
    return [...this.groups()]
      .filter(([gateway]) => this.readOf(gateway).works)
      .map(([, members]) => members.filter(({ part }) => !part.absent).map(({ deviceKey }) => deviceKey))
      .filter((keys) => keys.length > 1);
  }

  /**
   * A device was added: a request that was put aside is tried again on the next turn.
   * @param {any} device
   */
  deviceAdded(device) {
    const gateway = gatewayKey(device);
    if (gateway !== undefined) this.reads.get(gateway)?.tryAgain();
  }

  /**
   * The poll of a device whose turn it is: with the gateway's request, or its own.
   * @param {Asking} asking
   * @returns {Promise<PollAnswer>}
   */
  async read(asking) {
    const startedAt = Date.now();
    const gateway = gatewayKey(asking.source);
    const members = gateway === undefined ? undefined : this.groups().get(gateway);
    const member = members?.find(({ deviceKey }) => deviceKey === asking.deviceKey);
    if (gateway === undefined || !members || !member) return this.host.readOwn(asking);

    const read = this.readOf(gateway);
    if (read.isAside(startedAt) || member.part.readsAlone(startedAt, read.askedAt)) return this.readAlone(member);
    // A request that runs already brings this device too, unless it asks for something else now
    if (!read.running) this.ask(read, members, member);
    const { running } = read;
    const asked = running?.asked.find(({ deviceKey }) => deviceKey === member.deviceKey);
    if (!running || !asked || !this.stillAsks(asked, member)) return this.readAlone(member);

    let answer;
    try {
      answer = await running.answer;
    } catch (error) {
      if (!read.mayBeAtFault(error) || Date.now() - startedAt > OWN_REQUEST_WITHIN) throw error;
      return this.tryAlone(read, member, error);
    }
    const features = answer.parts.get(String(member.source._deviceId)) || [];
    if (asked.part.counts(features, asked.names, Date.now())) return this.partOf(asked, features, answer.extended);
    return this.readAlone(member);
  }

  /**
   * Starts the request for the gateway: for every member but the paused ones. Nothing when only the
   * device whose turn it is is left.
   * @param {GatewayRead} read
   * @param {Member[]} members
   * @param {Member} asker
   */
  ask(read, members, asker) {
    /** @type {AskedMember[]} */
    const asked = [];
    for (const member of members) {
      const poller = this.host.pollerOf(member.deviceKey);
      if (poller && !poller.paused && !poller.stopped) asked.push({ ...member, poller, pauses: poller.pauses });
    }
    if (asked.length < 2) return;
    const running = { asked, answer: this.request(read, asked, asker) };
    read.running = running;
    const done = () => {
      if (read.running === running) read.running = undefined;
    };
    running.answer.then(done, done);
  }

  /**
   * The request for the gateway, all features now and then. Its answer goes to every device that is
   * not waiting for it itself.
   * @param {GatewayRead} read
   * @param {AskedMember[]} asked
   * @param {Member} asker
   * @returns {Promise<{ parts: Map<string, any[]>, extended: boolean }>}
   */
  async request(read, asked, asker) {
    const extended = isExtendedPoll();
    const login = asker.source.oAuth2Client?.getLogin?.();
    /** @type {Map<string, any[]>} */
    let parts;
    try {
      parts = splitByDevice(await asker.source.getGatewayFeatures({ filter: extended ? undefined : filterOf(asked) }));
    } catch (error) {
      read.failed(error);
      throw error;
    }
    if (!read.works) this.host.log('The devices of the gateway are read with one request again');
    read.worked(Date.now());
    const now = new Map(this.host.askings().map((asking) => [asking.deviceKey, asking]));
    for (const member of asked) {
      const { poller, part } = member;
      // One whose poll is running waits for this answer, or for its own
      if (!poller.canTake() || !this.stillAsks(member, now.get(member.deviceKey))) continue;
      const features = parts.get(String(member.source._deviceId)) || [];
      if (!part.counts(features, member.names, Date.now())) continue;
      poller.take({ answer: this.partOf(member, features, extended), login })
        .catch((/** @type {unknown} */ error) => this.host.error('Polling failed:', error));
    }
    return { parts, extended };
  }

  /**
   * Whether an answer still fits what a device asks for: the same devices on Homey and the same
   * names, and no pause since (a change of heating circuit, a refresh).
   * @param {AskedMember} asked
   * @param {Asking | undefined} now
   * @returns {boolean}
   */
  stillAsks(asked, now) {
    return now !== undefined && asked.main === now.main
      && asked.followers.length === now.followers.length && asked.followers.every((follower, index) => follower === now.followers[index])
      && asked.names.join(',') === now.source.featureFilter(now.extraPaths)
      && this.host.pollerOf(asked.deviceKey) === asked.poller && asked.poller.pauses === asked.pauses;
  }

  /**
   * A device's part as its own request would have answered: the names it asks for, or everything of
   * it in an answer with all features.
   * @param {AskedMember} member
   * @param {any[]} features
   * @param {boolean} extended
   * @returns {PollAnswer}
   */
  partOf(member, features, extended) {
    return {
      ...member, features: { data: extended ? features : named(features, member.names) }, extended: extended && Boolean(member.main),
    };
  }

  /**
   * The device's own request.
   * @param {Member} member
   * @returns {Promise<PollAnswer>}
   */
  async readAlone(member) {
    let answer;
    try {
      answer = await this.host.readOwn(member);
    } catch (error) {
      member.part.ownReadFailed();
      throw error;
    }
    member.part.ownRead(answer.features, member.names, Date.now());
    return answer;
  }

  /**
   * The gateway's request failed in a way that may be its own fault: when the device's own request
   * works, the devices are read on their own for a while.
   * @param {GatewayRead} read
   * @param {Member} member
   * @param {any} error
   * @returns {Promise<PollAnswer>}
   */
  async tryAlone(read, member, error) {
    let answer;
    try {
      answer = await this.readAlone(member);
    } catch (ownError) {
      read.cleared();
      throw ownError;
    }
    if (read.putAside(Date.now())) {
      this.host.log(`The devices of the gateway are read one by one for ${read.pause / 3600000} h:`, error instanceof Error ? error.message : error);
    }
    return answer;
  }

};
