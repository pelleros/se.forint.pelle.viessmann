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

'use strict';

// The ViCare driver: it pairs the heating devices, registers the Flow cards and polls every
// Viessmann device, also for the extra devices of the other drivers (heating circuits, hot water,
// rooms; see extraDevice.js). This class holds the pollers and the trigger cards and wires them
// to the Homey SDK; the logic is in
//   pollPlan.js           how often a device is polled and what a poll asks for
//   gatewayReader.js      one request for every device of a gateway with a home battery
//   lib/DevicePoller.js   the polling loop: no overlap, backoff, Retry-After
//   lib/apiError.js       how long a poll waits after an error (retryDelay, maxBackoff)
//   lib/errorMessages.js  what a device says when its polls fail (pollErrorMessage)
//   pairSession.js        the pairing views and the entries of the device list
//   repairSession.js      Repair ends with what the first poll of the new login says
//   deviceMetadata.js     what a device stores from its features
//   flowHandlers.js       how the condition and action cards run

const { OAuth2Driver } = require('homey-oauth2app');
const DevicePoller = require('../../lib/DevicePoller');
const { FEATURES, PATHS } = require('./config');
const { FLOW_CONDITIONS, FLOW_ACTIONS, FLOW_TRIGGERS } = require('./flowCards');
const { registerFlowCards, valueTriggerCards } = require('./flowHandlers');
const { readDeviceMetadata } = require('./deviceMetadata');
const { pairedCapabilities } = require('./capabilitySetup');
const { pollErrorMessage, translate } = require('../../lib/errorMessages');
const { retryDelay, maxBackoff } = require('../../lib/apiError');
const {
  PairSession, deviceName, checkInstallations, summarizeInstallations, heatingDevices, featureReadError, pairedDevice, pairingError,
} = require('./pairSession');
const { repairDevice } = require('./repairSession');
const {
  pollInterval, plannedCallsPerDay, sharedPollCallsPerDay, followersInterval, energyInterval, callsSavedTogether,
  isExtendedPoll, pollingKey, responseIsCurrent,
} = require('./pollPlan');
const GatewayReader = require('./gatewayReader');
const GatewayPart = require('./gatewayPart');
const { matchesEventCode } = require('./eventLog');
const { maskId, maskDeviceKey } = require('../../lib/logPrivacy');

// When an extra device joins a poll whose last response holds none of its values, the next poll
// comes this soon (instead of an interval later)
const JOIN_POLL_DELAY = 10 * 1000;

module.exports = class ViessmannDriver extends OAuth2Driver {

  static FEATURES = FEATURES;
  static PATHS = PATHS;

  _devicePollers = new Map();
  // The Homey devices that share each poller (see Polling below)
  _pollTargets = new Map();
  // Reads the devices of a gateway with a home battery together (gatewayReader.js)
  _gatewayReader = new GatewayReader({
    askings: () => this._askings(),
    readOwn: (asking) => this._readOwn(asking),
    pollerOf: (deviceKey) => this._devicePollers.get(deviceKey),
    log: (...args) => this.log(...args),
    error: (...args) => this.error(...args),
  });

  _triggerCards = new Map();
  // Triggers the app fires for events (flowCards.js `event: true`), by card id
  _eventTriggerCards = new Map();
  // Trigger cards with a kind (flowHandlers.js), per capability
  _valueTriggers = new Map();

  async onOAuth2Init() {
    try {
      this.log('Starting onOAuth2Init');

      // Register all triggers from flowCards.js
      await this._registerTriggerCards();

      // Register Flow Cards
      this.log('Registering flow cards');
      this._registerFlowCards();
      this.log('Flow cards registered');

      this.log('onOAuth2Init completed');
    } catch (error) {
      this.error('Error in onOAuth2Init:', error);
      throw error;
    }
  }

  /* Flow cards */

  async _registerTriggerCards() {
    // Register all triggers from FLOW_TRIGGERS: those with a kind per capability (flowHandlers.js)
    const triggers = Object.values(FLOW_TRIGGERS);
    this._valueTriggers = valueTriggerCards(this.homey, triggers);
    for (const trigger of triggers.filter((candidate) => candidate.event || !candidate.kind)) {
      const triggerCard = this.homey.flow.getDeviceTriggerCard(trigger.id);
      if (trigger.event) {
        this._eventTriggerCards.set(trigger.id, triggerCard);
        // A card with a code argument fires only for that code
        if (trigger.id === 'event-code-logged' && typeof triggerCard.registerRunListener === 'function') {
          triggerCard.registerRunListener(async (args, state) => matchesEventCode(args, state));
        }
      } else {
        this._triggerCards.set(trigger.capability, triggerCard);
      }
    }
  }

  // Fires an event trigger (see flowCards.js) for a device
  async triggerEvent(id, device, tokens = {}, state = {}) {
    const card = this._eventTriggerCards.get(id);
    if (!card) throw new Error(`No event trigger card: ${id}`);
    await card.trigger(device, tokens, state);
  }

  // The trigger cards with a kind for a capability, as { card, mapping }
  getValueTriggers(capabilityName) {
    return this._valueTriggers.get(capabilityName) || [];
  }

  // The trigger card a capability fires itself (heating-mode-changed), or null when it has none
  getTriggerCard(capabilityName) {
    return this._triggerCards.get(capabilityName) || null;
  }

  // The run listeners of the condition and action cards (flowHandlers.js)
  _registerFlowCards() {
    this.log('Starting to register flow cards');
    registerFlowCards(this, { conditions: Object.values(FLOW_CONDITIONS), actions: Object.values(FLOW_ACTIONS) });
    this.log('Finished registering flow cards');
  }

  /* Polling */

  /*
    One poller per Viessmann device (its polling key), shared by the Homey devices that show it:
    the device of this driver (`main`) and the extra devices of the other drivers (`followers`,
    see extraDevice.js: heating circuits, hot water, rooms). A poll asks once for what all of
    them need and hands the response to each, so an extra device costs no API calls of its own.
    Without a main device the first follower makes the request, at the automatic interval or the
    followers' own (rooms); a main device added later takes over, and when it is deleted the
    followers keep polling.
    On a gateway with a home battery a poll's answer comes from one request for all its devices
    (gatewayReader.js).
  */

  // The Homey devices of a polling key: { main, followers, lastResponse, lastResponseAt }, and what
  // the reads of their gateway know of it (`part`)
  _pollTarget(deviceKey) {
    let target = this._pollTargets.get(deviceKey);
    if (!target) {
      target = {
        main: undefined, followers: new Set(), lastResponse: undefined, lastResponseAt: 0, part: new GatewayPart(),
      };
      this._pollTargets.set(deviceKey, target);
    }
    return target;
  }

  // A device's poll interval: its setting, or automatic (see pollPlan.js)
  _calculatePollInterval(device, count = this._polledDeviceCount()) {
    return pollInterval(device?.getPollSetting?.('pollInterval'), count);
  }

  // How often a device of this driver is updated: at its poll interval, or more often when a read
  // for its gateway brings it along
  updateInterval(device) {
    return Math.min(this._calculatePollInterval(device), this._updateInterval(device.getPollingKey?.()));
  }

  // The same for a polling key: the shortest interval of the devices read together
  _updateInterval(deviceKey) {
    const together = this._gatewayReader.shared().find((keys) => keys.includes(deviceKey)) || [deviceKey];
    return Math.min(...together.map((key) => this._groupInterval(key)));
  }

  // Heating devices polled at the automatic interval: the devices of this driver, and the
  // Viessmann devices polled only for extra devices (rooms and a home battery have an interval of
  // their own). Those read `together` count as one
  _polledDeviceCount(together = this._gatewayReader.shared()) {
    const devices = this.getDevices();
    const keys = new Set(devices.map((device) => device.getPollingKey?.()).filter(Boolean));
    let count = devices.length;
    for (const [key, target] of this._pollTargets) {
      if (!target.main && !keys.has(key) && this._isHeating(target)) count += 1;
    }
    for (const group of together) {
      count -= Math.max(0, group.filter((key) => this._isHeating(this._pollTargets.get(key))).length - 1);
    }
    return count;
  }

  // Whether a polling key is a heating device: it has a ViCare device, or extra devices without an
  // interval of their own
  _isHeating(target) {
    if (target.main) return true;
    return target.followers.size > 0 && followersInterval([...target.followers]) === undefined;
  }

  // The interval of a key's poller: its main device's, else the followers' own or automatic
  _groupInterval(deviceKey, count = this._polledDeviceCount()) {
    const target = this._pollTargets.get(deviceKey);
    if (target?.main) return this._calculatePollInterval(target.main, count);
    const followers = [...(target?.followers || [])];
    if (followers.some((follower) => follower.sharesGatewayRead?.())) return this._batteryInterval(followers[0]);
    return followersInterval(followers) ?? this._calculatePollInterval(undefined, count);
  }

  // The interval of a home battery's poller (pollPlan.js → energyInterval)
  _batteryInterval(battery) {
    const sessionId = battery.getStoreValue('OAuth2SessionId');
    const ofLogin = [...this._pollTargets.values()].filter(({ main, followers }) => (main || [...followers][0])?.getStoreValue?.('OAuth2SessionId') === sessionId);
    const heating = this.getDevices().some((device) => device.getStoreValue?.('OAuth2SessionId') === sessionId)
      || ofLogin.some((target) => this._isHeating(target));
    const batteries = ofLogin.filter(({ followers }) => [...followers].some((follower) => follower.sharesGatewayRead?.()));
    return energyInterval({ heating, batteries: batteries.length });
  }

  // The API calls a day the devices of a Viessmann login plan; `changed` holds the settings of a
  // device whose change is being saved: with them the account must also manage when every device is
  // read on its own. Polls made only for extra devices count too
  plannedCallsPerDay(sessionId, changed = {}) {
    const together = changed.device ? [] : this._gatewayReader.shared();
    const count = this._polledDeviceCount(together);
    const settings = this.getDevices()
      .filter((device) => device.getStoreValue?.('OAuth2SessionId') === sessionId)
      .map((device) => (device === changed.device ? changed.settings : {
        pollInterval: device.getPollSetting?.('pollInterval'), eventLog: device.getPollSetting?.('eventLog'),
      }));
    const sharedPolls = [...this._pollTargets.entries()]
      .filter(([, target]) => !target.main && [...target.followers][0]?.getStoreValue?.('OAuth2SessionId') === sessionId)
      .map(([key]) => this._groupInterval(key, count));
    const saved = together
      .filter(([key]) => this._pollSource(key)?.getStoreValue?.('OAuth2SessionId') === sessionId)
      .reduce((calls, keys) => calls + callsSavedTogether(keys.map((key) => this._groupInterval(key, count))), 0);
    return plannedCallsPerDay(settings, count) + sharedPollCallsPerDay(sharedPolls) - saved;
  }

  // The extra devices whose Viessmann device is polled for them alone (rooms, or heating circuits
  // and hot water without a ViCare device), with how often they are updated: for the health on the
  // settings page
  sharedPollDevices() {
    return [...this._pollTargets.entries()]
      .filter(([, target]) => !target.main)
      .flatMap(([key, target]) => [...target.followers].map((device) => ({ device, interval: this._updateInterval(key) })));
  }

  async _updateAllPollingIntervals() {
    const newInterval = this._calculatePollInterval();
    const devices = this.getDevices();

    if (process.env.DEBUG) {
      this.log(`Updating polling interval for ${devices.length} devices to ${newInterval / 1000} seconds`);
    }

    await Promise.all(devices.map(async (device) => {
      await this._startPolling(device, pollingKey(device.getStore()));
    }));
  }

  // Polls a device of this driver (and the extra devices that share its poll)
  async _startPolling(device, deviceKey) {
    const target = this._pollTarget(deviceKey);
    const takesOver = !target.main && target.followers.size > 0;
    target.main = device;
    const existing = this._devicePollers.get(deviceKey);
    if (existing) {
      // Started again on a poll that failed (Repair, while extra devices kept the poll): the new
      // login is tried now, not after the old login's backoff
      if (existing.failures > 0) await this._retryFailedPolls(device);
      // Polled only for extra devices so far: the device gets its values now, not an interval later
      else if (takesOver) await existing.pollNow();
      else existing.schedule();
      return;
    }
    await this._startPoller(deviceKey);
  }

  // The polls of the login of a device that started again (Repair gives the login's client a new
  // token) and that failed are made now instead of after their backoff; a wait the API asked for
  // (Retry-After) still stands
  async _retryFailedPolls(device) {
    const sessionId = device.getStoreValue?.('OAuth2SessionId');
    for (const [deviceKey, poller] of [...this._devicePollers]) {
      if (!(poller.failures > 0)) continue;
      const target = this._pollTargets.get(deviceKey);
      const devices = [target?.main, ...(target?.followers || [])].filter(Boolean);
      if (devices.includes(device) || devices.some((other) => other.getStoreValue?.('OAuth2SessionId') === sessionId)) {
        await poller.retryNow();
      }
    }
  }

  // An extra device shares the poll of its Viessmann device: the poll starts when it is the first
  // device of that Viessmann device; otherwise it gets the last response at once while that is
  // current (_currentResponse), and when there is none or it holds none of its values (another
  // heating circuit, or no poll yet), the next poll comes soon (devices joining together share it)
  async follow(deviceKey, follower) {
    const target = this._pollTarget(deviceKey);
    target.followers.add(follower);
    const poller = this._devicePollers.get(deviceKey);
    if (!poller) {
      await this._startPoller(deviceKey);
      return;
    }
    const response = this._currentResponse(deviceKey, poller);
    const used = response ? await this._handTo(follower, response) : false;
    // Joined again on a poll that failed (Repair of an extra device): as for the ViCare device
    if (poller.failures > 0) await this._retryFailedPolls(follower);
    else if (!used) poller.pollSoon(JOIN_POLL_DELAY);
  }

  // The last response of a key's poll while it still shows the Viessmann device as it is
  // (pollPlan.js → responseIsCurrent): not when a poll failed after it (a backoff or Retry-After,
  // also after Repair forgot the failures) and not when the next poll is overdue (a long pause).
  // Otherwise a follower that joins waits for the next poll instead of showing old values as
  // current and marking itself seen
  _currentResponse(deviceKey, poller) {
    const target = this._pollTargets.get(deviceKey);
    if (!target?.lastResponse) return undefined;
    const current = responseIsCurrent({
      receivedAt: target.lastResponseAt, failedAt: poller.failedAt, interval: this._groupInterval(deviceKey), now: Date.now(),
    });
    return current ? target.lastResponse : undefined;
  }

  // The Homey devices that share a poll (the main device and the extra devices of a polling
  // key): a write through one of them shows on the others at once (capabilityWrites.js)
  devicesSharingPoll(deviceKey) {
    const target = this._pollTargets.get(deviceKey);
    return target ? [target.main, ...target.followers].filter(Boolean) : [];
  }

  // An extra device no longer shares the poll (deleted or unloaded)
  async unfollow(deviceKey, follower) {
    const target = this._pollTargets.get(deviceKey);
    if (!target?.followers.delete(follower)) return;
    if (!target.main && target.followers.size === 0) await this._stopPoller(deviceKey);
  }

  async _startPoller(deviceKey) {
    const poller = new DevicePoller({
      homey: this.homey,
      getInterval: () => this._groupInterval(deviceKey),
      poll: async (isStopped, answer) => this._poll(deviceKey, isStopped, answer),
      retryDelay,
      maxBackoff,
      getLogin: () => this._pollSource(deviceKey)?.oAuth2Client?.getLogin?.(),
      onError: async (error, consecutiveErrors, { nextPollAt } = {}) => {
        this.error(`Error polling device ${maskDeviceKey(deviceKey)}:`, error);
        const target = this._pollTargets.get(deviceKey);
        const message = pollErrorMessage(this.homey, error, consecutiveErrors, { nextPollAt });
        for (const device of [target?.main, ...(target?.followers || [])]) {
          if (!device) continue;
          device.recordPollError?.(error);
          if (!message) continue;
          await this._setDeviceAvailability(device, deviceKey, false, message);
          // The power now is unknown while the device is unavailable (deviceMonitor.js)
          await device.clearPower?.();
        }
      },
    });
    // Registered before the first poll, so that _stopPolling (e.g. when the device is
    // deleted) also stops a poll that is still in progress
    this._devicePollers.set(deviceKey, poller);
    this._gatewayReader.deviceAdded(this._pollSource(deviceKey));
    this.log(`Performing initial poll for device: ${maskDeviceKey(deviceKey)}`);
    await poller.start();
  }

  // The device whose login a poll of the key uses: the main device, or the first follower
  _pollSource(deviceKey) {
    const target = this._pollTargets.get(deviceKey);
    return target?.main || [...(target?.followers || [])][0];
  }

  // What every followed Viessmann device asks for now. Nothing without a home battery or solar
  // panels: then no device is read together with another
  _askings() {
    const shares = [...this._pollTargets.values()].some(({ followers }) => [...followers].some((follower) => follower.sharesGatewayRead?.()));
    return shares ? [...this._devicePollers.keys()].map((deviceKey) => this._asking(deviceKey)).filter(Boolean) : [];
  }

  // What the devices of a key ask for now (gatewayReader.js → Asking), or undefined without any
  _asking(deviceKey) {
    const target = this._pollTargets.get(deviceKey);
    const source = this._pollSource(deviceKey);
    if (!target || !source) return undefined;
    const followers = [...target.followers];
    return {
      deviceKey,
      source,
      main: target.main,
      followers,
      extraPaths: [...new Set(followers.flatMap((follower) => follower.pollPaths()))],
      ownInterval: target.main ? 0 : followersInterval(followers) ?? 0,
      part: target.part,
    };
  }

  // One request for every device of the key: the main device's (with the followers' paths), or
  // the first follower's. Only the main device asks for all features now and then
  async _readOwn(asking) {
    const { source, main, extraPaths } = asking;
    const extended = Boolean(main) && isExtendedPoll();
    const request = extraPaths.length > 0 ? { useFilter: !extended, extraPaths } : { useFilter: !extended };
    return { ...asking, features: await source.getFeatures(request), extended };
  }

  // A poll of the key: the answer of a request, or the one another device's poll brought
  async _poll(deviceKey, isStopped, answer) {
    const target = this._pollTargets.get(deviceKey);
    const asking = this._asking(deviceKey);
    if (!asking) return;
    const {
      main, followers, features, extended,
    } = answer || await this._gatewayReader.read(asking);
    // The device was deleted or its polling restarted while the request was running
    if (isStopped()) return;
    target.lastResponse = features;
    target.lastResponseAt = Date.now();
    if (main && target.main === main) {
      if (!main.getAvailable()) {
        await this._setDeviceAvailability(main, deviceKey, true);
      }
      await main.onFeaturesUpdated(features, extended);
    }
    for (const follower of followers) {
      if (target.followers.has(follower)) await this._handTo(follower, features);
    }
  }

  // True when the follower found its values in the response. A follower handles its own errors;
  // one that escapes must not fail the others' poll
  async _handTo(follower, features) {
    try {
      return Boolean(await follower.onSharedFeatures(features));
    } catch (error) {
      this.error('An extra device could not use a poll:', error);
      return false;
    }
  }

  // The main device of the key stops (deleted or unloaded). Extra devices that share the poll
  // keep it: the first of them makes the request from now on. A pause belongs to the main device
  // (circuit change, refresh, "Sort values"), which no longer resumes it once it has stopped, so
  // the poll resumes now: otherwise the extra devices, and a ViCare device added later, would
  // never be polled again
  async _stopPolling(deviceKey) {
    const target = this._pollTargets.get(deviceKey);
    if (target) target.main = undefined;
    if (target?.followers.size) {
      this._resumePolling(deviceKey);
      return;
    }
    await this._stopPoller(deviceKey);
  }

  async _stopPoller(deviceKey) {
    this._pollTargets.delete(deviceKey);
    const poller = this._devicePollers.get(deviceKey);
    if (!poller) return;
    this.log(`Stopping polling for device: ${maskDeviceKey(deviceKey)}`);
    this._devicePollers.delete(deviceKey);
    await poller.stop();
  }

  // Whether the poller of a key waits after failed polls (backoff) or for a Retry-After
  _pollerWaiting(deviceKey) {
    const poller = this._devicePollers.get(deviceKey);
    return Boolean(poller && (poller.failures > 0 || Date.now() < poller.retryAt));
  }

  // The last poll of a key made with a login (the OAuth client's getLogin), or undefined when none
  // comes within `ms` (DevicePoller.pollWith; for repairSession.js)
  async pollWith(deviceKey, login, ms) {
    return this._devicePollers.get(deviceKey)?.pollWith(login, ms);
  }

  // Pauses the poller for a maintenance action of `device` (circuit change, refresh, "Sort
  // values") and keeps its backoff and Retry-After state. Only the key's main device pauses it,
  // and only while it runs: a device that stopped meanwhile (deleted or uninitialised while the
  // action read its features) never resumes the poller, and _stopPolling has already run
  async _pausePolling(deviceKey, device) {
    if (!device || device._uninitialized || this._pollTargets.get(deviceKey)?.main !== device) return;
    await this._devicePollers.get(deviceKey)?.pause();
  }

  // Returns false when the device has no poller
  _resumePolling(deviceKey) {
    const poller = this._devicePollers.get(deviceKey);
    poller?.resume();
    return Boolean(poller);
  }

  // setAvailable/setUnavailable reject (e.g. with 'device_not_found') when the device was
  // deleted meanwhile; log that instead of letting the rejection escape the poll timer
  async _setDeviceAvailability(device, deviceKey, available, message) {
    try {
      if (available) {
        await device.setAvailable();
      } else {
        await device.setUnavailable(message);
      }
    } catch (error) {
      this.error(`Could not mark device ${maskDeviceKey(deviceKey)} as ${available ? 'available' : 'unavailable'}:`, error);
    }
  }

  /* Pairing */

  async onPairListDevices({ oAuth2Client }) {
    // The pairing check and the report use the client of this pairing (see pairSession.js)
    this._pairSession?.captureClient(oAuth2Client);
    try {
      if (process.env.DEBUG) {
        this.log('Starting onPairListDevices');
      }

      if (!oAuth2Client) {
        throw new Error('No OAuth2Client provided');
      }

      const result = await oAuth2Client.getInstallations();

      this.log('[ViessmannDriver::onPairListDevices] Found', summarizeInstallations(result));
      checkInstallations(result, (key, tags) => translate(this.homey, key, tags));

      const devices = [];
      const { version } = this.homey.manifest;

      for (const { gateway, device } of heatingDevices(result)) {
        if (process.env.DEBUG) {
          this.log('[ViessmannDriver::onPairListDevices] installationId:', maskId(gateway.installationId));
          this.log('[ViessmannDriver::onPairListDevices] gatewaySerial:', maskId(gateway.serial));
          this.log('[ViessmannDriver::onPairListDevices] deviceId:', device.id);
        }

        let metadata;
        try {
          metadata = await this._getEnabledFeaturesAndOpModes(oAuth2Client, gateway.installationId, gateway.serial, device.id);
        } catch (error) {
          throw featureReadError(error, gateway, device);
        }
        const name = deviceName(device, devices.map((paired) => paired.name), (key) => translate(this.homey, key));
        const paired = pairedDevice(gateway, device, metadata, { name, version });
        // Homey creates the capabilities with the device, in one step (capabilitySetup.js)
        devices.push({ ...paired, ...pairedCapabilities(paired.store) });
      }

      return devices;
    } catch (error) {
      this.error('Error in onPairListDevices:', error);
      throw pairingError(this.homey, error);
    }
  }

  async _getEnabledFeaturesAndOpModes(oAuth2Client, installationId, gatewaySerial, deviceId, selectedCircuit = 'auto') {
    const rawResponse = await oAuth2Client.getFeatures({
      installationId,
      gatewaySerial,
      deviceId,
    });
    return this._readDeviceMetadata(rawResponse, selectedCircuit);
  }

  // What a device stores from an unfiltered features response, for the selected circuit
  _readDeviceMetadata(rawResponse, selectedCircuit = 'auto') {
    return readDeviceMetadata(rawResponse, selectedCircuit);
  }

  // The SDK's pairing with the views around it (Client ID, check, report): see pairSession.js
  async onPair(socket) {
    try {
      const result = await new PairSession(this, socket).attach(() => super.onPair(socket));
      this.log('Pairing process completed');
      // A new device starts polling in its own onOAuth2Init
      return result;
    } catch (error) {
      this.error('Error in onPair:', error);
      throw error;
    }
  }

  // The SDK's Repair, which also says when the new login's account does not own the Client ID
  async onRepair(socket, device) {
    return repairDevice(socket, device, {
      sdkOnRepair: () => super.onRepair(socket, device), getPollHost: () => this, onError: (...args) => this.error(...args),
    });
  }

};
