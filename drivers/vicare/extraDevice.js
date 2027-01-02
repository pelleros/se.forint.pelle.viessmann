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

/* eslint-disable max-classes-per-file */

// @ts-check

'use strict';

// An extra device (heating circuit, hot water, room, home battery, solar panels; see
// extraProfiles.js) on Homey. It has no poller of its own: it shares the poll of its Viessmann
// device with the ViCare device (driver.js → follow), and gets its values from the same response.
// Writes go through the same
// path as the ViCare device's (capabilityWrites.js, commands.js), so the account's write
// allowance, the command checks and the check that a write took apply alike. A value that
// equals the current one is not sent (a Matter bridge or voice assistant repeating it). A value
// that changes fires the trigger cards of the device's driver (extraDriver.js).
//
// Each driver's device class sets KIND. The device stores what pairing read of its part of the
// Viessmann device (extraPairing.js); the feature list only ever grows, and capabilities are only
// ever added.

const { OAuth2Device } = require('homey-oauth2app');
const { featureMapper } = require('./featureMapper');
const capabilityWrites = require('./capabilityWrites');
const { recordFeatures } = require('./featureCards');
const { warnWhenOverPlan } = require('./deviceSettings');
const { markSeen, setAvailabilitySafely } = require('./featureUpdates');
const { DeviceMonitor } = require('./deviceMonitor');
const { effectiveRoles, inferRoles } = require('./roles');
const { pollingKey } = require('./pollPlan');
const { sameValue } = require('./writeChecks');
const { isEcho, shownIsCurrent } = require('./echoGuard');
const { loggedWrite, logUnchanged } = require('./writeLog');
const { applyingPoll, fireAfterPoll } = require('./pollTriggers');
const { commandOptionsChanged, capabilityOptionsOf, optionsTook } = require('./capabilitySetup');
const { userErrorFrom } = require('./userErrors');
const { fireValueTriggers } = require('./flowHandlers');
const { boostsOf } = require('./boost');
const profiles = require('./extraProfiles');
const { listenersBefore, ownListeners, releaseClient } = require('./clientListeners');

// The driver that polls every Viessmann device
const POLL_DRIVER = 'vicare';
// When the poll driver is not ready yet at start, joining is tried again: after 2 s at first, then
// twice as long each time, at most every 30 s
const JOIN_RETRY_FIRST = 2 * 1000;
const JOIN_RETRY_MAX = 30 * 1000;

/**
 * What an extra device does with a poll beyond its values: only checking that its writes took,
 * not while the values are frozen (told from the whole poll, as on the ViCare device). Faults,
 * values that stopped updating and computed values are shown by the ViCare device; a kind with a
 * sign of life of its own (the home battery, extraProfiles.js → lifeSigns) says itself that its
 * values stopped updating.
 */
class ExtraDeviceMonitor extends DeviceMonitor {

  // Only the home battery and its solar panels say so themselves
  get frozenText() {
    return 'status.frozen_battery';
  }

  /**
   * Whether the values of a kind with a sign of life are frozen, before a poll's values are shown.
   * @param {{ data: any[] } | null} signs from extraProfiles.js → lifeSigns; null says nothing
   * @returns {boolean}
   */
  checkLifeSigns(signs) {
    this.problem.frozenSince = signs ? this.frozen.update(signs, Date.now()) : null;
    return this.problem.frozenSince !== null;
  }

  /**
   * @param {any} response the device's part of the response
   * @param {any} [polled] the whole response of the shared poll
   */
  async onResponse(response, polled = response) {
    const now = Date.now();
    this.health.lastUpdateAt = now;
    const data = Array.isArray(polled?.data) ? polled.data : response.data;
    const frozen = profiles.KINDS[this.device.kind].lifeSign ? this.problem.frozenSince !== null : this.frozen.update({ data }, now) !== null;
    await this.safely('write checks', async () => {
      await this.checkWrites(response, now, { frozen });
      await this.applyProblem();
    });
  }

  /**
   * Options for the message about a write that did not take: the device's own capability, else
   * the configured one it is written through (units, mode titles).
   * @param {string} capabilityName
   * @param {unknown} wanted
   * @param {unknown} actual
   */
  writeProblem(capabilityName, wanted, actual) {
    let options = {};
    try {
      options = this.device.hasCapability(capabilityName)
        ? capabilityOptionsOf(this.device, capabilityName) || {}
        : featureMapper.configuredOptions(capabilityName);
    } catch (error) {
      // no options
    }
    return {
      capabilityName, options, wanted, actual,
    };
  }

}

class ExtraDevice extends OAuth2Device {

  // 'circuit', 'hotWater', 'room', 'battery' or 'solarPanels' (extraProfiles.js)
  static KIND = undefined;

  /** @type {string[]} capabilities with a listener */
  _listeners = [];

  /** @type {Map<string, { value: any, gone: boolean }>} the configured capabilities' last readings */
  _readings = new Map();

  /** @type {Set<string>} capabilities whose options were set again after Homey refused a value */
  _optionsRetried = new Set();

  /** @type {Set<string>} names in the responses the app does not know, logged once each */
  _unknownLogged = new Set();

  /** @type {boolean} the device keeps the history of its temperatures (decideOwnHistory) */
  _ownHistory = false;

  /** @type {boolean} this run has decided whether it keeps its history (settleOwnHistory) */
  _historyDecided = false;

  /** @type {import('./boost').BoostController | undefined} temporary changes from Flows (boost.js) */
  _boosts = undefined;

  /** @returns {import('./extraProfiles').ExtraKind} */
  get kind() {
    return /** @type {any} */ (this.constructor).KIND;
  }

  async onInit() {
    this._clientListenersBefore = listenersBefore(this);
    await super.onInit();
  }

  async onOAuth2Init() {
    // Before the first await: the listeners the library just added to the login's client for this
    // device (clientListeners.js). A repair runs this again and keeps the ones noted first
    this._ownClientListeners ??= ownListeners(this, this._clientListenersBefore);
    this._clientListenersBefore = undefined;
    this._uninitialized = false;
    this._installationId = this.getStoreValue('installationId');
    this._gatewaySerial = this.getStoreValue('gatewaySerial');
    this._deviceId = this.getStoreValue('deviceId');
    this._heatingCircuitId = this.getStoreValue('heatingCircuitId');
    this._roomId = this.getStoreValue('roomId');
    this._roles = this.getStoreValue('roles') || [];
    this._features = this.getStoreValue('features') || [];
    this._constraints = this.getStoreValue('constraints') || {};
    this._commands = this.getStoreValue('commandMetadata') || {};
    this._operatingModes = this.getStoreValue('operatingModes') || [];
    // The configured capabilities' last readings (featureMapper.readValues), by name
    this._readings = new Map();
    this._listeners = [];

    // As stored until the device has joined the poll and knows the ViCare devices
    // (settleOwnHistory)
    const { history } = profiles.KINDS[this.kind];
    this._ownHistory = history === 'own' || this.getStoreValue('ownHistory') === true;
    // Nothing to decide without temperatures
    this._historyDecided = history === undefined;
    // Every start sets the options again, as the ViCare device does: a capability added while the
    // app ran may not have taken them
    await this.setUpCapabilities({ always: true });
    this.registerListeners();
    if (this._uninitialized) return;
    // Temporary changes from Flows that still have to be undone (boost.js), as on the ViCare device
    boostsOf(/** @type {any} */ (this)).resume();
    // Joins the shared poll without waiting for it, as the ViCare device does: the device is in the
    // poll before this returns (stopUpdates leaves it), and a first poll of its own runs on its own
    this._firstPoll = this.joinPoll();
  }

  async onOAuth2Uninit() {
    await this.stopUpdates();
  }

  // Added by the user: a notification when the account now plans more API calls than it can spare
  async onOAuth2Added() {
    await warnWhenOverPlan(this);
  }

  async onOAuth2Deleted() {
    await this.stopUpdates();
    // The login's client no longer keeps the deleted device in memory
    releaseClient(this, this._ownClientListeners);
    this._ownClientListeners = null;
  }

  /* The device's part of the Viessmann device */

  // What extraProfiles.js needs to know about the device
  extraContext() {
    return {
      heatingCircuitId: this._heatingCircuitId,
      roomId: this._roomId,
      features: this._features,
      constraints: this._constraints,
      commandMetadata: this._commands,
      operatingModes: this._operatingModes,
      language: this.homeyLanguage(),
      ownHistory: this._ownHistory === true,
      currentValue: (name) => (this.hasCapability(name) ? this.getCapabilityValue(name) : undefined),
    };
  }

  /*
    Whether the device keeps the history of its temperatures (extraProfiles.keepsOwnHistory):
    decided on every start, once the device has joined the poll (the ViCare driver and its devices
    are known then), from the ViCare devices of the same Viessmann device; kept once it does
    (store key ownHistory): logging a value twice is better than ending a history, which turning
    Insights off again might. The log line says what was found.
  */
  async decideOwnHistory(host) {
    if (this.getStoreValue('ownHistory') === true) return true;
    if (typeof host.ready === 'function') await host.ready();
    const key = this.getPollingKey();
    const all = host.getDevices();
    const mains = all.filter((device) => pollingKey({
      installationId: device.getStoreValue('installationId'),
      gatewaySerial: device.getStoreValue('gatewaySerial'),
      deviceId: device.getStoreValue('deviceId'),
    }) === key);
    const own = profiles.keepsOwnHistory(this.kind, this._heatingCircuitId, mains.map((device) => ({
      heatingCircuitId: device.getStoreValue('heatingCircuitId'),
    })));
    this.log(`${own ? 'Insights: keeps the history of its temperatures (no ViCare device shows them)'
      : 'Insights: the ViCare device keeps the history of its temperatures'}; ViCare devices: ${mains.length} of this Viessmann device, ${all.length} in all`);
    if (own) await this.setStoreValue('ownHistory', true);
    return own;
  }

  // Decides once a run whether the device keeps its history, and sets the options again when the
  // answer differs from the one it started with. A failure is logged and tried on the next start
  async settleOwnHistory(host) {
    if (this._historyDecided || this._uninitialized) return;
    this._historyDecided = true;
    try {
      const own = await this.decideOwnHistory(host);
      if (own === this._ownHistory || this._uninitialized) return;
      this._ownHistory = own;
      await this.setUpCapabilities();
    } catch (error) {
      this.error('Insights: could not decide where the history is kept:', error);
    }
  }

  homeyLanguage() {
    try {
      return this.homey?.i18n?.getLanguage?.() || 'en';
    } catch (error) {
      return 'en';
    }
  }

  // Roles to check a feature's `requireRole` against (as the ViCare device does)
  getRoles() {
    return effectiveRoles(this._roles, inferRoles(this._features));
  }

  /*
    Adds the capabilities the stored features give (never removes one) and sets their options: a
    new capability before it is added too, as on the ViCare device (with Homey's own options a set
    point would be held to 4–35 °C), and every capability on `always` (each start), when Homey
    gives no options for it, or when they differ. A value with Homey's own options (the home
    battery's) gets none. Every step that fails is logged with its capability; one never stops the
    others.
  */
  async setUpCapabilities({ always = false } = {}) {
    const context = this.extraContext();
    const options = profiles.optionsFor(this.kind, context);
    for (const name of profiles.capabilitiesFor(this.kind, context)) {
      const added = !this.hasCapability(name);
      if (added) {
        try {
          if (options[name]) await this.setCapabilityOptions(name, options[name]);
        } catch (error) {
          this.log(`[options] ${name}: options before adding not taken:`, error instanceof Error ? error.message : error);
        }
        try {
          await this.addCapability(name);
          this.log(`Added ${name}`);
        } catch (error) {
          this.error(`Could not add ${name}:`, error);
          continue;
        }
      }
      if (!options[name]) continue;
      const current = capabilityOptionsOf(this, name);
      if (added || always || !current || JSON.stringify(current) !== JSON.stringify(options[name])) await this.applyOptions(name, options[name]);
    }
  }

  // Sets a capability's options and checks that Homey shows them; a failure is logged
  async applyOptions(name, options) {
    try {
      await this.setCapabilityOptions(name, options);
    } catch (error) {
      this.error(`[options] Could not set the options of ${name}:`, error);
      return false;
    }
    const shown = capabilityOptionsOf(this, name);
    if (optionsTook(shown, options)) return true;
    this.error(`[options] The options of ${name} did not take: Homey shows`, shown === null ? 'none' : JSON.stringify(shown));
    return false;
  }

  // Options that follow the Viessmann device (the program picker's `setable` and `values`), set
  // again after a poll that changed them
  async followCommandOptions() {
    for (const name of this.getCapabilities()) await this.followOptions(name);
  }

  // The same for one capability, as on the ViCare device (capabilitySetup.js → followOptions):
  // with `nextValue` before the device shows it, without it afterwards; a failure is logged
  async followOptions(name, nextValue = undefined) {
    const context = { ...this.extraContext(), nextValue };
    const { source } = profiles.profileOf(this.kind, context).find((capability) => capability.name === name) || {};
    const keys = source ? featureMapper.derivedByName(source)?.followsCommands : undefined;
    if (!keys) return;
    try {
      const wanted = profiles.optionsFor(this.kind, context)[name];
      if (wanted && commandOptionsChanged(keys, capabilityOptionsOf(this, name) || {}, wanted)) await this.setCapabilityOptions(name, wanted);
    } catch (error) {
      this.error(`Could not update the options of ${name}:`, error);
    }
  }

  // A listener per writable capability; a value that equals the current one, while that one is
  // current, sends nothing (echoGuard.js). One log line per write (writeLog.js)
  registerListeners() {
    for (const name of this.getCapabilities()) {
      const writable = profiles.writableCapability(this.kind, this.extraContext(), name);
      if (this._listeners.includes(name) || !writable) continue;
      this.registerCapabilityListener(name, async (value) => {
        if (isEcho(this, name, value, { writtenName: writable.source })) {
          logUnchanged(this, name, value);
          return;
        }
        await loggedWrite(this, name, value, () => this.writeCapability(name, value));
      });
      this._listeners.push(name);
    }
  }

  /* The shared poll (driver.js) */

  /** @returns {any} the ViCare driver (driver.js) */
  pollHost() {
    return this.homey.drivers.getDriver(POLL_DRIVER);
  }

  // Key of the Viessmann device's poller
  getPollingKey() {
    return pollingKey({ installationId: this._installationId, gatewaySerial: this._gatewaySerial, deviceId: this._deviceId });
  }

  // The Homey devices that share this device's poll, this one included (driver.js); none when the
  // poll driver is not ready
  sharingDevices() {
    try {
      return this.pollHost().devicesSharingPoll(this.getPollingKey());
    } catch (error) {
      return [];
    }
  }

  // Shares the poll of the Viessmann device, then decides where its history is kept; tries again
  // later when the poll driver is not ready
  async joinPoll(attempt = 0) {
    let host;
    try {
      host = this.pollHost();
      await host.follow(this.getPollingKey(), this);
    } catch (error) {
      this.error('Could not join the poll, trying again:', error);
      if (!this._uninitialized) {
        this._joinTimer = this.homey.setTimeout(() => {
          this._joinTimer = null;
          if (!this._uninitialized) this.joinPoll(attempt + 1).catch((retryError) => this.error('Could not join the poll:', retryError));
        }, Math.min(JOIN_RETRY_FIRST * 2 ** attempt, JOIN_RETRY_MAX));
      }
      return;
    }
    await this.settleOwnHistory(host);
  }

  async stopUpdates() {
    this._uninitialized = true;
    this._boosts?.stop();
    if (this._joinTimer) this.homey.clearTimeout(this._joinTimer);
    this._joinTimer = null;
    try {
      await this.pollHost().unfollow(this.getPollingKey(), this);
    } catch (error) {
      this.error('Could not leave the poll:', error);
    }
  }

  // The feature paths a poll needs for this device (driver.js adds them to the request)
  pollPaths() {
    return profiles.pollPaths(this.kind, this.extraContext());
  }

  // Rooms and the home battery have an interval of their own; heating circuits and hot water follow
  // the automatic one
  pollInterval() {
    return profiles.KINDS[this.kind].pollInterval;
  }

  // The request when this device polls for its Viessmann device (no ViCare device for it)
  async getFeatures({ useFilter = false, extraPaths = [] } = {}) {
    return this.oAuth2Client.getFeatures({
      installationId: this._installationId,
      gatewaySerial: this._gatewaySerial,
      deviceId: this._deviceId,
      filter: useFilter ? this.featureFilter(extraPaths) : undefined,
    });
  }

  // What that request asks for: the paths of every extra device that shares the poll
  featureFilter(extraPaths = []) {
    const paths = extraPaths.length > 0 ? extraPaths : this.pollPaths();
    return [...new Set(paths)].join(',');
  }

  /**
   * The features of every device on this device's gateway, or only the names in `filter`
   * (gatewayReader.js).
   * @param {{ filter?: string }} [request]
   */
  async getGatewayFeatures({ filter } = {}) {
    return this.oAuth2Client.getGatewayFeatures({
      installationId: this._installationId, gatewaySerial: this._gatewaySerial, filter,
    });
  }

  // Whether every followed device on the gateway is read with one request because of this device
  // (gatewayReader.js)
  sharesGatewayRead() {
    return profiles.KINDS[this.kind].gatewayRead === true;
  }

  recordPollError(error) {
    this.getMonitor().onPollError(error);
  }

  // While failed polls make the device unavailable, what it does now is unknown (the home battery's
  // power), so that Homey Energy does not go on counting the last figure; as on the ViCare device
  async clearPower() {
    if (this._uninitialized) return;
    for (const name of profiles.emptiedWhen(this.kind, this.extraContext(), 'unavailable')) await this.showValue(name, null);
  }

  getMonitor() {
    if (!this._monitor) this._monitor = new ExtraDeviceMonitor(this);
    return this._monitor;
  }

  /*
    A poll response of the Viessmann device: shows the values of this device's part, adds values
    whose sensor is reported for the first time, and checks the writes. A response without any
    of the device's features changes nothing (returns false). Only data the device cannot use
    makes it unavailable; Homey refusing the availability or the last seen time is logged. Never
    throws.
  */
  async onSharedFeatures(rawResponse) {
    if (this._uninitialized) return false;
    // The poll's triggers fire after all of its values (pollTriggers.js)
    return applyingPoll(() => this.applySharedFeatures(rawResponse),
      (error) => this.error('Could not run a trigger of the poll:', error));
  }

  async applySharedFeatures(rawResponse) {
    try {
      const response = profiles.responseFor(this.kind, this.extraContext(), rawResponse);
      if (!response) return false;
      this._commands = featureMapper.updatedCommands(response, this._commands);
      this._commandsReadAt = Date.now();
      await this.followCommandOptions();
      recordFeatures(this, response);
      await this.addNewPaths(response);
      this.logUnknownNames(response);

      const frozen = this.getMonitor().checkLifeSigns(profiles.lifeSigns(this.kind, this.extraContext(), rawResponse));
      const readings = profiles.KINDS[this.kind].ownSource ? new Map() : this.readCapabilityValues(response);
      for (const [name, reading] of readings) {
        if (reading.value !== undefined) this._readings.set(name, reading);
        else if (reading.gone) this._readings.delete(name);
      }
      for (const [name, { value, gone }] of profiles.valuesFor(this.kind, this.extraContext(), response, readings, { frozen })) {
        if (!this.hasCapability(name)) continue;
        if (value !== undefined) await this.showValue(name, value);
        else if (gone && this.getCapabilityValue(name) !== null) await this.showValue(name, null);
      }
      await this.rememberHotWaterMode();
      await this.getMonitor().onResponse(response, rawResponse);
    } catch (error) {
      this.error('Could not apply a poll:', error);
      await setAvailabilitySafely(this, false, error instanceof Error ? error.message : String(error));
      return true;
    }
    // As on the ViCare device (featureUpdates.js): a failure here is logged, the device stays
    // available
    if (!this.getAvailable()) await setAvailabilitySafely(this, true);
    await markSeen(this);
    return true;
  }

  // A value whose sensor is reported for the first time (e.g. a room sensor connected later), or
  // a program the circuit had not stored: stored with its commands
  async addNewPaths(response) {
    const found = profiles.newPaths(this.kind, this.extraContext(), response);
    if (found.length === 0) return;
    this._features = [...this._features, ...found];
    await this.setStoreValue('features', this._features);
    await this.setStoreValue('commandMetadata', this._commands);
    await this.setUpCapabilities();
    this.registerListeners();
  }

  // A name the app does not know (a state of the home battery): logged the first time this run
  logUnknownNames(response) {
    for (const [name, unknown] of profiles.unknownNames(this.kind, this.extraContext(), response)) {
      if (this._unknownLogged.has(unknown)) continue;
      this._unknownLogged.add(unknown);
      this.log(`Unknown value for ${name}: ${unknown}`);
    }
  }

  // Heat switches hot water back to the mode it had before it was switched off
  async rememberHotWaterMode() {
    if (this.kind !== 'hotWater') return;
    const mode = this._readings.get('thermostat_mode.hotWater')?.value;
    if (typeof mode === 'string' && mode !== profiles.HOT_WATER_OFF && mode !== this.getStoreValue('lastHotWaterMode')) {
      await this.setStoreValue('lastHotWaterMode', mode);
    }
  }

  // Shows a value on one of the device's own capabilities, with the options it needs in place
  // before it (followOptions), and fires its trigger cards when it changed (its driver's cards with
  // a kind, flowHandlers.js); a failure is logged
  async showValue(name, value) {
    try {
      if (!this.hasCapability(name)) return;
      const previous = this.getCapabilityValue(name);
      if (previous === value) return;
      await this.followOptions(name, value);
      await this.setValueWithOptions(name, value);
      await this.followOptions(name);
      // During a poll, after all of its values (pollTriggers.js)
      await fireAfterPoll(() => fireValueTriggers(this, name, value, previous));
    } catch (error) {
      this.error(`Failed to set capability ${name}:`, error);
    }
  }

  /*
    Sets a value and reads it back. When Homey refuses it, or shows another value (it holds a value
    to the capability's limits without a word, e.g. 55 °C as 35 °C with its own options), the
    capability's options are set again and the value once more, the first time this run; what
    still does not show is logged.
  */
  async setValueWithOptions(name, value) {
    /** @type {unknown} */
    let refused;
    try {
      await this.setCapabilityValue(name, value);
    } catch (error) {
      refused = error;
    }
    const shown = refused ? undefined : this.getCapabilityValue(name);
    if (!refused && sameValue(shown, value)) return;
    const problem = refused ? `refused ${value}` : `shows ${shown} instead of ${value}`;
    const options = profiles.optionsFor(this.kind, { ...this.extraContext(), nextValue: value })[name];
    if (this._optionsRetried.has(name) || !options) {
      this.error(`[options] Homey ${problem} for ${name}`);
      if (refused) throw refused;
      return;
    }
    this._optionsRetried.add(name);
    this.error(`[options] Homey ${problem} for ${name}, setting its options again:`, refused || JSON.stringify(options));
    await this.applyOptions(name, options);
    await this.setCapabilityValue(name, value);
    const after = this.getCapabilityValue(name);
    if (sameValue(after, value)) this.log(`[options] ${name} shows ${value} after its options were set again`);
    else this.error(`[options] ${name} still shows ${after} instead of ${value}`);
  }

  /* Writes: the same path as the ViCare device's (capabilityWrites.js) */

  // Writes a value of the device through the configured capability it shows
  // From a capability listener or a Flow action. The value shown may be behind the heating system
  // when no poll or write showed it in the last minute (echoGuard.js)
  async writeCapability(name, value, options = {}) {
    const context = this.extraContext();
    const capability = profiles.writableCapability(this.kind, context, name);
    if (!capability) throw new Error(`${name} cannot be changed`);
    const { shownMayBeBehind = !shownIsCurrent(this, [capability.source || name]) } = options;
    let sourceValue = value;
    if (capability.toSource) {
      try {
        sourceValue = capability.toSource(value, {
          current: this._readings.get(capability.source || '')?.value,
          lastOnMode: this.getStoreValue('lastHotWaterMode'),
          context,
          shownMayBeBehind,
        });
      } catch (error) {
        throw userErrorFrom(this, error);
      }
      // The Viessmann device already has a fitting value
      if (sourceValue === null) {
        await this.showValue(name, value);
        return true;
      }
      // Hot water switched off: "heat" brings back the mode it has now, also one chosen since the
      // last poll (written values show in the readings)
      if (sourceValue === profiles.HOT_WATER_OFF) await this.rememberHotWaterMode();
    }
    return capabilityWrites.writeCapability(this, /** @type {string} */ (capability.source), sourceValue, { shownMayBeBehind, restoring: options.restoring });
  }

  // A program switch that stopped after its first step: finished or undone once a poll shows
  // where the device is (boost.js), as on the ViCare device
  afterPartialWrite(capabilityName, previous, wanted, error) {
    return boostsOf(/** @type {any} */ (this)).partlyWritten(capabilityName, previous, wanted, error);
  }

  /*
    The parts of a device capabilityWrites.js and commands.js use. They speak of the configured
    capabilities (config/); the device shows them on its own (extraProfiles.js → shownFrom).
  */

  deviceContext() {
    return {
      features: this._features,
      operatingModes: this._operatingModes,
      commandMetadata: this._commands,
      language: this.homeyLanguage(),
      currentValue: (capabilityName) => this._readings.get(capabilityName)?.value,
    };
  }

  readCapabilityValues(response) {
    return featureMapper.readValues(response, this.getRoles(), { language: this.homeyLanguage(), features: this._features, commandMetadata: this._commands });
  }

  // A written value of a configured capability: remembered, and shown where the device shows it
  async setCapabilityValueIfPossible(capabilityName, value) {
    this._readings.set(capabilityName, { value, gone: false });
    for (const shown of profiles.shownFrom(this.kind, this.extraContext(), capabilityName, value)) {
      await this.showValue(shown.name, shown.value);
    }
  }

  executeCommand(path, capability, value, options = {}) {
    return capabilityWrites.executeCommand(this, path, capability, value, options);
  }

  showWrittenValues(values, properties) {
    return capabilityWrites.showWrittenValues(this, values, properties);
  }

  checkOperatingMode(path, value) {
    capabilityWrites.checkOperatingMode(this, path, value);
  }

}

module.exports = { ExtraDevice, ExtraDeviceMonitor, POLL_DRIVER };
