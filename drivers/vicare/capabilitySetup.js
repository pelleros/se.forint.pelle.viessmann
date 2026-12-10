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

// Which capabilities a device has, and how they are set up: the capabilities of its stored
// features that its roles and optional groups allow (and the removal of capabilities nothing
// produces any more), their options from the config and the API's limits, the operating modes
// of its heating circuit, and one listener per writable capability. Runs on every start, after
// an extended poll found new features or a response showed a new role, when an optional group is
// turned on or off, when the heating circuit changes and after the maintenance action. The
// mapping itself is in featureMapper.js; this module applies it to a device.

const { hasRoleTags, effectiveRoles, inferRoles } = require('./roles');
const { enabledGroups } = require('./optionalGroups');
const { PATHS, getCapability } = require('./config');
const { MODE_TITLES } = require('./config/modes');
const { featureMapper, mergeOperatingModes } = require('./featureMapper');
const { loggedWrite, logUnchanged } = require('./writeLog');
const { isEcho } = require('./echoGuard');

/** @typedef {import('./featureMapper').ModeValue} ModeValue */

/**
 * Adds the capabilities of every stored feature that the device's roles and optional groups
 * allow, with the API's temperature limits as min/max/step, and removes the capabilities that no
 * stored feature produces any more (or whose group is off). Inferred roles (roles.js) only ever
 * add capabilities: without role tags of its own, a device keeps every capability whose feature
 * is stored.
 * @param {any} device the ViessmannDevice
 */
async function initializeCapabilities(device) {
  // Without a stored feature list (pairings older than 1.0.9 whose refresh failed) every
  // capability would look obsolete; leave them alone until the refresh succeeds
  if (!Array.isArray(device._features)) {
    device.error('No stored feature list, capabilities are left unchanged');
    return;
  }

  const roles = device.getRoles();
  const groups = device.getEnabledGroups();
  const keepAllowed = (/** @type {string} */ path) => featureMapper.isInEnabledGroup(path, groups)
    && (!hasRoleTags(device._roles) || featureMapper.hasRequiredRole(path, roles));

  for (const existingCap of device.getCapabilities()) {
    if (!featureMapper.isProduced(existingCap, device._features, keepAllowed, device._constraints)) {
      await device.removeCapability(existingCap);
      device.log(`Removed capability: ${existingCap}`);
    }
  }

  for (const { path, capability: { capabilityName } } of featureMapper.capabilitiesFor(device._features, roles, groups, device._constraints)) {
    if (device.hasCapability(capabilityName)) continue;
    try {
      await device.setCapabilityOptions(capabilityName, featureMapper.optionsFor(capabilityName, path, device._constraints, device.deviceContext()));
      await device.addCapability(capabilityName);
    } catch (err) {
      device.error(`Error handling capability ${capabilityName} for ${path}:`, err);
    }
  }
}

/**
 * The feature path whose options and limits a capability takes on this device: a derived
 * capability's first source, else the path a write goes through (newer devices name some
 * programs differently). Undefined for a capability that no stored feature produces.
 * @param {string} capabilityName
 * @param {string[] | undefined} storedFeatures
 * @returns {string | undefined}
 */
function optionsPath(capabilityName, storedFeatures) {
  const derived = featureMapper.derivedByName(capabilityName);
  return derived ? derived.sources[0] : featureMapper.commandTarget(capabilityName, storedFeatures)?.path;
}

/**
 * A capability's options as Homey has them, or null when Homey does not give them (a capability
 * added without options may have none to give, and reading them can throw).
 * @param {any} device
 * @param {string} capabilityName
 * @returns {Record<string, any> | null}
 */
function capabilityOptionsOf(device, capabilityName) {
  try {
    return device.getCapabilityOptions(capabilityName) || null;
  } catch (error) {
    return null;
  }
}

/**
 * Whether a capability shows the unit a response gives (Viessmann's consumption of yesterday:
 * gas in m³ or kWh, set by each poll, deviceMonitor.js) rather than its configured one.
 * @param {string} capabilityName
 * @returns {boolean}
 */
function takesResponseUnits(capabilityName) {
  return featureMapper.capabilityByName(capabilityName)?.computed === 'consumptionYesterday';
}

/**
 * Whether options Homey shows differ from the options wanted: in any key that is set (Homey may
 * add keys of its own, which count for nothing). Without options from Homey, they differ. Pure.
 * @param {Record<string, any> | null} shown
 * @param {Record<string, any>} wanted
 * @returns {boolean}
 */
function optionsDiffer(shown, wanted) {
  if (!shown) return true;
  return Object.keys(wanted).some((key) => JSON.stringify(shown[key]) !== JSON.stringify(wanted[key]));
}

/**
 * The device's operating modes, with the translated titles of the modes the app knows.
 * @param {unknown} operatingModes the stored operating modes
 * @returns {ModeValue[]}
 */
function withModeTitles(operatingModes) {
  return (Array.isArray(operatingModes) ? operatingModes : [])
    .map((mode) => (MODE_TITLES[mode?.id] ? { id: mode.id, title: MODE_TITLES[mode.id] } : mode));
}

/**
 * The values of the operating mode capability for a device: the values it offers that the device
 * has (in their order), then the device's other modes, with the titles the app knows. Pure.
 * @param {unknown} currentValues the values the capability offers
 * @param {unknown} operatingModes the stored operating modes
 * @returns {ModeValue[]}
 */
function operatingModeValues(currentValues, operatingModes) {
  return mergeOperatingModes(Array.isArray(currentValues) ? currentValues : [], withModeTitles(operatingModes));
}

/**
 * A capability's options on a device: the configured ones with the API's limits and the options
 * that depend on the device (featureMapper.optionsFor), and for the operating mode the device's
 * own modes (operatingModeValues). Undefined for a capability that no stored feature produces.
 * Pure.
 * @param {string} capabilityName
 * @param {{ features?: string[], constraints?: Record<string, any>, operatingModes?: unknown }} stored
 * @param {import('./config/types').DeviceContext} context
 * @returns {Record<string, any> | undefined}
 */
function deviceOptions(capabilityName, stored, context) {
  const path = optionsPath(capabilityName, stored.features);
  if (!path) return undefined;
  const options = featureMapper.optionsFor(capabilityName, path, stored.constraints, context);
  if (capabilityName !== getCapability(PATHS.HEATING_CIRCUIT_0_MODE).capabilityName) return options;
  if (withModeTitles(stored.operatingModes).length === 0) return options;
  return { ...options, values: operatingModeValues(options.values, stored.operatingModes) };
}

/**
 * The options a start gives a capability (deviceOptions, from the device's stored metadata), or
 * null for a capability no stored feature produces. "Sort values" gives them to a capability
 * whose options Homey does not give (capabilitySort.js).
 * @param {any} device the ViessmannDevice
 * @param {string} capabilityName
 * @returns {Record<string, any> | null}
 */
function configuredOptions(device, capabilityName) {
  const stored = { features: device._features, constraints: device._constraints, operatingModes: device._operatingModes };
  return deviceOptions(capabilityName, stored, device.deviceContext()) || null;
}

/**
 * Sets every capability's options again where they differ from what Homey has, from the config
 * and the API's limits (deviceOptions), so that devices that already have a capability get
 * changed options without a new pairing; an unchanged device sets none (each call costs Homey
 * time). A unit a response gave (takesResponseUnits) stays as Homey shows it.
 * @param {any} device the ViessmannDevice
 */
async function updateCapabilityOptions(device) {
  const context = device.deviceContext();
  const stored = { features: device._features, constraints: device._constraints, operatingModes: device._operatingModes };
  for (const capabilityName of device.getCapabilities()) {
    try {
      const options = deviceOptions(capabilityName, stored, context);
      if (!options) continue;
      const shown = capabilityOptionsOf(device, capabilityName);
      const shownUnits = takesResponseUnits(capabilityName) ? shown?.units : undefined;
      const wanted = typeof shownUnits === 'string' ? { ...options, units: shownUnits } : options;
      if (optionsDiffer(shown, wanted)) await device.setCapabilityOptions(capabilityName, wanted);
    } catch (error) {
      device.error(`Could not update the options of ${capabilityName}:`, error);
    }
  }
}

/**
 * Whether the options Homey shows for a capability have what was set: its English title and its
 * limits (other keys Homey may add or leave out). Pure.
 * @param {Record<string, any> | null} shown
 * @param {Record<string, any>} wanted
 * @returns {boolean}
 */
function optionsTook(shown, wanted) {
  if (!shown) return false;
  return ['min', 'max'].every((key) => !(key in wanted) || shown[key] === wanted[key])
    && (!wanted.title || shown.title?.en === wanted.title.en);
}

/**
 * Whether options that follow the commands the device can run now (a derived capability's
 * `followsCommands`, such as the program picker's `setable`) differ from the current ones.
 * Pure.
 * @param {string[] | undefined} keys the options that follow the commands
 * @param {Record<string, any>} current the capability's options now
 * @param {Record<string, any>} wanted its options for the device's last commands
 * @returns {boolean}
 */
function commandOptionsChanged(keys, current, wanted) {
  return (keys || []).some((key) => key in wanted && current[key] !== wanted[key]);
}

/**
 * Sets the options of capabilities whose options follow the commands the device can run now
 * again, after a response changed them (only then: setting options is expensive). Never throws:
 * a failure is logged and the poll goes on.
 * @param {any} device the ViessmannDevice
 */
async function followCommandOptions(device) {
  try {
    const context = device.deviceContext();
    for (const capabilityName of device.getCapabilities()) {
      const derived = featureMapper.derivedByName(capabilityName);
      if (!derived?.followsCommands) continue;
      const wanted = featureMapper.optionsFor(capabilityName, derived.sources[0], device._constraints, context);
      if (commandOptionsChanged(derived.followsCommands, capabilityOptionsOf(device, capabilityName) || {}, wanted)) {
        await device.setCapabilityOptions(capabilityName, wanted);
      }
    }
  } catch (error) {
    device.error('Could not update the options that follow the commands:', error);
  }
}

/**
 * Sets the values of the operating mode capability to the device's modes (operatingModeValues),
 * where they differ. Without known device modes the capability keeps what it offers. A failure is
 * not that bad: the capability keeps its values.
 * @param {any} device the ViessmannDevice
 */
async function initializeOperatingModes(device) {
  try {
    if (withModeTitles(device._operatingModes).length === 0) return;

    const { capabilityName } = getCapability(PATHS.HEATING_CIRCUIT_0_MODE);
    if (!device.hasCapability(capabilityName)) return;

    const capabilityOptions = capabilityOptionsOf(device, capabilityName) || {};
    const values = operatingModeValues(capabilityOptions.values, device._operatingModes);

    if (process.env.DEBUG) {
      device.log('[ViessmannDevice::initializeOperatingModes] Operating modes:', values.map((mode) => mode.id));
    }
    if (JSON.stringify(values) === JSON.stringify(capabilityOptions.values)) return;
    await device.setCapabilityOptions(capabilityName, { ...capabilityOptions, values });
  } catch (err) {
    if (process.env.DEBUG) {
      device.log('Error initializing operating modes:', err);
    }
  }
}

/**
 * The capabilities, in their order, and their options that a device paired with this store gets
 * on its first start (initializeCapabilities, updateCapabilityOptions, initializeOperatingModes),
 * for the device list: Homey then creates them with the device in one step, and the start has
 * nothing left to add or set. Optional groups are off, as on a new device. Pure.
 * @param {{ features?: string[], constraints?: Record<string, any>, operatingModes?: any[],
 *   commandMetadata?: Record<string, any>, roles?: unknown }} store what pairing stores
 * @returns {{ capabilities: string[], capabilitiesOptions: Record<string, Record<string, any>> }}
 */
function pairedCapabilities(store) {
  const features = Array.isArray(store.features) ? store.features : [];
  const roles = effectiveRoles(/** @type {any} */ (store.roles), inferRoles(features));
  /** @type {string[]} */
  const capabilities = [];
  for (const { capability } of featureMapper.capabilitiesFor(features, roles, enabledGroups(() => undefined), store.constraints)) {
    if (!capabilities.includes(capability.capabilityName)) capabilities.push(capability.capabilityName);
  }
  const context = {
    features, operatingModes: Array.isArray(store.operatingModes) ? store.operatingModes : [], commandMetadata: store.commandMetadata, capabilities,
  };
  /** @type {Record<string, Record<string, any>>} */
  const capabilitiesOptions = {};
  for (const name of capabilities) {
    const options = deviceOptions(name, { ...store, features }, context);
    if (options) capabilitiesOptions[name] = options;
  }
  return { capabilities, capabilitiesOptions };
}

/**
 * Registers one listener per writable capability the device has (a command or a derived
 * `write`), once. A value that equals the current one, while that one is current (a poll or a
 * write less than a minute ago, echoGuard.js), sends nothing, so a Matter bridge or voice
 * assistant repeating the set point costs no API call. A capability the device does not have yet
 * gets its listener on a later run (e.g. after an extended poll found its feature).
 * @param {any} device the ViessmannDevice
 */
async function registerCapabilityListeners(device) {
  if (!Array.isArray(device._listeners)) device._listeners = [];

  for (const capabilityName of featureMapper.writableCapabilities()) {
    if (device._listeners.includes(capabilityName)) continue;
    try {
      if (!device.hasCapability(capabilityName)) {
        device.log(`Capability ${capabilityName} not found, skipping listener registration`);
        continue;
      }
      // One log line per write (writeLog.js)
      device.registerCapabilityListener(capabilityName, async (/** @type {any} */ value) => {
        if (isEcho(device, capabilityName, value)) {
          logUnchanged(device, capabilityName, value);
          return;
        }
        await loggedWrite(device, capabilityName, value, () => device.writeCapability(capabilityName, value));
      });
      device._listeners.push(capabilityName);
    } catch (err) {
      device.error(`Error setting up listener for ${capabilityName}:`, err);
    }
  }
}

module.exports = {
  pairedCapabilities,
  optionsDiffer,
  initializeCapabilities,
  updateCapabilityOptions,
  followCommandOptions,
  commandOptionsChanged,
  capabilityOptionsOf,
  configuredOptions,
  optionsTook,
  initializeOperatingModes,
  registerCapabilityListeners,
  optionsPath,
  withModeTitles,
};
