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

// Sending a command to the device: every write goes through sendFeatureCommand, whether it is a
// capability write (device.executeCommand, with capabilityCommand), the commands a derived
// capability plans (sendCommands, from capabilityWrites.js), the heating curve (both of its
// values at once) or the generic command card. A command is checked against the device's
// command metadata before it is sent, goes to the device's heating circuit, and a response with
// `success: false` is an error. Errors keep the API's reason, status and Retry-After; a failure
// on Viessmann's side (5xx) shows the user a text to try again later, and an expired login the
// Repair message in their language; the details stay in the log, and the write is not sent again
// by itself. Anything
// that must happen around every write belongs in sendFeatureCommand, so that capability
// listeners and Flow cards get it alike: the account's allowance (writeQuota.js) and confirming
// the written values on a later poll (deviceMonitor.js). A command the metadata says cannot run
// now is refused with the user's text, unless the metadata may be older than a write to the
// device: then it is sent, and Viessmann's refusal gets the same text. A write of several
// commands checks the allowance for all of them before the first, and when a later one fails
// after an earlier one went through, the user's text says that the change was only partly made.

const validateCommand = require('../../lib/commandValidation');
const { resolveCircuitPath } = require('./heatingCircuit');
const { translate, repairError } = require('../../lib/errorMessages');
const { checkAccountWrites, takeAccountWrite } = require('./writeQuota');
const { claimLimitedWrite } = require('./writeLimits');
const { userError, userErrorFrom, isUserError } = require('./userErrors');
const { noteCommand } = require('./writeLog');

const MINUTE = 60 * 1000;
// Viessmann's data can lag behind a write: command metadata read less than this long after a
// write to the same Viessmann device may not show what the write changed (a new operating mode)
const COMMANDS_SETTLE = MINUTE;
// Statuses with which Viessmann refuses a command it does not run now
const REFUSAL_STATUSES = [400, 404, 409, 422];

// When each Viessmann device last took a write, per Homey: the ViCare device and the extra devices
// that show the same Viessmann device share it
/** @type {WeakMap<object, Map<string, number>>} */
const LAST_WRITES = new WeakMap();

/**
 * The parts of a device a command needs.
 * @typedef {object} CommandDevice
 * @property {Record<string, any> | undefined} _commands the command metadata per feature
 * @property {number} [_commandsReadAt] when `_commands` was last read from a response
 * @property {string} _installationId
 * @property {string} _gatewaySerial
 * @property {string} _deviceId
 * @property {string | undefined} _heatingCircuitId
 * @property {{ executeCommand: (request: Record<string, any>) => Promise<any> }} oAuth2Client
 * @property {(...args: any[]) => void} error
 * @property {any} [homey] for the translated texts
 * @property {(key: string) => any} [getStoreValue] the account (OAuth2SessionId) for writeQuota.js
 * @property {{ plannedCallsPerDay?: (sessionId: string | undefined) => number }} [driver]
 * @property {() => { rememberWrite: (capabilityName: string, value: any) => void }} [getMonitor]
 */

/**
 * The command and parameters that write `value` to a configured capability: a named command
 * whose parameters all get the value, or the (mapped) value itself as the command name.
 * @param {import('./config/types').CapabilityConfig} capability
 * @param {any} value
 * @returns {{ command: string, parameters: Record<string, any> }}
 */
function capabilityCommand(capability, value) {
  const config = capability.command;
  if (!config) throw new Error(`${capability.capabilityName} cannot be written`);
  if (config.useValueAsCommand) return { command: capability.valueMapping?.[value] || value, parameters: {} };
  /** @type {Record<string, any>} */
  const parameters = {};
  for (const parameter of Object.values(config.parameterMapping || {})) parameters[parameter] = value;
  return { command: /** @type {string} */ (config.name), parameters };
}

/**
 * The last writes of the device's Homey (or of the device itself when it has none).
 * @param {CommandDevice} device
 * @returns {Map<string, number>}
 */
function writesOf(device) {
  const scope = device.homey && typeof device.homey === 'object' ? device.homey : device;
  let writes = LAST_WRITES.get(scope);
  if (!writes) {
    writes = new Map();
    LAST_WRITES.set(scope, writes);
  }
  return writes;
}

/** @param {CommandDevice} device the Viessmann device it shows */
const writeKey = (device) => `${device._installationId}-${device._gatewaySerial}-${device._deviceId}`;

/**
 * Whether the device's command metadata may be older than the device's state: its Viessmann
 * device took a write (through any Homey device that shows it) and no response has been read
 * at least COMMANDS_SETTLE after it.
 * @param {CommandDevice} device
 * @returns {boolean}
 */
function metadataMayBeStale(device) {
  const wroteAt = writesOf(device).get(writeKey(device));
  return wroteAt !== undefined && (device._commandsReadAt ?? 0) < wroteAt + COMMANDS_SETTLE;
}

/**
 * Checks a command against the device's command metadata (throws when it is not allowed): a
 * command the device does not have, or says it cannot run now, gets the user's text. Whether it
 * can run now is left to Viessmann while the metadata may be out of date (metadataMayBeStale).
 * @param {CommandDevice} device
 * @param {string} path circuit-normalized feature path
 * @param {string} command
 * @param {Record<string, any>} parameters
 */
function checkFeatureCommand(device, path, command, parameters) {
  try {
    validateCommand(device._commands, path, command, parameters, { checkExecutable: !metadataMayBeStale(device) });
  } catch (error) {
    const translated = userErrorFrom(device, error);
    if (translated !== error) /** @type {any} */ (translated).cause = error;
    throw translated;
  }
}

/**
 * Whether Viessmann failed on its side (HTTP 5xx), as it can for a while after a power cut.
 * @param {unknown} status
 * @returns {boolean}
 */
const isServerError = (status) => typeof status === 'number' && status >= 500 && status <= 599;

/**
 * The error the user sees for a command that failed, keeping the API's reason (status,
 * Viessmann error type/message), status and Retry-After. A refused write (403) can be a temporary
 * fault at Viessmann: nothing is removed for it. A failure on Viessmann's side (5xx) gets the
 * user's text that asks to try again later, and is not sent again by itself (a change that took
 * effect later would surprise); the log keeps the status and Viessmann's error. When only a new
 * login helps, the user reads the Repair message in their language.
 * @param {CommandDevice} device
 * @param {unknown} error
 * @returns {Error & { status?: number, retryAfterMs?: number }}
 */
function commandError(device, error) {
  device.error('Error executing command:', /** @type {any} */ (error)?.cause instanceof Error ? /** @type {any} */ (error).cause : error);
  if (isUserError(error)) return /** @type {Error} */ (error);
  const repair = repairError(device.homey, error);
  if (repair !== error) return Object.assign(repair, { retryAfterMs: /** @type {any} */ (error)?.retryAfterMs });
  const reason = error instanceof Error ? error.message : String(error);
  const status = /** @type {any} */ (error)?.status;
  if (isServerError(status)) {
    return Object.assign(userError(device, 'command_failed_temporarily'), {
      cause: error, status, retryAfterMs: /** @type {any} */ (error)?.retryAfterMs,
    });
  }
  /** @type {Error & { status?: number, retryAfterMs?: number }} */
  const wrapped = new Error(status === 403
    ? translate(device.homey, 'errors.command_refused', { detail: reason })
    : `Error executing command: ${reason}`, { cause: error });
  wrapped.status = status;
  wrapped.retryAfterMs = /** @type {any} */ (error)?.retryAfterMs;
  return wrapped;
}

/**
 * Checks and sends a command. `check` can refuse it first (e.g. an operating mode the circuit
 * does not have); its error is reported like any other. Then the account must be able to spare
 * the call (writeQuota.js, whose text the user sees as it is); `restoring` (undoing a temporary
 * change) is never refused. After a successful write, a later poll checks that the device shows
 * the values in `confirm` (capability name → value written; deviceMonitor.js).
 * @param {CommandDevice} device
 * @param {string} path circuit-normalized feature path
 * @param {string} command
 * @param {Record<string, any>} parameters
 * @param {{ check?: () => void, restoring?: boolean, confirm?: Record<string, any> }} [options]
 * @returns {Promise<void>}
 */
async function sendFeatureCommand(device, path, command, parameters, { check, restoring = false, confirm = {} } = {}) {
  try {
    check?.();
    checkFeatureCommand(device, path, command, parameters);
  } catch (error) {
    throw commandError(device, error);
  }
  // After the checks, so that a refused value takes nothing from the account or the Flow card's
  // hourly limit (writeLimits.js); both count the write only when it is sent
  let countLimitedWrite;
  try {
    countLimitedWrite = restoring ? undefined : claimLimitedWrite();
    takeAccountWrite(device, { restoring });
  } catch (error) {
    device.error('Write refused:', error instanceof Error ? error.message : error);
    throw error;
  }
  countLimitedWrite?.();
  // Sent although the metadata says it cannot run now, because the metadata may be out of date
  const doubted = device._commands?.[path]?.[command]?.isExecutable === false;
  // For the log line of a write from Homey (writeLog.js)
  const markSent = noteCommand(path, command, parameters);
  try {
    const result = await device.oAuth2Client.executeCommand({
      installationId: device._installationId,
      gatewaySerial: device._gatewaySerial,
      deviceId: device._deviceId,
      feature: resolveCircuitPath(path, device._heatingCircuitId),
      command,
      body: parameters,
    });
    if (result?.data?.success === false) {
      throw Object.assign(new Error(`Viessmann rejected command: ${result.data.reason || result.data.message || 'Unknown reason'}`), { refused: true });
    }
  } catch (error) {
    const refused = /** @type {any} */ (error)?.refused === true || REFUSAL_STATUSES.includes(/** @type {any} */ (error)?.status);
    if (doubted && refused) {
      device.error('Command refused:', error);
      throw Object.assign(userError(device, 'command_not_executable'), { cause: error, status: /** @type {any} */ (error)?.status });
    }
    throw commandError(device, error);
  }
  markSent();
  writesOf(device).set(writeKey(device), Date.now());
  const monitor = device.getMonitor?.();
  for (const [capabilityName, value] of Object.entries(confirm)) monitor?.rememberWrite(capabilityName, value);
}

/**
 * Writes `value` to a configured capability (see capabilityCommand), to be confirmed on a later
 * poll; except a command that is the value itself (such as starting a one-time charge, which
 * ends by itself), which the device does not keep showing.
 * @param {CommandDevice} device
 * @param {string} path circuit-normalized feature path
 * @param {import('./config/types').CapabilityConfig} capability
 * @param {any} value
 * @param {{ check?: () => void, restoring?: boolean }} [options]
 * @returns {Promise<void>}
 */
async function sendCapabilityValue(device, path, capability, value, { check, restoring } = {}) {
  const { command, parameters } = capabilityCommand(capability, value);
  const confirm = capability.command?.useValueAsCommand ? {} : { [capability.capabilityName]: value };
  await sendFeatureCommand(device, path, command, parameters, { check, restoring, confirm });
}

/**
 * The error of a write of several commands that stopped after an earlier command went through:
 * the user's text says the change was only partly made, followed by the failed command's text;
 * its status and Retry-After are kept, and `sent` is how many commands went through.
 * @param {CommandDevice} device
 * @param {unknown} error the failed command's error (from sendFeatureCommand)
 * @param {number} sent
 * @returns {Error & { code: string, sent: number, status?: number, retryAfterMs?: number }}
 */
function partlyDoneError(device, error, sent) {
  const reason = error instanceof Error ? error.message : String(error);
  return Object.assign(userError(device, 'command_partly_done', { reason }), {
    cause: error, sent, status: /** @type {any} */ (error)?.status, retryAfterMs: /** @type {any} */ (error)?.retryAfterMs,
  });
}

/**
 * Sends commands in order, each with sendFeatureCommand, and stops at the first that fails (a
 * write of a derived capability, such as a program switch that ends one program before it
 * starts another). The account's allowance is checked for all of them before the first is sent,
 * so that it does not stop the write halfway (writeQuota.js); each still takes its own when it is
 * sent. `check` can refuse each command before it is sent. A command that fails after an earlier
 * one went through gets partlyDoneError, which says how many went through. Once the last one
 * succeeded, a later poll checks the values in `confirm` (capability name → value). `restoring`:
 * finishing or undoing a change (boost.js), which the account's allowance never refuses.
 * @param {CommandDevice} device
 * @param {{ path: string, command: string, parameters: Record<string, any> }[]} commands
 * @param {{ check?: (command: { path: string, command: string, parameters: Record<string, any> }) => void,
 *   confirm?: Record<string, any>, restoring?: boolean }} [options]
 * @returns {Promise<void>}
 */
async function sendCommands(device, commands, { check, confirm = {}, restoring = false } = {}) {
  if (commands.length > 1 && !restoring) {
    try {
      checkAccountWrites(device, commands.length);
    } catch (error) {
      device.error('Write refused:', error instanceof Error ? error.message : error);
      throw error;
    }
  }
  for (const [index, entry] of commands.entries()) {
    try {
      await sendFeatureCommand(device, entry.path, entry.command, entry.parameters, {
        check: check && (() => check(entry)),
        confirm: index === commands.length - 1 ? confirm : {},
        restoring,
      });
    } catch (error) {
      if (index === 0) throw error;
      device.error(`Write stopped after ${index} of ${commands.length} commands`);
      throw partlyDoneError(device, error, index);
    }
  }
}

module.exports = {
  capabilityCommand, checkFeatureCommand, sendFeatureCommand, sendCapabilityValue, sendCommands, metadataMayBeStale, COMMANDS_SETTLE,
};
