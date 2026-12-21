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

// Writing a capability value, from a capability listener or a Flow action. A configured
// capability writes through its command on the feature path the device has (newer devices name
// some programs differently), with device.executeCommand (executeCommand here, which sends it
// with commands.js). A derived capability (config/*.js → DERIVED) plans its own commands, which
// commands.js sends in order, like every other write. A mode the heating circuit does not have
// is refused before anything is sent (checkOperatingMode).
//
// After a write the device shows the new values at once (showWrittenValues): the capabilities
// written, and the derived capabilities computed the way the next poll will compute them, from
// the features the device last heard of with the written values in place: the property values of
// the configured capabilities written, and what the commands of a derived write change in their
// features (a program switched on or off). So the standard thermostat mode follows a new
// operating mode right away, without an API call, and a later write before the next poll derives
// the program from the switch, not from the poll before it. The other Homey devices that show the
// same Viessmann device (they share its poll: the ViCare device and the extra devices) show the
// written values the same way at once (showOnSharingDevices), values and properties of a heating
// circuit only on the devices of that circuit; without this they would show the old value until
// the next poll. Only a successful write is shown, and showing it sends nothing. A write shown is
// noted for the listeners' echo check (echoGuard.js).

const { FEATURES, PATHS } = require('./config');
const { featureMapper } = require('./featureMapper');
const { sendCommands, sendCapabilityValue } = require('./commands');
const { userError, userErrorFrom } = require('./userErrors');
const { knownFeatures, recordWrittenValues } = require('./featureCards');
const { noteWritten, shownIsCurrent } = require('./echoGuard');

/** @typedef {import('./config/types').CapabilityConfig} CapabilityConfig */
/** @typedef {import('./config/types').DerivedCommand} DerivedCommand */
/**
 * A feature property value a successful write gave the device.
 * @typedef {{ path: string, propertyPath: string, value: any }} WrittenProperty
 */

/**
 * The parts of a device a write needs.
 * @typedef {import('./commands').CommandDevice & {
 *   _features?: string[],
 *   _operatingModes?: { id: string }[],
 *   deviceContext: () => import('./config/types').DeviceContext,
 *   executeCommand: (path: string, capability: CapabilityConfig, value: any) => Promise<any>,
 *   checkOperatingMode: (path: string, mode: any) => void,
 *   showWrittenValues: (values: Record<string, any>, properties?: WrittenProperty[]) => Promise<void>,
 *   setCapabilityValueIfPossible: (capabilityName: string, value: any, options?: { trigger?: boolean }) => Promise<void>,
 *   readCapabilityValues: (response: { data: any[] }) => Map<string, { value: any, gone: boolean }>,
 *   afterPartialWrite?: (capabilityName: string, previous: any, wanted: any, error: unknown) => Promise<void>,
 *   _heatingCircuitId?: unknown,
 *   _featureCache?: any,
 *   _writtenAt?: Map<string, number>,
 *   _uninitialized?: boolean,
 *   sharingDevices?: () => WriteDevice[],
 * }} WriteDevice
 */

// Feature paths of the device's own heating circuit (circuit-normalized, heatingCircuit.js)
const CIRCUIT_PREFIX = 'heating.circuits.0.';

/**
 * Whether a configured or derived capability shows a value of the heating circuit: all of its
 * feature paths are on the circuit.
 * @param {string} capabilityName
 * @returns {boolean}
 */
function onHeatingCircuit(capabilityName) {
  const derived = featureMapper.derivedByName(capabilityName);
  const paths = derived ? derived.sources : Object.entries(FEATURES)
    .filter(([, feature]) => feature.capabilities?.some((capability) => capability.capabilityName === capabilityName))
    .map(([path]) => path);
  return paths.length > 0 && paths.every((path) => path.startsWith(CIRCUIT_PREFIX));
}

/**
 * Whether `other` shows the same heating circuit as `device` (the devices sharing a poll can show
 * different circuits of the Viessmann device).
 * @param {WriteDevice} device
 * @param {WriteDevice} other
 * @returns {boolean}
 */
function sameCircuit(device, other) {
  const circuit = device._heatingCircuitId;
  return circuit !== undefined && circuit !== null && String(other._heatingCircuitId) === String(circuit);
}

/**
 * The written properties that `other` shares with the device written through: all of them on its
 * own heating circuit, otherwise those outside the heating circuit.
 * @param {WriteDevice} device
 * @param {WriteDevice} other
 * @param {WrittenProperty[]} properties
 * @returns {WrittenProperty[]}
 */
function sharedProperties(device, other, properties) {
  return other === device || sameCircuit(device, other) ? properties : properties.filter(({ path }) => !path.startsWith(CIRCUIT_PREFIX));
}

/**
 * The feature properties that commands of a derived write changed (DerivedCommand.properties).
 * @param {DerivedCommand[]} commands the commands that succeeded
 * @returns {WrittenProperty[]}
 */
function changedProperties(commands) {
  return commands.flatMap(({ path, properties = {} }) => Object.entries(properties)
    .map(([propertyPath, value]) => ({ path, propertyPath, value })));
}

/**
 * Shows a successful write on the other Homey devices that share the device's poll, as each shows
 * its own writes (showWrittenValues: the values, the properties the write changed, and the
 * derived capabilities that follow from them): the ViCare device and the extra devices of the
 * same Viessmann device. Values and properties of a heating circuit show only on the devices of
 * the same circuit. Nothing is sent, and setting a value from the app calls no capability
 * listener; a device that cannot show them logs it, and the next poll shows them.
 * @param {WriteDevice} device the device written through
 * @param {Record<string, any>} values capability name → value written
 * @param {WrittenProperty[]} [properties] what the commands of a derived write changed
 */
async function showOnSharingDevices(device, values, properties = []) {
  for (const other of device.sharingDevices?.() || []) {
    if (other === device || other._uninitialized) continue;
    const shown = Object.fromEntries(Object.entries(values).filter(([name]) => sameCircuit(device, other) || !onHeatingCircuit(name)));
    const changed = sharedProperties(device, other, properties);
    if (Object.keys(shown).length === 0 && changed.length === 0) continue;
    try {
      await other.showWrittenValues(shown, changed);
    } catch (error) {
      other.error('Could not show a write made through another device:', error);
    }
  }
}

/**
 * The capabilities on `path` that show a value written through `capability`: itself, and the
 * others that show the same property without a value mapping (the heating set point and the
 * standard thermostat's).
 * @param {string} path
 * @param {CapabilityConfig} capability
 * @returns {string[]}
 */
function capabilitiesShowing(path, capability) {
  const others = (FEATURES[path]?.capabilities || [])
    .filter((other) => other.capabilityName !== capability.capabilityName && !capability.valueMapping
      && other.propertyPath === capability.propertyPath && !other.valueMapping)
    .map((other) => other.capabilityName);
  return [capability.capabilityName, ...others];
}

/**
 * The feature property a capability value was written to, on the path the device has; null for
 * a value that is not a property value as it is (a derived capability, a value mapping, a value
 * that is the command itself, a value the device computes).
 * @param {string} capabilityName
 * @param {any} value
 * @param {string[] | undefined} storedFeatures
 * @returns {{ path: string, propertyPath: string, value: any } | null}
 */
function writtenProperty(capabilityName, value, storedFeatures) {
  const target = featureMapper.commandTarget(capabilityName, storedFeatures);
  if (!target) return null;
  const { capability } = target;
  if (capability.valueMapping || capability.computed || capability.command?.useValueAsCommand) return null;
  return { path: target.path, propertyPath: capability.propertyPath, value };
}

/**
 * Shows written values on the device at once: the capabilities written, then every derived
 * capability as the next poll will derive it, from the features the device last heard of with
 * the written values in place (no API call): those of the configured capabilities written, and
 * `properties`, what the commands of a derived write changed (a program switched on or off). They
 * stay in those features (recordWrittenValues), so that a later write of another value derives
 * from them too, until the next poll. Derived capabilities that were written themselves keep their
 * written value. The written values are kept before anything is shown, and each derived value is
 * derived right before it is shown, so that a write that finishes meanwhile (another Flow) is not
 * overwritten with what was derived before it.
 * @param {WriteDevice} device
 * @param {Record<string, any>} values capability name → value written
 * @param {WrittenProperty[]} [properties]
 */
async function showWrittenValues(device, values, properties = []) {
  /** @type {WrittenProperty[]} */
  const writes = [...properties];
  for (const [name, value] of Object.entries(values)) {
    const write = writtenProperty(name, value, device._features);
    if (write) writes.push(write);
  }
  recordWrittenValues(device, writes);
  for (const [name, value] of Object.entries(values)) await device.setCapabilityValueIfPossible(name, value);
  noteWritten(device, Object.keys(values));
  if (writes.length === 0) return;
  for (const { capabilityName } of featureMapper.DERIVED) {
    if (capabilityName in values) continue;
    const value = device.readCapabilityValues({ data: knownFeatures(device) }).get(capabilityName)?.value;
    if (value !== undefined) {
      await device.setCapabilityValueIfPossible(capabilityName, value);
      noteWritten(device, [capabilityName]);
    }
  }
}

/**
 * Refuses an operating mode that the device's heating circuit does not have (set-operating-mode
 * offers every mode the app knows), before anything is sent. Without stored modes every mode
 * passes.
 * @param {WriteDevice} device
 * @param {string} path circuit-normalized feature path
 * @param {any} value
 */
function checkOperatingMode(device, path, value) {
  if (path === PATHS.HEATING_CIRCUIT_0_MODE && device._operatingModes?.length
    && !device._operatingModes.some((mode) => mode.id === value)) {
    throw userError(device, 'mode_not_supported', { mode: value });
  }
}

/**
 * Writes a configured capability through commands.js, then shows the value on it, on the
 * capabilities that show the same property and on the derived capabilities that follow from it.
 * `restoring`: undoing a temporary change (boost.js), which the account's write allowance never
 * refuses.
 * @param {WriteDevice} device
 * @param {string} path circuit-normalized feature path
 * @param {CapabilityConfig} capability
 * @param {any} value
 * @param {{ restoring?: boolean }} [options]
 * @returns {Promise<boolean>}
 */
async function executeCommand(device, path, capability, value, { restoring = false } = {}) {
  await sendCapabilityValue(device, path, capability, value, { check: () => device.checkOperatingMode(path, value), restoring });
  const values = Object.fromEntries(capabilitiesShowing(path, capability).map((name) => [name, value]));
  await device.showWrittenValues(values);
  await showOnSharingDevices(device, values);
  return true;
}

/**
 * After a write of several commands that stopped after its first step (a program switch that
 * ended one program but did not start the other): what the steps that went through changed is
 * kept in the features the device last heard of (`changed`, the program ended), here and on the
 * devices sharing the poll, without deriving from them now; the value shown is no longer the
 * device's, so it shows as unknown until the next poll (a retry then sends only what is missing),
 * and the device finishes or undoes the change once a poll shows where it is (`afterPartialWrite`,
 * boost.js → partlyWritten). Never throws.
 * @param {WriteDevice} device
 * @param {string} capabilityName
 * @param {any} previous the value shown before the write
 * @param {any} wanted
 * @param {unknown} error the partlyDoneError (commands.js)
 * @param {WrittenProperty[]} changed
 */
async function partlyWritten(device, capabilityName, previous, wanted, error, changed) {
  try {
    const others = (device.sharingDevices?.() || []).filter((other) => other !== device && !other._uninitialized);
    for (const other of [device, ...others]) recordWrittenValues(other, sharedProperties(device, other, changed));
    const shownOn = others.filter((other) => !onHeatingCircuit(capabilityName) || sameCircuit(device, other));
    for (const shown of [device, ...shownOn]) await shown.setCapabilityValueIfPossible(capabilityName, null, { trigger: false });
    await device.afterPartialWrite?.(capabilityName, previous, wanted, error);
  } catch (followUpError) {
    device.error('Could not follow up a change that was only partly made:', followUpError);
  }
}

/**
 * Writes `value` to a capability of the device, from a capability listener or a Flow action.
 * Throws for a capability that cannot be changed, and the user's text for a value the device
 * cannot take. `shownMayBeBehind` (by default: no poll or write showed the capability's value
 * in the last minute, echoGuard.js): a derived write that would find the value in effect sends
 * it again. `restoring`: finishing or undoing a change (boost.js), which the account's
 * allowance never refuses.
 * @param {WriteDevice} device
 * @param {string} capabilityName
 * @param {any} value
 * @param {{ shownMayBeBehind?: boolean, restoring?: boolean }} [options]
 * @returns {Promise<boolean>}
 */
async function writeCapability(device, capabilityName, value, { shownMayBeBehind = !shownIsCurrent(device, [capabilityName]), restoring = false } = {}) {
  const derived = featureMapper.derivedByName(capabilityName);
  if (!derived?.write) {
    const target = featureMapper.commandTarget(capabilityName, device._features);
    if (!target?.capability.command) throw new Error(`${capabilityName} cannot be changed`);
    return device.executeCommand(target.path, target.capability, value);
  }
  let plan;
  const context = device.deviceContext();
  try {
    plan = derived.write(value, { ...context, shownMayBeBehind });
  } catch (error) {
    throw userErrorFrom(device, error);
  }
  const previous = context.currentValue?.(capabilityName);
  try {
    await sendCommands(device, plan.commands, {
      check: (command) => device.checkOperatingMode(command.path, command.parameters.mode),
      confirm: plan.values,
      restoring,
    });
  } catch (error) {
    const wanted = plan.values[capabilityName];
    const partlyDone = /** @type {any} */ (error);
    if (partlyDone?.code === 'command_partly_done' && wanted !== undefined) {
      await partlyWritten(device, capabilityName, previous, wanted, error, changedProperties(plan.commands.slice(0, partlyDone.sent)));
    }
    throw error;
  }
  const changed = changedProperties(plan.commands);
  await showWrittenValues(device, plan.values, changed);
  await showOnSharingDevices(device, plan.values, changed);
  return true;
}

module.exports = {
  capabilitiesShowing,
  writtenProperty,
  showWrittenValues,
  showOnSharingDevices,
  onHeatingCircuit,
  writeCapability,
  executeCommand,
  checkOperatingMode,
};
