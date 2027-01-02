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

// Wires what a device does with a poll beyond copying values to the device: the values it computes
// (computedValues.js), faults and logbook entries (faultLog.js), values that stopped updating
// (frozenValues.js) and writes that did not take (writeChecks.js), shown as alarm_problem, a
// warning (statusMessages.js), Flow triggers and notifications; the event log (eventLog.js), the
// health for the settings page and the maintenance actions "Refresh Viessmann features" and "Sort
// values" (capabilitySort.js). The logic is in those modules; nothing here may stop a poll: every
// failure is logged.

const { ComputedValues } = require('./computedValues');
const { FaultLog } = require('./faultLog');
const { FrozenValues } = require('./frozenValues');
const { WriteChecks } = require('./writeChecks');
const {
  newEvents, eventPositionFrom, startPosition, eventLogMinutes,
} = require('./eventLog');
const { warningText, writeMessage } = require('./statusMessages');
const { featureMapper } = require('./featureMapper');
const { FEATURES } = require('./config');
const {
  translate, tryAgainIn, timeZoneOf, readErrorMessage, repairError,
} = require('../../lib/errorMessages');
const { planFor, moveCapabilities, STEP_PAUSE } = require('./capabilitySort');
const { maskText } = require('../../lib/logPrivacy');
const { fireAfterPoll } = require('./pollTriggers');

/** @typedef {import('./featureMapper').FeaturesResponse} FeaturesResponse */

const MINUTE = 60 * 1000;
const PROBLEM_CAPABILITY = 'alarm_problem';
const REFRESH_CAPABILITY = 'button.refreshFeatures';
const SORT_CAPABILITY = 'button.sortCapabilities';
// "Refresh Viessmann features" reads all features once: at most this often (API quota)
const REFRESH_INTERVAL = 10 * MINUTE;
// A message about a write that did not take stays this long, unless a poll shows the value took
const WRITE_MESSAGE_DURATION = 6 * 60 * MINUTE;
// Events older than this many event log intervals are not triggered (e.g. from while the app was off)
const EVENT_TRIGGER_WINDOW = 2;
// At most this many event triggers per read
const MAX_EVENT_TRIGGERS = 20;
// The power now (the device's own reading): unknown while the values are frozen or the device is
// unavailable, so that Homey Energy does not count a figure that no longer holds
const POWER_CAPABILITIES = Object.values(FEATURES).flatMap((feature) => feature.capabilities)
  .filter((capability) => capability.computed === 'power').map((capability) => capability.capabilityName)
  .filter((name, index, all) => all.indexOf(name) === index);

class DeviceMonitor {

  /**
   * @param {any} device the ViessmannDevice
   */
  constructor(device) {
    this.device = device;
    const known = this.storeValue('knownMessages');
    this.computed = new ComputedValues({ dailyCounters: this.storeValue('dailyCounters') });
    this.faultLog = new FaultLog(known);
    this.eventPosition = eventPositionFrom(known?.events);
    // What is known in memory but not stored yet, because a save failed: saved again with the
    // next poll (or event log read), so that a restart does not lose it
    this.unsaved = { knownMessages: false, dailyCounters: false };
    this.frozen = new FrozenValues();
    this.writes = new WriteChecks();
    /** @type {Map<string, { wanted: unknown, actual: unknown, at: number, restore?: boolean }>} */
    this.writeProblems = new Map();
    this.problem = { faults: /** @type {string[]} */ ([]), frozenSince: /** @type {number | null} */ (null) };
    /** @type {string | undefined} the warning the device shows; undefined: not known (after a start) */
    this.warning = undefined;
    /** @type {{ lastUpdateAt: number | null, lastError: { message: string, at: number } | null }} */
    this.health = { lastUpdateAt: null, lastError: null };
    // When the maintenance action last read and applied the features; a failed one does not count
    this.lastRefreshAt = 0;
    /** @type {Promise<void> | null} the maintenance action's read while it runs */
    this.refreshing = null;
    /** @type {Promise<void> | null} "Sort values" while it runs */
    this.sorting = null;
    /** @type {Set<string>} the maintenance actions whose listener is registered */
    this.maintenanceListeners = new Set();
    /** @type {any} */
    this.eventTimer = null;
  }

  /** @param {string} key */
  storeValue(key) {
    try {
      return this.device.getStoreValue?.(key);
    } catch (error) {
      return undefined;
    }
  }

  get homey() {
    return this.device.homey;
  }

  // The warning's text about values that stopped updating; an extra device may have its own
  /** @returns {string | undefined} */
  get frozenText() {
    return undefined;
  }

  // What the store key knownMessages holds: reported faults, logbook and event log positions
  knownMessages() {
    return { ...this.faultLog.state, events: this.eventPosition };
  }

  async saveKnownMessages() {
    await this.save('knownMessages', () => this.knownMessages());
  }

  /**
   * Stores a value the monitor keeps in memory; a failure is logged and the value saved again
   * the next time (`unsaved`), so that it does not stop the poll's triggers.
   * @param {'knownMessages' | 'dailyCounters'} key
   * @param {() => unknown} value
   */
  async save(key, value) {
    try {
      await this.device.setStoreValue(key, value());
      this.unsaved[key] = false;
    } catch (error) {
      this.unsaved[key] = true;
      this.device.error(`Could not save ${key}, saving again with the next poll:`, error);
    }
  }

  /**
   * Runs a step; a failure is logged and never stops a poll.
   * @param {string} what
   * @param {() => Promise<unknown> | unknown} action
   */
  async safely(what, action) {
    try {
      await action();
    } catch (error) {
      this.device.error(`Could not update the ${what}:`, error);
    }
  }

  // The maintenance actions' listeners (the button capabilities themselves come from the config)
  registerListeners() {
    /** @type {[string, () => Promise<boolean>][]} */
    const actions = [[REFRESH_CAPABILITY, () => this.refreshFeatures()], [SORT_CAPABILITY, () => this.sortCapabilities()]];
    for (const [name, action] of actions) {
      if (!this.device.hasCapability(name) || this.maintenanceListeners.has(name)) continue;
      try {
        this.device.registerCapabilityListener(name, async () => action());
        this.maintenanceListeners.add(name);
      } catch (error) {
        this.device.error(`Could not register the listener of ${name}:`, error);
      }
    }
  }

  /**
   * Handles a successful, circuit-normalized features response after the device applied its
   * values. A response without any mapped feature says nothing (as for the other values).
   * @param {FeaturesResponse} response
   * @param {{ triggers?: boolean }} [options]
   */
  async onResponse(response, { triggers = true } = {}) {
    const now = Date.now();
    this.health.lastUpdateAt = now;
    if (!response.data.some((feature) => FEATURES[feature.feature])) return;
    const frozenSince = this.frozen.update(response, now);
    await this.safely('computed values', () => this.applyComputedValues(response, now, triggers, frozenSince !== null));
    await this.safely('status', () => this.applyStatus(response, now, triggers, frozenSince));
  }

  /**
   * The power now (measure_power, measure_heat_output) becomes unknown: the values are frozen or
   * the device is unavailable, and Homey Energy must not go on counting the last figure.
   */
  async clearPower() {
    for (const name of POWER_CAPABILITIES) {
      if (this.device.hasCapability(name) && this.device.getCapabilityValue(name) !== null) {
        await this.safely('power', () => this.device.setCapabilityValueIfPossible(name, null, { trigger: false }));
      }
    }
  }

  /**
   * A failed poll, for the settings page. Network errors can carry request URLs with ids: they are
   * masked like in the log. An expired login shows the Repair message in the user's language.
   * @param {unknown} error
   */
  onPollError(error) {
    const shown = repairError(this.homey, error);
    const message = shown instanceof Error ? shown.message : String(shown);
    this.health.lastError = { message: maskText(message).slice(0, 300), at: Date.now() };
  }

  /**
   * Remembers a successful write (commands.js), so that a later poll can check that the value
   * took.
   * @param {string} capabilityName
   * @param {unknown} value
   */
  rememberWrite(capabilityName, value) {
    this.writes.remember(capabilityName, value, Date.now());
    this.writeProblems.delete(capabilityName);
  }

  // Writes remembered for another heating circuit say nothing about the one the device shows now
  // (deviceSettings.js): no longer checked, and their warnings go with the next poll
  forgetWrites() {
    this.writes = new WriteChecks();
    this.writeProblems.clear();
  }

  /**
   * @param {FeaturesResponse} response
   * @param {number} now
   * @param {boolean} triggers
   * @param {boolean} [frozen] the values are frozen: the power now is unknown
   */
  async applyComputedValues(response, now, triggers, frozen = false) {
    // The poll interval sets how long a gap around midnight may be (dailyCounters.js)
    const pollInterval = this.device.driver?._calculatePollInterval?.(this.device);
    const { values, countersChanged } = this.computed.read(response, this.device.getRoles(), { now, timeZone: timeZoneOf(this.homey), pollInterval });
    for (const [name, { value, units }] of values) {
      if (!this.device.hasCapability(name)) continue;
      if (units) await this.safely(`unit of ${name}`, () => this.setUnits(name, units));
      await this.device.setCapabilityValueIfPossible(name, frozen && POWER_CAPABILITIES.includes(name) ? null : value, { trigger: triggers });
    }
    if (countersChanged || this.unsaved.dailyCounters) await this.save('dailyCounters', () => this.computed.dailyCounters);
  }

  /**
   * The unit a response gives for a capability whose unit varies by device (gas in m³ or kWh).
   * @param {string} name
   * @param {string} units
   */
  async setUnits(name, units) {
    const options = this.device.getCapabilityOptions(name) || {};
    if (options.units !== units) await this.device.setCapabilityOptions(name, { ...options, units });
  }

  /**
   * A temporary change from a Flow that could not be undone (boost.js): the user gets a
   * notification, and the device's warning says so until a poll shows the wanted value, a write
   * replaces it or WRITE_MESSAGE_DURATION has passed, as for a write that did not take.
   * @param {string} capabilityName
   * @param {unknown} wanted
   * @param {unknown} actual
   */
  async restoreFailed(capabilityName, wanted, actual, restore = true) {
    this.writeProblems.set(capabilityName, {
      wanted, actual, at: Date.now(), restore,
    });
    await this.notify(writeMessage(this.homey, this.writeProblem(capabilityName, wanted, actual, restore)));
    await this.safely('warning', () => this.applyProblem());
  }

  /**
   * @param {FeaturesResponse} response
   * @param {number} now
   * @param {boolean} triggers
   * @param {number | null} [frozenSince] since when the values are frozen (frozenValues.js)
   */
  async applyStatus(response, now, triggers, frozenSince = this.frozen.update(response, now)) {
    // Without triggers (a switch of heating circuits) the faults and logbook entries stay new:
    // they are device-wide, and the next poll reports them
    const known = triggers ? undefined : JSON.parse(JSON.stringify(this.faultLog.state));
    const log = this.faultLog.read(response);
    if (known) this.faultLog.state = known;
    else if (log.changed || this.unsaved.knownMessages) await this.saveKnownMessages();
    this.problem = { faults: log.faults.map((fault) => fault.code), frozenSince };
    if (triggers) {
      for (const fault of log.newFaults) {
        await this.trigger('fault-reported', { code: fault.code, priority: fault.priority || '' });
        await this.notify(translate(this.homey, 'status.fault_notification', { device: this.deviceName(), code: fault.code }));
      }
      for (const entry of log.logbook) {
        await this.trigger('logbook-entry-added', {
          event: entry.event, actor: entry.actor, status: entry.status ?? -1, circuit: entry.circuit,
        });
      }
    }
    await this.checkWrites(response, now);
    await this.applyProblem();
  }

  /**
   * Checks remembered writes against the values of a poll, as the capabilities show them.
   * Frozen values say nothing about a write: by default the device's own (applyStatus has just
   * updated the problem).
   * @param {FeaturesResponse} response
   * @param {number} now
   * @param {{ frozen?: boolean }} [options]
   */
  async checkWrites(response, now, { frozen = this.problem.frozenSince !== null } = {}) {
    const readings = featureMapper.readValues(response, this.device.getRoles());
    const reported = (/** @type {string} */ name) => {
      const value = readings.get(name)?.value;
      return value === undefined || value === null ? value : featureMapper.displayValue(name, value);
    };
    const { rejected, confirmed } = this.writes.check(reported, now, { frozen });
    for (const name of confirmed) this.writeProblems.delete(name);
    for (const { capabilityName, wanted, actual } of rejected) {
      this.writeProblems.set(capabilityName, { wanted, actual, at: now });
      await this.notify(writeMessage(this.homey, this.writeProblem(capabilityName, wanted, actual)));
    }
    for (const [name, problem] of this.writeProblems) {
      if (reported(name) === problem.wanted || now - problem.at > WRITE_MESSAGE_DURATION) this.writeProblems.delete(name);
    }
  }

  /**
   * @param {string} capabilityName
   * @param {unknown} wanted
   * @param {unknown} actual
   * @param {boolean} [restore] a temporary change that could not be undone
   * @returns {import('./statusMessages').WriteProblem}
   */
  writeProblem(capabilityName, wanted, actual, restore = false) {
    let options = {};
    try {
      options = this.device.getCapabilityOptions(capabilityName) || {};
    } catch (error) {
      // no options
    }
    return {
      capabilityName, options, wanted, actual, restore,
    };
  }

  // alarm_problem (faults, frozen values) and the device's warning (also writes that did not take)
  async applyProblem() {
    const { faults, frozenSince } = this.problem;
    if (this.device.hasCapability(PROBLEM_CAPABILITY)) {
      await this.device.setCapabilityValueIfPossible(PROBLEM_CAPABILITY, faults.length > 0 || frozenSince !== null);
    }
    const writes = [...this.writeProblems].map(([name, { wanted, actual, restore }]) => this.writeProblem(name, wanted, actual, restore));
    const warning = warningText(this.homey, { faults, frozenSince, writes }, this.frozenText);
    // Unknown after a start (Homey keeps a warning across restarts): set or cleared once then. A
    // call that fails is tried again on the next poll
    if (warning === this.warning) return;
    if (warning) await this.device.setWarning?.(warning);
    else await this.device.unsetWarning?.();
    this.warning = warning;
  }

  deviceName() {
    try {
      return this.device.getName?.() || 'Viessmann';
    } catch (error) {
      return 'Viessmann';
    }
  }

  /**
   * @param {string} id
   * @param {Record<string, unknown>} tokens
   * @param {Record<string, unknown>} [state]
   */
  async trigger(id, tokens, state = tokens) {
    // During a poll, after all of its values (pollTriggers.js)
    await fireAfterPoll(() => this.safely(`trigger ${id}`, () => this.device.driver?.triggerEvent?.(id, this.device, tokens, state)));
  }

  /** @param {string} excerpt */
  async notify(excerpt) {
    await this.safely('notification', () => this.homey?.notifications?.createNotification?.({ excerpt }));
  }

  // (Re)starts reading the event log at its interval (device setting eventLog), or stops it
  scheduleEventLog() {
    this.stopEventLog();
    const minutes = eventLogMinutes(this.device.getPollSetting?.('eventLog'));
    if (!minutes || this.device._uninitialized || !this.homey?.setTimeout) return;
    if (!this.eventPosition) {
      this.eventPosition = startPosition(this.eventPosition, Date.now());
      this.safely('event log position', () => this.saveKnownMessages()).catch(() => {});
    }
    this.eventTimer = this.homey.setTimeout(() => {
      this.eventTimer = null;
      this.readEventLog().then(() => this.scheduleEventLog(), () => this.scheduleEventLog());
    }, minutes * MINUTE);
  }

  stopEventLog() {
    if (this.eventTimer) this.homey?.clearTimeout?.(this.eventTimer);
    this.eventTimer = null;
  }

  // Reads the new entries of the installation's event log and fires their triggers. Not while the
  // device is unavailable, or its poller waits after failed polls or for a Retry-After: the read
  // would fail as the polls do, and use calls (and the login) the updates wait for
  async readEventLog() {
    await this.safely('event log', async () => {
      const minutes = eventLogMinutes(this.device.getPollSetting?.('eventLog'));
      if (!minutes) return;
      if (this.device.getAvailable?.() === false || this.device.driver?._pollerWaiting?.(this.device.getPollingKey?.())) return;
      const now = Date.now();
      const position = startPosition(this.eventPosition, now - minutes * MINUTE);
      const response = await this.device.oAuth2Client.getEventsHistory({
        installationId: this.device._installationId,
        gatewaySerial: this.device._gatewaySerial,
        start: new Date(position.at).toISOString(),
      });
      const read = newEvents(response, this.device._deviceId, position, now - EVENT_TRIGGER_WINDOW * minutes * MINUTE);
      this.eventPosition = read.position;
      if (read.changed || this.unsaved.knownMessages) await this.saveKnownMessages();
      for (const { code, ...event } of read.events.slice(-MAX_EVENT_TRIGGERS)) {
        const tokens = {
          description: event.description, type: event.type, active: event.active,
        };
        await this.trigger('event-logged', { code, ...tokens });
        await this.trigger('event-code-logged', tokens, { code });
      }
    });
  }

  /**
   * The maintenance action's listener. It answers at once and reads in the background
   * (refreshInBackground): Homey's apps give a capability listener about 10 seconds, and a read
   * with its options and values can take longer. Refused with the user's text when the last
   * refresh that worked is less than REFRESH_INTERVAL ago (it uses the API quota); a press while
   * one runs starts no second read.
   * @returns {Promise<boolean>}
   */
  async refreshFeatures() {
    if (this.refreshing) return true;
    const now = Date.now();
    if (now - this.lastRefreshAt < REFRESH_INTERVAL) {
      const retry = tryAgainIn(this.homey, REFRESH_INTERVAL - (now - this.lastRefreshAt));
      throw new Error(translate(this.homey, 'status.refresh_too_soon', { retry }));
    }
    this.refreshing = this.refreshInBackground().finally(() => {
      this.refreshing = null;
    });
    return true;
  }

  /**
   * Reads all features once (one API call), merges them into the stored metadata (the feature
   * list only grows, nothing is removed), adds the capabilities of new features and shows the
   * values from the same read. Polling pauses meanwhile and keeps its backoff. The user gets the
   * outcome as a notification: how many values were added, or why it failed (then the action can
   * be used again right away). Never rejects.
   * @returns {Promise<void>}
   */
  async refreshInBackground() {
    const { device } = this;
    try {
      const before = new Set(device.getCapabilities());
      const response = await device.getFeatures();
      const metadata = device.mergeRefreshedMetadata(device.driver._readDeviceMetadata(response, device.getSetting?.('heatingCircuit') || 'auto'));
      await device.driver._pausePolling(device.getPollingKey(), device);
      try {
        await device.applyCircuitMetadata(metadata);
        await device.onFeaturesUpdated(response, false);
      } finally {
        device.resumePolling();
      }
      this.lastRefreshAt = Date.now();
      const added = device.getCapabilities().filter((/** @type {string} */ name) => !before.has(name)).length;
      device.log('Features refreshed:', metadata.features.length, 'new capabilities:', added);
      await this.notify(translate(this.homey, added > 0 ? 'status.refresh_done_new' : 'status.refresh_done', { device: this.deviceName(), count: added }));
    } catch (error) {
      device.error('Could not refresh the features:', error);
      await this.notify(translate(this.homey, 'status.refresh_failed', { device: this.deviceName(), reason: readErrorMessage(this.homey, error) }));
    }
  }

  /**
   * "Sort values", the listener: answers at once and sorts in the background (sortInBackground).
   * A press while it runs starts nothing.
   * @returns {Promise<boolean>}
   */
  async sortCapabilities() {
    if (this.sorting) return true;
    this.sorting = this.sortInBackground().finally(() => {
      this.sorting = null;
    });
    return true;
  }

  /**
   * Gives the device the capability order of a newly added device (capabilitySort.js): nothing
   * when the order is right; otherwise polling pauses, the capabilities from the first one out of
   * place on are moved one at a time, the listeners of the moved ones are registered again and
   * polling resumes. The user gets the outcome as a notification. Never rejects; logs each step.
   * @param {{ pause?: number }} [options]
   * @returns {Promise<void>}
   */
  async sortInBackground({ pause = STEP_PAUSE } = {}) {
    const { device } = this;
    /** @type {string[]} */
    let plan = [];
    try {
      const planned = planFor(device);
      plan = planned.plan;
      device.log('Sort values: order now', planned.current);
      device.log('Sort values: order wanted', planned.target);
      if (plan.length === 0) {
        device.log('Sort values: already in order, nothing to do');
        await this.notify(translate(this.homey, 'status.sort_unchanged', { device: this.deviceName() }));
        return;
      }
      device.log(`Sort values: moving ${plan.length} of ${planned.current.length} capabilities, from ${plan[0]} on`);
      await device.driver._pausePolling(device.getPollingKey(), device);
      let moved = [];
      try {
        moved = await moveCapabilities(device, plan, { pause });
      } finally {
        await this.listenAgain(plan);
        device.resumePolling();
      }
      device.log('Sort values: done, order now', device.getCapabilities());
      // Homey may forget the value the tile shows when its capability is added again; the app
      // cannot choose it (no SDK call), the user can
      const tile = moved.length > 0 ? ` ${translate(this.homey, 'status.sort_tile')}` : '';
      await this.notify(`${translate(this.homey, 'status.sort_done', { device: this.deviceName(), count: moved.length })}${tile}`);
    } catch (error) {
      device.error('Sort values failed:', error);
      const missing = plan.filter((name) => !device.hasCapability(name));
      if (missing.length > 0) device.error('Sort values: missing until the next start:', missing);
      await this.notify(translate(this.homey, 'status.sort_failed', { device: this.deviceName() }));
    }
  }

  /**
   * Registers the listeners of moved capabilities again: the writable ones and the maintenance
   * actions (Homey may drop a listener with its capability). Failures are logged.
   * @param {string[]} moved
   */
  async listenAgain(moved) {
    const { device } = this;
    try {
      if (Array.isArray(device._listeners)) device._listeners = device._listeners.filter((/** @type {string} */ name) => !moved.includes(name));
      await device.registerCapabilityListeners();
      for (const name of moved) this.maintenanceListeners.delete(name);
      this.registerListeners();
      device.log('Sort values: listeners registered again');
    } catch (error) {
      device.error('Sort values: could not register the listeners again:', error);
    }
  }

}

module.exports = { DeviceMonitor, REFRESH_INTERVAL };
