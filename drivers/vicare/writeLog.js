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

// One log line per write from Homey: a capability listener (the device view, voice, Google Home,
// the Matter bridge, Homey's API). It says what was asked and the commands sent for it, or why
// none was sent: the value was already shown (unchanged), the heating system already had it, the
// write was refused before sending, or a command failed. The commands of a write are collected
// with AsyncLocalStorage, so writes that run at the same time keep theirs apart. Polls and
// Flow cards log nothing here, and nothing here changes what a write does. The line holds
// capability names, values and Viessmann command names only: no ids, no tokens.

const { AsyncLocalStorage } = require('async_hooks');

/** @typedef {{ text: string, sent: boolean }} LoggedCommand */

/** @type {AsyncLocalStorage<LoggedCommand[]>} the commands of the write running */
const WRITE = new AsyncLocalStorage();

// Long values (a JSON body) are cut, so a line stays one line
const MAX_VALUE_LENGTH = 40;

/**
 * A value as the log shows it.
 * @param {unknown} value
 * @returns {string}
 */
function shown(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (text === undefined) return String(value);
  return text.length > MAX_VALUE_LENGTH ? `${text.slice(0, MAX_VALUE_LENGTH)}…` : text;
}

/**
 * A command as the log shows it: `setMode dhw`, `setCurve slope=1.4 shift=2`, and a command
 * without parameters with its feature's last part, `activate comfortHeating`.
 * @param {string} path
 * @param {string} command
 * @param {Record<string, unknown> | undefined} parameters
 * @returns {string}
 */
function commandText(path, command, parameters) {
  const entries = Object.entries(parameters || {});
  if (entries.length === 0) return `${command} ${path.split('.').pop()}`;
  if (entries.length === 1) return `${command} ${shown(entries[0][1])}`;
  return `${command} ${entries.map(([name, value]) => `${name}=${shown(value)}`).join(' ')}`;
}

/**
 * Notes a command of the write running, right before it goes to Viessmann (commands.js). Returns
 * the function that marks it sent; outside a write from Homey it notes nothing.
 * @param {string} path
 * @param {string} command
 * @param {Record<string, unknown> | undefined} parameters
 * @returns {() => void}
 */
function noteCommand(path, command, parameters) {
  const commands = WRITE.getStore();
  if (!commands) return () => {};
  const entry = { text: commandText(path, command, parameters), sent: false };
  commands.push(entry);
  return () => {
    entry.sent = true;
  };
}

/**
 * Why a write failed, for the log: the key of the user's text, the HTTP status, or "error" (the
 * error itself is logged where it happened).
 * @param {unknown} error
 * @returns {string}
 */
function failure(error) {
  const { code, status } = /** @type {any} */ (error) || {};
  if (typeof code === 'string') return code;
  if (typeof status === 'number') return `HTTP ${status}`;
  return 'error';
}

/**
 * Runs a write from Homey and logs its line. The write's result and error are passed on as they
 * are.
 * @template T
 * @param {{ log: (...args: any[]) => void }} device
 * @param {string} capabilityName
 * @param {unknown} value
 * @param {() => Promise<T>} write
 * @returns {Promise<T>}
 */
async function loggedWrite(device, capabilityName, value, write) {
  /** @type {LoggedCommand[]} */
  const commands = [];
  const asked = `[write] ${capabilityName} ${shown(value)}`;
  try {
    const result = await WRITE.run(commands, write);
    device.log(commands.length > 0
      ? `${asked} → ${commands.map((command) => command.text).join(', ')}`
      : `${asked}: already in effect, nothing sent`);
    return result;
  } catch (error) {
    const tried = commands.length > 0
      ? ` → ${commands.map((command) => (command.sent ? command.text : `${command.text} failed`)).join(', ')}`
      : ': nothing sent';
    device.log(`${asked}${tried} (${failure(error)})`);
    throw error;
  }
}

/**
 * Logs a write from Homey of the value the capability already shows: nothing is sent.
 * @param {{ log: (...args: any[]) => void }} device
 * @param {string} capabilityName
 * @param {unknown} value
 */
function logUnchanged(device, capabilityName, value) {
  device.log(`[write] ${capabilityName} ${shown(value)}: unchanged, nothing sent`);
}

module.exports = {
  loggedWrite, logUnchanged, noteCommand, commandText,
};
