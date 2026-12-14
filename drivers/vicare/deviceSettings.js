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

// What changing a device setting does (device.onSettings): the update interval and the event log
// (refused before anything changes when they would plan more API calls a day than the account can
// spare and more than it plans now, pollPlan.js), the optional groups of values (optionalGroups.js) and the heating circuit
// the device works on. Switching circuits reads all features once, shows the new circuit's values
// from that read and pauses the device's poller meanwhile; when anything fails, the previous
// circuit's metadata is restored. An error thrown here is shown by Homey, which then keeps the
// previous setting.

const { FEATURES } = require('./config');
const { isGroupSetting, enabledGroups } = require('./optionalGroups');
const { withinPlan, PLANNED_LIMIT } = require('./pollPlan');
const { translate, repairError } = require('../../lib/errorMessages');
const { circuitNumber } = require('./heatingCircuit');

/**
 * Refuses settings that would plan more API calls a day than the account can spare (pollPlan.js);
 * a change that plans no more than now is always taken, so that an account already over the plan
 * (devices added since) can get under it again.
 * @param {any} device the ViessmannDevice
 * @param {Record<string, any>} newSettings
 */
function checkPollSettings(device, newSettings) {
  const sessionId = device.getStoreValue('OAuth2SessionId');
  const settings = { pollInterval: newSettings.pollInterval, eventLog: newSettings.eventLog };
  const calls = device.driver.plannedCallsPerDay(sessionId, { device, settings });
  if (withinPlan(calls) || calls <= device.driver.plannedCallsPerDay(sessionId)) return;
  throw new Error(translate(device.homey, 'device_settings.too_many_calls', { calls, limit: PLANNED_LIMIT }));
}

/**
 * Tells the user (a notification) when the devices of the account of a device just added plan
 * more API calls a day than the account can spare: adding a device is never refused for it, and
 * the device settings let the user choose longer intervals. Never throws.
 * @param {any} device a device of any of the app's drivers
 */
async function warnWhenOverPlan(device) {
  try {
    const calls = device.driver.plannedCallsPerDay(device.getStoreValue('OAuth2SessionId'));
    if (withinPlan(calls)) return;
    const excerpt = translate(device.homey, 'status.plan_exceeded', { device: device.getName(), calls, limit: PLANNED_LIMIT });
    await device.homey.notifications.createNotification({ excerpt });
  } catch (error) {
    device.error('Could not check the planned API calls:', error);
  }
}

/**
 * Uses the new update interval and event log setting at once (device.getPollSetting gives them
 * before Homey saves the settings): reschedules the next poll, without an extra poll.
 * @param {any} device the ViessmannDevice
 * @param {Record<string, any>} newSettings
 */
async function applyPollSettings(device, newSettings) {
  device._pollSettings = { pollInterval: newSettings.pollInterval, eventLog: newSettings.eventLog };
  if (device._uninitialized) return;
  await device.driver._startPolling(device, device.getPollingKey());
  device.getMonitor().scheduleEventLog();
}

/**
 * Adds or removes the capabilities of the optional groups (optionalGroups.js), without an API
 * call.
 * @param {any} device the ViessmannDevice
 * @param {string[]} groups the groups that are on
 */
async function applyEnabledGroups(device, groups) {
  device._enabledGroups = groups;
  await device.initializeCapabilities();
  await device.updateCapabilityOptions();
  // The configured options offer the generic modes: back to the device's own (as on every start)
  await device.initializeOperatingModes();
  await device.registerCapabilityListeners();
}

/**
 * The heating circuit setting as the circuit to read: 'auto' or a circuit number.
 * @param {unknown} setting
 * @returns {string}
 */
function circuitSetting(setting) {
  const selectedCircuit = String(setting).trim();
  if (selectedCircuit !== 'auto' && !/^\d+$/.test(selectedCircuit)) {
    throw new Error(`Unknown heating circuit setting: ${selectedCircuit}`);
  }
  return selectedCircuit;
}

/**
 * The error for a heating circuit the installation does not have, in the user's language (English
 * when there is no translation), with the circuits numbered from 1 as users see them.
 * @param {any} homey
 * @param {{ circuit: string, available: string[] }} error from detectHeatingCircuit
 * @returns {string}
 */
function circuitNotAvailableMessage(homey, { circuit, available }) {
  const tags = { circuit: circuitNumber(circuit), available: available.length > 0 ? available.map(circuitNumber).join(', ') : '–' };
  return translate(homey, 'device_settings.heating_circuit_not_available', tags);
}

/**
 * The capabilities of heating circuit features that the new circuit does not report.
 * @param {string[]} reportedFeatures the new circuit's features (circuit-normalized)
 * @returns {string[]}
 */
function circuitCapabilitiesNotReported(reportedFeatures = []) {
  return Object.entries(FEATURES)
    .filter(([path]) => path.startsWith('heating.circuits.0.') && !reportedFeatures.includes(path))
    .flatMap(([, feature]) => feature.capabilities.map(({ capabilityName }) => capabilityName));
}

/**
 * After switching circuits, per-circuit capabilities whose feature the new circuit does not report
 * would keep showing the old circuit's values. Their values become unknown (null); the
 * capabilities themselves stay.
 * @param {any} device the ViessmannDevice
 * @param {string[]} [reportedFeatures]
 */
async function clearValuesNotReportedBy(device, reportedFeatures = []) {
  for (const capabilityName of circuitCapabilitiesNotReported(reportedFeatures)) {
    if (device.hasCapability(capabilityName) && device.getCapabilityValue(capabilityName) !== null) {
      try {
        await device.setCapabilityValue(capabilityName, null);
      } catch (error) {
        device.error(`Could not clear ${capabilityName}:`, error);
      }
    }
  }
}

/**
 * Shows the circuit of `metadata` from an unfiltered response: its metadata, its values (a mode
 * that differs from the other circuit's is not a mode change, so no trigger fires), and no value
 * the circuit does not report. Writes remembered for the other circuit are forgotten: they say
 * nothing about this one.
 * @param {any} device the ViessmannDevice
 * @param {any} response the unfiltered features response
 * @param {Record<string, any>} metadata
 * @param {string[] | undefined} reported the circuit's features (circuit-normalized); undefined:
 *   not known, nothing is cleared
 * @param {boolean} circuitChanged
 */
async function showCircuit(device, response, metadata, reported, circuitChanged) {
  await device.applyCircuitMetadata(metadata);
  if (circuitChanged) {
    device.getMonitor().forgetWrites();
    if (reported) await clearValuesNotReportedBy(device, reported);
  }
  // Show the circuit's values now, without waiting for (or adding) a poll
  await device.onFeaturesUpdated(response, false, { triggers: !circuitChanged });
}

/**
 * Switches the device to the heating circuit of the setting. One unfiltered read gives both the
 * new circuit's metadata and its current values. A different mode on the new circuit is not a
 * mode change, so heating-mode-changed does not fire for the switch itself. Returns how to switch
 * back (when a later setting fails, Homey keeps the previous ones).
 * @param {any} device the ViessmannDevice
 * @param {Record<string, any>} newSettings
 * @returns {Promise<() => Promise<void>>}
 */
async function changeHeatingCircuit(device, newSettings) {
  const selectedCircuit = circuitSetting(newSettings.heatingCircuit);
  let response;
  try {
    response = await device.getFeatures();
  } catch (error) {
    // Homey shows the message: an expired login says Repair in the user's language
    throw repairError(device.homey, error);
  }
  let fresh;
  try {
    fresh = device.driver._readDeviceMetadata(response, selectedCircuit);
  } catch (error) {
    // Homey shows the message and keeps the previous value; nothing has changed yet
    if (/** @type {any} */ (error).code === 'heating_circuit_not_available') {
      throw new Error(circuitNotAvailableMessage(device.homey, /** @type {any} */ (error)));
    }
    throw error;
  }
  const metadata = device.mergeRefreshedMetadata(fresh);
  // A temporary change of the heating curve is undone on the circuit it was made on (boost.js)
  if (metadata.heatingCircuitId !== device._heatingCircuitId) await device._boosts?.endCircuitBoosts();
  // Pausing (not replacing) the poller keeps its backoff and Retry-After; a poll still in
  // progress for the old circuit is dropped
  await device.driver._pausePolling(device.getPollingKey(), device);
  const previous = {
    heatingCircuitId: device._heatingCircuitId,
    // The feature list only grows, also when the switch is rolled back
    features: metadata.features,
    constraints: device._constraints,
    operatingModes: device._operatingModes,
    commandMetadata: device._commands,
  };
  const circuitChanged = metadata.heatingCircuitId !== previous.heatingCircuitId;
  // Back to the previous circuit, with its values from the same read
  const switchBack = async () => {
    let reported;
    try {
      reported = device.driver._readDeviceMetadata(response, String(previous.heatingCircuitId)).features;
    } catch (error) {
      reported = undefined;
    }
    await showCircuit(device, response, previous, reported, circuitChanged);
  };
  try {
    await showCircuit(device, response, metadata, fresh.features, circuitChanged);
  } catch (error) {
    await switchBack().catch((undoError) => device.error('Could not switch back to the previous heating circuit:', undoError));
    throw error;
  } finally {
    device.resumePolling();
  }
  return async () => {
    if (!circuitChanged) return;
    await device.driver._pausePolling(device.getPollingKey(), device);
    try {
      await switchBack();
    } finally {
      device.resumePolling();
    }
  };
}

/**
 * Applies changed device settings, in Homey's onSettings order: poll settings are checked first.
 * When a step fails, Homey keeps the previous settings, so the steps already applied are undone
 * too: the device does not work with settings Homey does not show.
 * @param {any} device the ViessmannDevice
 * @param {{ newSettings: Record<string, any>, changedKeys: string[] }} event
 */
async function applySettings(device, { newSettings, changedKeys }) {
  const pollSettingsChanged = changedKeys.includes('pollInterval') || changedKeys.includes('eventLog');
  // Refused before anything changes
  if (pollSettingsChanged) checkPollSettings(device, newSettings);
  /** @type {(() => Promise<void>)[]} */
  const undo = [];
  try {
    if (changedKeys.includes('heatingCircuit')) undo.push(await changeHeatingCircuit(device, newSettings));
    if (changedKeys.some(isGroupSetting)) {
      const groups = device.getEnabledGroups();
      undo.push(() => device.applyEnabledGroups(groups));
      await device.applyEnabledGroups(enabledGroups(newSettings));
    }
    if (pollSettingsChanged) {
      const pollSettings = device._pollSettings;
      undo.push(async () => {
        // eslint-disable-next-line no-param-reassign
        device._pollSettings = pollSettings;
      });
      await applyPollSettings(device, newSettings);
    }
  } catch (error) {
    for (const step of undo.reverse()) {
      try {
        await step();
      } catch (undoError) {
        device.error('Could not undo a setting:', undoError);
      }
    }
    throw error;
  }
}

module.exports = {
  applySettings, applyEnabledGroups, circuitSetting, circuitNotAvailableMessage, circuitCapabilitiesNotReported, checkPollSettings, warnWhenOverPlan,
};
