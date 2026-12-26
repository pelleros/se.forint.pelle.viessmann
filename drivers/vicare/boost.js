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

// Temporary changes from Flow cards ("boosts") that are undone after a number of minutes:
//
//   hotWater        the hot water target, restored to the previous target
//   curveShift      the heating curve shift, restored to the previous shift
//   hotWaterCharge  a one-time hot water charge, stopped if the charge this boost started still
//                   runs
//   operatingMode   the heating circuit's operating mode, restored to the previous mode (on the
//                   ViCare device and on a heating circuit device, each for its own circuit)
//   hotWaterOnce    a one-time charge to a raised set point (hot water temperature 2 where the
//                   device has it, else the hot water target): the set point is restored once the
//                   charge is seen ended, or after HEAT_ONCE_MAX_MINUTES
//   programSwitch   not a Flow card's boost: a program switch (comfort ↔ eco) that ended one program
//                   but did not start the other (capabilityWrites.js → partlyWritten). Once a poll
//                   shows the device between programs, the switch is finished when the step that
//                   failed is worth trying again (worthRetrying), else the previous program comes
//                   back; comfort or eco shown by then is left as it is. While another program
//                   runs (holiday, standby, ...), it is given up when the device cannot switch
//                   the program on
//
// What has to be restored is kept in the store (key `boostRestores`) before the change is
// sent, so a restart of Homey or the app does not lose it: on start, every pending restore is
// scheduled again (one that is due runs shortly after the first poll). A restore only undoes
// the boost's own change: when the value was changed in the meantime (by the user, a Flow or
// the controller), it is left as it is. A new boost of the same kind while one is in effect keeps
// the original previous value and extends the end time; once the value was changed in the
// meantime, a new boost starts from the value as it is. A boost whose write may have taken effect
// (Viessmann failed on its side, or no answer) keeps its restore, which at its time waits for a
// poll that shows whether it did (waitsForPoll). A curve shift and an operating mode are restored
// on the heating circuit they were made on: a circuit change restores them first. A restore that
// fails is retried with a growing delay (and after a Retry-After) while Viessmann may still take
// it, for a day from the first failure; one it refuses, or one that fails for a day, is given up
// with a notification and the device's warning.
//
// A charge ends by itself, and another one can start later (by the controller, the user or a
// Flow), so the charge boost stops only the charge it started itself and has seen running ever
// since: the device reports every change of the charge (valueChanged), and once it is seen
// ended, the restore is done and a later charge is never touched. After a restart that cannot be
// told any more, so a stored charge restore then lets the charge end by itself. A charge that
// already runs when the card runs is not this boost's either. A start that may have taken effect
// without an answer counts as this boost's charge; only one Viessmann refused does not.
//
// Heating hot water once never stops a charge: it raises the set point the charge heats to and
// starts a charge (or lets one that already runs heat to it), and restores the set point when a
// charge is seen ended (valueChanged; also the first time after a restart) or after
// HEAT_ONCE_MAX_MINUTES. When the set point was raised but the charge was refused, the set point
// is restored right away.
//
// On a device without temperature 2, heating hot water once and the hot water boost change the
// same set point. The one that starts while the other's restore is in effect (the set point shows
// that restore's boosted value) takes the other's previous value and drops the other's restore,
// so that one restore owns the set point and puts back the value from before either started
// (handOver). When the new change is not made, the other's restore is put back as it was; when
// it is not known whether it was made, both stay, and the one whose value shows restores it.

const { featureMapper } = require('./featureMapper');
const { capabilityCommand, checkFeatureCommand } = require('./commands');
const { userError, isUserError } = require('./userErrors');
const { checkWrite, limitedWrite } = require('./writeLimits');
const { WRITE_CHECK_AFTER } = require('./writeChecks');
const { shownIsCurrent } = require('./echoGuard');
const { runningOnly, choosablePrograms } = require('./config/program');
const heatingCurve = require('./heatingCurve');

const STORE_KEY = 'boostRestores';
const MINUTE = 60 * 1000;
// A failed restore is tried again after RETRY_MS, doubling up to MAX_RETRY_MS, for GIVE_UP_MS
const RETRY_MS = 5 * MINUTE;
const MAX_RETRY_MS = 60 * MINUTE;
const GIVE_UP_MS = 24 * 60 * MINUTE;
// After a start, wait for the first poll before restoring, so the comparison uses current values
const STARTUP_DELAY_MS = 2 * MINUTE;
// How often the restore of a change that may have taken effect looks again for a poll that
// shows whether it did (waitsForPoll)
const POLL_WAIT_MS = MINUTE;
// A restore that a poll calls for runs once the poll has shown all of its values
const AFTER_POLL_MS = 10 * 1000;

const HOT_WATER_TARGET = 'target_temperature.hotWater';
const HOT_WATER_CHARGE = 'thermostat_mode.hotWaterOneTimeCharge';
const OPERATING_MODE = 'thermostat_mode.heating';
const HOT_WATER_TARGET_2 = 'target_temperature.hotWater2';
const PROGRAM = 'thermostat_mode.heatingProgram';
// The longest a raised set point of heating hot water once stays, when no charge is seen ending
const HEAT_ONCE_MAX_MINUTES = 4 * 60;
// The boosts that belong to the heating circuit they were made on
const CIRCUIT_KINDS = ['curveShift', 'operatingMode', 'programSwitch'];

/**
 * A pending restore: the value before the boost and the boosted value (a number, or an operating
 * mode), when the boost ends, the heating circuit of a curve shift or an operating mode, the set
 * point of heating hot water once, and since when (and how often) restoring has failed. `finish`:
 * a program switch that stopped halfway is finished (else undone).
 * @typedef {{ previous?: number | string, boosted?: number | string, until: number, circuit?: string,
 *   capability?: string, failedSince?: number, attempts?: number, uncertainAt?: number, finish?: boolean }} Restore
 * @typedef {Record<string, Restore>} Restores
 */

// Errors of a command that Viessmann will not take later either: not a valid command for the
// device (lib/commandValidation.js), or an operating mode its heating circuit does not have
const INVALID_COMMAND = new Set([
  'command_not_supported', 'parameter_missing', 'parameter_wrong_type', 'parameter_value_not_supported',
  'parameter_out_of_range', 'parameter_step', 'parameter_length', 'mode_not_supported',
]);

/**
 * Whether a failed write may still have been carried out: Viessmann failed on its side (HTTP
 * 5xx) or did not answer. Not when it was refused, or refused before it was sent. Pure.
 * @param {any} error
 * @returns {boolean}
 */
function mayHaveTakenEffect(error) {
  const status = error?.status;
  if (typeof status === 'number') return status >= 500;
  return !isUserError(error);
}

/**
 * Whether a restore that failed with this error is worth trying again: not when Viessmann
 * refused it (HTTP 4xx, except a login that needs Repair, a timeout and too many requests), it
 * is no valid command for the device, or the restore itself says so (`final`). Pure.
 * @param {any} error
 * @returns {boolean}
 */
function worthRetrying(error) {
  if (error?.final === true || INVALID_COMMAND.has(error?.code)) return false;
  if (error?.authenticationFailed || error?.cause?.authenticationFailed) return true;
  const status = error?.status;
  return !(typeof status === 'number' && status >= 400 && status < 500 && ![401, 408, 429].includes(status));
}

/**
 * The wait before the next try of a failed restore: doubling from RETRY_MS up to MAX_RETRY_MS,
 * and at least the Retry-After of the error. Pure.
 * @param {number} attempts failed tries so far
 * @param {any} error
 * @returns {number}
 */
function retryDelay(attempts, error) {
  const backoff = Math.min(MAX_RETRY_MS, RETRY_MS * (2 ** Math.max(0, attempts - 1)));
  return Math.max(backoff, Number(error?.retryAfterMs) || 0);
}

/**
 * @typedef {import('./heatingCurve').CurveDevice & {
 *   getStoreValue: (key: string) => any,
 *   setStoreValue: (key: string, value: any) => Promise<any>,
 *   executeCommand: (path: string, capability: any, value: any, options?: { restoring?: boolean }) => Promise<any>,
 *   writeCapability?: (capabilityName: string, value: any, options?: { restoring?: boolean, shownMayBeBehind?: boolean }) => Promise<any>,
 *   checkOperatingMode?: (path: string, mode: any) => void,
 *   deviceContext?: () => import('./config/types').DeviceContext,
 *   hasCapability?: (capabilityName: string) => boolean,
 *   log: (...args: any[]) => void,
 *   homey: { setTimeout: (fn: () => void, ms: number) => any, clearTimeout: (timer: any) => void,
 *     __?: (key: string, tags?: Record<string, any>) => any },
 *   _heatingCircuitId?: unknown,
 * }} BoostDevice
 */

/**
 * The feature path, capability, command and parameters of writing `value` to a capability.
 * @param {string} capabilityName
 * @param {any} value
 */
function capabilityWrite(capabilityName, value) {
  const target = featureMapper.commandTarget(capabilityName);
  if (!target) throw new Error(`${capabilityName} cannot be written`);
  return { path: target.path, capability: target.capability, ...capabilityCommand(target.capability, value) };
}

/**
 * The set point a one-time charge heats to: hot water temperature 2 where the device has it,
 * else the hot water target.
 * @param {BoostDevice} device
 * @returns {string}
 */
const chargeSetPoint = (device) => (device.hasCapability?.(HOT_WATER_TARGET_2) ? HOT_WATER_TARGET_2 : HOT_WATER_TARGET);

/**
 * The heating circuit a boost of the device is made on (the API's index, as a string).
 * @param {BoostDevice} device
 * @returns {string}
 */
const circuitOf = (device) => String(device._heatingCircuitId ?? '0');

/**
 * When the device last applied a poll (its monitor's health, as echoGuard.js reads it).
 * @param {BoostDevice} device
 * @returns {number | undefined}
 */
const lastPollAt = (device) => {
  const at = /** @type {any} */ (device).getMonitor?.()?.health?.lastUpdateAt;
  return typeof at === 'number' ? at : undefined;
};

/**
 * Writes a capability through the device (which checks, sends and then shows the value).
 * `restoring`: undoing a boost, which the account's write allowance never refuses.
 * @param {BoostDevice} device
 * @param {string} capabilityName
 * @param {any} value
 * @param {{ restoring?: boolean }} [options]
 */
async function writeCapability(device, capabilityName, value, options = {}) {
  const write = capabilityWrite(capabilityName, value);
  await device.executeCommand(write.path, write.capability, value, options);
}

/**
 * Puts a set point back to the value before the boost, unless it was changed in the meantime.
 * @param {BoostDevice} device
 * @param {string} capabilityName
 * @param {Restore} restore
 * @param {string} changedText what the log says when it was changed in the meantime
 */
async function undoSetPoint(device, capabilityName, restore, changedText) {
  const current = device.getCapabilityValue(capabilityName);
  if (current == null) throw userError(device, 'value_unknown');
  if (current !== restore.boosted) {
    device.log(changedText);
  } else if (restore.previous !== restore.boosted) {
    await writeCapability(device, capabilityName, restore.previous, { restoring: true });
  }
}

// How each kind of boost is undone, if it is still in effect
/** @type {Record<string, (device: BoostDevice, restore: Restore, owns: boolean) => Promise<void>>} */
const UNDO = {
  async hotWater(device, restore) {
    await undoSetPoint(device, HOT_WATER_TARGET, restore, 'Hot water target was changed in the meantime, leaving it as it is');
  },
  async curveShift(device, restore) {
    if (restore.circuit !== undefined && String(restore.circuit) !== circuitOf(device)) {
      device.log('The heating curve shift was changed on another heating circuit, leaving it as it is');
      return;
    }
    const { shift } = heatingCurve.currentCurve(device);
    if (shift !== restore.boosted || typeof restore.previous !== 'number') {
      device.log('Heating curve shift was changed in the meantime, leaving it as it is');
    } else {
      await heatingCurve.writeCurve(device, { shift: restore.previous }, { limited: false });
    }
  },
  // `owns`: the charge running now is the one this boost started (see valueChanged)
  async hotWaterCharge(device, restore, owns) {
    if (!owns) {
      device.log('Leaving the one-time charge to end by itself: it cannot be told apart from a later one');
    } else if (device.getCapabilityValue(HOT_WATER_CHARGE) === 'activate') {
      await writeCapability(device, HOT_WATER_CHARGE, 'deactivate', { restoring: true });
    }
  },
  async operatingMode(device, restore) {
    if (restore.circuit !== undefined && String(restore.circuit) !== circuitOf(device)) {
      device.log('The operating mode was changed on another heating circuit, leaving it as it is');
      return;
    }
    const current = device.getCapabilityValue(OPERATING_MODE);
    if (current == null) throw userError(device, 'value_unknown');
    if (current !== restore.boosted) {
      device.log('Operating mode was changed in the meantime, leaving it as it is');
    } else if (restore.previous !== restore.boosted) {
      await writeCapability(device, OPERATING_MODE, restore.previous, { restoring: true });
    }
  },
  async hotWaterOnce(device, restore) {
    const capabilityName = restore.capability || HOT_WATER_TARGET;
    await undoSetPoint(device, capabilityName, restore, `${capabilityName} was changed in the meantime, leaving it as it is`);
  },
  // Only one command is ever sent here: the device shows no comfort or eco program
  async programSwitch(device, restore) {
    if (restore.circuit !== undefined && String(restore.circuit) !== circuitOf(device)) {
      device.log('The program switch was made on another heating circuit, leaving it as it is');
      return;
    }
    const current = device.getCapabilityValue(PROGRAM);
    if (current == null) throw userError(device, 'value_unknown');
    if (current === 'comfort' || current === 'eco') {
      device.log(current === restore.boosted ? 'The program switch took effect after all'
        : 'The program was changed in the meantime, leaving it as it is');
      return;
    }
    const target = /** @type {string} */ (restore.finish ? restore.boosted : restore.previous);
    // Another program runs, for days perhaps: no use asking again and again for one the device
    // says it cannot switch on meanwhile
    if (runningOnly(current) && !choosablePrograms(device.deviceContext?.() ?? {}).includes(target)) {
      device.log(`The program ${current} runs and ${target} cannot be switched on now`);
      throw Object.assign(userError(device, 'command_not_executable'), { final: true });
    }
    device.log(restore.finish ? `Finishing the program switch to ${target}` : `Switching back to the program ${target}`);
    await device.writeCapability?.(PROGRAM, target, { restoring: true, shownMayBeBehind: false });
  },
};

// The capability, the value a restore wanted and the value it has, for the user's message when
// a restore is given up
/** @type {Record<string, (device: BoostDevice, restore: Restore) => { capabilityName: string, wanted: any, restore?: boolean }>} */
const RESTORED = {
  hotWater: (device, restore) => ({ capabilityName: HOT_WATER_TARGET, wanted: restore.previous }),
  curveShift: (device, restore) => ({ capabilityName: heatingCurve.SHIFT, wanted: restore.previous }),
  hotWaterCharge: () => ({ capabilityName: HOT_WATER_CHARGE, wanted: 'deactivate' }),
  operatingMode: (device, restore) => ({ capabilityName: OPERATING_MODE, wanted: restore.previous }),
  hotWaterOnce: (device, restore) => ({ capabilityName: restore.capability || HOT_WATER_TARGET, wanted: restore.previous }),
  // Told as a change the heating system did not take
  programSwitch: (device, restore) => ({ capabilityName: PROGRAM, wanted: restore.finish ? restore.boosted : restore.previous, restore: false }),
};

class BoostController {

  /**
   * @param {BoostDevice} device
   * @param {{ now?: () => number }} [options]
   */
  constructor(device, { now = Date.now } = {}) {
    this.device = device;
    this.now = now;
    /** @type {Record<string, any>} */
    this.timers = {};
    /** @type {Promise<any>} */
    this.queue = Promise.resolve();
    this.stopped = false;
    // The kinds whose change this boost has seen in effect without a break since it made it.
    // In memory only: after a restart nothing is owned (see the charge above)
    /** @type {Set<string>} */
    this.owned = new Set();
    // When this boost started a charge: a poll right after it may not show it yet
    this.chargeStartedAt = -Infinity;
    // The kinds whose restore waits for a poll (waitsForPoll), so that it is logged once
    /** @type {Set<string>} */
    this.waiting = new Set();
    // The same for the charge of heating hot water once
    this.onceChargeStartedAt = -Infinity;
  }

  /** @returns {Restores} */
  restores() {
    const stored = this.device.getStoreValue(STORE_KEY);
    return stored && typeof stored === 'object' ? { ...stored } : {};
  }

  /** @param {Restores} restores */
  async save(restores) {
    await this.device.setStoreValue(STORE_KEY, restores);
  }

  /**
   * Runs `task` after the boost changes that are already running, one at a time.
   * @template T
   * @param {() => Promise<T>} task
   * @returns {Promise<T>}
   */
  exclusive(task) {
    const run = this.queue.then(task);
    this.queue = run.catch(() => {});
    return run;
  }

  /**
   * The restore of another kind that changed the same set point, while it is in effect: the set
   * point shows the value that kind set (see handOver at the top).
   * @param {string} kind
   * @param {string} capabilityName
   * @param {any} current the set point's value now
   * @returns {Restore | undefined}
   */
  setPointInEffect(kind, capabilityName, current) {
    const restore = this.restores()[kind];
    return restore && (restore.capability || HOT_WATER_TARGET) === capabilityName && current === restore.boosted
      ? restore : undefined;
  }

  /**
   * Sets the hot water target to `temperature` for `minutes`, then restores the previous one.
   * @param {number} temperature
   * @param {number} minutes
   */
  async boostHotWater(temperature, minutes) {
    return this.exclusive(async () => {
      const current = this.device.getCapabilityValue(HOT_WATER_TARGET);
      // A boost still in effect is extended; after a change in the meantime this one starts anew
      const stored = this.restores().hotWater;
      const running = stored && current === stored.boosted ? stored : undefined;
      // Heating hot water once that raised the same target: this boost takes over its restore
      const handOver = this.setPointInEffect('hotWaterOnce', HOT_WATER_TARGET, current);
      const { previous } = running ?? handOver ?? { previous: current };
      if (typeof previous !== 'number' || typeof current !== 'number') throw userError(this.device, 'value_unknown');
      const write = capabilityWrite(HOT_WATER_TARGET, temperature);
      // The target shown may be behind the heating system: then it is sent (and restores nothing)
      const changes = current !== temperature || !shownIsCurrent(this.device, [HOT_WATER_TARGET]);
      if (changes) {
        checkFeatureCommand(this.device, write.path, write.command, write.parameters);
        checkWrite(this.device, 'hotWaterBoost', this.now);
      }
      await this.start('hotWater', { previous, boosted: temperature, until: this.endTime(running, minutes) }, async () => {
        if (changes) await limitedWrite(this.device, 'hotWaterBoost', () => writeCapability(this.device, HOT_WATER_TARGET, temperature), this.now);
      }, { replaces: handOver && 'hotWaterOnce' });
    });
  }

  /**
   * Changes the heating curve shift by `change` for `minutes`, then restores the previous one.
   * @param {number} change
   * @param {number} minutes
   */
  async boostCurveShift(change, minutes) {
    return this.exclusive(async () => {
      const { shift: current } = heatingCurve.currentCurve(this.device);
      const circuit = circuitOf(this.device);
      // A boost still in effect (on this circuit) is extended; otherwise this one starts anew
      const stored = this.restores().curveShift;
      const running = stored && current === stored.boosted && (stored.circuit === undefined || stored.circuit === circuit)
        && typeof stored.previous === 'number' ? stored : undefined;
      const previous = typeof running?.previous === 'number' ? running.previous : current;
      const boosted = heatingCurve.roundToStep(previous + change, this.device._commands?.[heatingCurve.CURVE_PATH]
        ?.setCurve?.params?.shift?.constraints);
      await this.start('curveShift', {
        previous, boosted, until: this.endTime(running, minutes), circuit,
      }, async () => {
        await heatingCurve.writeCurve(this.device, { shift: boosted });
      });
    });
  }

  /**
   * Starts a one-time hot water charge and stops it after `minutes` if it still runs.
   * @param {number} minutes
   */
  async boostHotWaterCharge(minutes) {
    return this.exclusive(async () => {
      const running = this.restores().hotWaterCharge;
      const active = this.device.getCapabilityValue(HOT_WATER_CHARGE) === 'activate';
      if (active && !this.owned.has('hotWaterCharge')) {
        // Someone else's charge: it ends by itself, and this boost will not stop it. Also when the
        // value shown is not current: starting one over a charge that may still run would make
        // this boost stop a charge it did not start
        this.device.log('A one-time charge is already running; leaving it as it is');
        return;
      }
      const write = capabilityWrite(HOT_WATER_CHARGE, 'activate');
      if (!active) {
        checkFeatureCommand(this.device, write.path, write.command, write.parameters);
        checkWrite(this.device, 'hotWaterCharge', this.now);
      }
      await this.start('hotWaterCharge', { until: this.endTime(running, minutes) }, async () => {
        if (active) return; // This boost's own charge (see above): only the end time moves
        // The charge is this boost's from before the write: one that may have taken effect
        // without an answer keeps the restore (start), and the charge it may have started must
        // then be stopped too. Only a write that certainly did not go through gives it back
        const ownedBefore = this.owned.has('hotWaterCharge');
        const startedBefore = this.chargeStartedAt;
        this.owned.add('hotWaterCharge');
        this.chargeStartedAt = this.now();
        try {
          await limitedWrite(this.device, 'hotWaterCharge', () => writeCapability(this.device, HOT_WATER_CHARGE, 'activate'), this.now);
        } catch (error) {
          if (!mayHaveTakenEffect(error)) {
            if (!ownedBefore) this.owned.delete('hotWaterCharge');
            this.chargeStartedAt = startedBefore;
          }
          throw error;
        }
        this.chargeStartedAt = this.now();
      });
    });
  }

  /**
   * Changes the heating circuit's operating mode to `mode` for `minutes`, then restores the
   * previous mode. The mode must be one the circuit has.
   * @param {string} mode
   * @param {number} minutes
   */
  async boostOperatingMode(mode, minutes) {
    return this.exclusive(async () => {
      const current = this.device.getCapabilityValue(OPERATING_MODE);
      const circuit = circuitOf(this.device);
      // A boost still in effect (on this circuit) is extended; after a change in the meantime this
      // one starts anew
      const stored = this.restores().operatingMode;
      const running = stored && current === stored.boosted && (stored.circuit === undefined || stored.circuit === circuit)
        ? stored : undefined;
      const previous = running ? running.previous : current;
      if (typeof previous !== 'string' || typeof current !== 'string') throw userError(this.device, 'value_unknown');
      const write = capabilityWrite(OPERATING_MODE, mode);
      // The mode shown may be behind the heating system: then it is sent (and restores nothing)
      const changes = current !== mode || !shownIsCurrent(this.device, [OPERATING_MODE]);
      if (changes) {
        this.device.checkOperatingMode?.(write.path, mode);
        checkFeatureCommand(this.device, write.path, write.command, write.parameters);
        checkWrite(this.device, 'operatingModeBoost', this.now);
      }
      await this.start('operatingMode', {
        previous, boosted: mode, until: this.endTime(running, minutes), circuit,
      }, async () => {
        if (changes) await limitedWrite(this.device, 'operatingModeBoost', () => writeCapability(this.device, OPERATING_MODE, mode), this.now);
      });
    });
  }

  /**
   * Heats hot water once to `temperature`: raises the set point the one-time charge heats to
   * (chargeSetPoint) and starts a charge, or lets one that already runs heat to it. The set
   * point is restored once a charge is seen ended (valueChanged), or after HEAT_ONCE_MAX_MINUTES.
   * @param {number} temperature
   */
  async heatHotWaterOnce(temperature) {
    return this.exclusive(async () => {
      const capabilityName = chargeSetPoint(this.device);
      const current = this.device.getCapabilityValue(capabilityName);
      // One still in effect keeps the set point from before it; after a change in the meantime
      // this one starts anew
      const stored = this.restores().hotWaterOnce;
      const running = stored && stored.capability === capabilityName && current === stored.boosted ? stored : undefined;
      // A hot water boost that raised the same target (no temperature 2): this takes over its restore
      const handOver = this.setPointInEffect('hotWater', capabilityName, current);
      const { previous } = running ?? handOver ?? { previous: current };
      if (typeof previous !== 'number' || typeof current !== 'number') throw userError(this.device, 'value_unknown');
      const write = capabilityWrite(capabilityName, temperature);
      const charge = capabilityWrite(HOT_WATER_CHARGE, 'activate');
      // The set point shown may be behind the heating system: then it is sent (and restores nothing)
      const raises = current !== temperature || !shownIsCurrent(this.device, [capabilityName]);
      const charging = this.device.getCapabilityValue(HOT_WATER_CHARGE) === 'activate';
      if (raises) checkFeatureCommand(this.device, write.path, write.command, write.parameters);
      if (!charging) checkFeatureCommand(this.device, charge.path, charge.command, charge.parameters);
      if (raises || !charging) checkWrite(this.device, 'hotWaterOnce', this.now);
      await this.start('hotWaterOnce', {
        previous, boosted: temperature, until: this.endTime(running, HEAT_ONCE_MAX_MINUTES), capability: capabilityName,
      }, async (partlyMade) => {
        // One write of the card, of one or two commands
        const heatOnce = async () => {
          if (raises) {
            await writeCapability(this.device, capabilityName, temperature);
            partlyMade();
          }
          if (charging) {
            this.device.log('A one-time charge already runs; it heats to the raised set point');
            return;
          }
          const startedBefore = this.onceChargeStartedAt;
          this.onceChargeStartedAt = this.now();
          try {
            await writeCapability(this.device, HOT_WATER_CHARGE, 'activate');
          } catch (error) {
            if (!mayHaveTakenEffect(error)) this.onceChargeStartedAt = startedBefore;
            throw error;
          }
          this.onceChargeStartedAt = this.now();
        };
        await (raises || !charging ? limitedWrite(this.device, 'hotWaterOnce', heatOnce, this.now) : heatOnce());
      }, { replaces: handOver && 'hotWater' });
    });
  }

  /**
   * Called by the device for every change of a capability value. A charge seen ended after
   * this boost started it ends the charge boost: there is nothing left to stop. It also restores
   * the set point of heating hot water once. A poll within WRITE_CHECK_AFTER of starting the
   * charge may not show it yet, and counts for nothing. Only 'deactivate' is a charge seen
   * ended: a charge a poll did not report (null) may still run.
   * @param {string} capabilityName
   * @param {any} value as the capability shows it
   */
  async valueChanged(capabilityName, value) {
    if (capabilityName !== HOT_WATER_CHARGE || value !== 'deactivate') return;
    if (this.restores().hotWaterOnce && this.now() - this.onceChargeStartedAt >= WRITE_CHECK_AFTER) {
      this.schedule('hotWaterOnce', this.now() + AFTER_POLL_MS);
    }
    if (!this.restores().hotWaterCharge) return;
    if (this.now() - this.chargeStartedAt < WRITE_CHECK_AFTER) return;
    this.owned.delete('hotWaterCharge');
    try {
      await this.drop('hotWaterCharge');
    } catch (error) {
      this.device.error('Could not forget the ended one-time charge:', error);
    }
  }

  /**
   * Restores everything right away. Throws the first error after trying every restore; the
   * failed ones stay scheduled for a retry.
   */
  async endAll() {
    return this.exclusive(async () => {
      const errors = [];
      for (const kind of Object.keys(this.restores())) {
        try {
          await this.runRestore(kind);
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length > 0) throw errors[0];
    });
  }

  /**
   * Restores the boosts of the heating circuit (the curve shift and the operating mode) right
   * away, before the device changes its heating circuit. A restore that fails is logged and stays
   * for its circuit.
   */
  async endCircuitBoosts() {
    return this.exclusive(async () => {
      for (const kind of CIRCUIT_KINDS.filter((name) => this.restores()[name])) {
        try {
          await this.runRestore(kind);
        } catch (error) {
          // Logged by runRestore; the restore is never written to another circuit
        }
      }
    });
  }

  /**
   * A program switch that stopped after its first step (capabilityWrites.js): kept in the store
   * like a restore, which waits for a poll that shows where the device is and then finishes the
   * switch or brings the previous program back (UNDO.programSwitch). Not for any other write.
   * @param {string} capabilityName
   * @param {unknown} previous the program shown before the switch
   * @param {unknown} wanted
   * @param {any} error the partlyDoneError, with the failed step's error as its cause
   */
  async partlyWritten(capabilityName, previous, wanted, error) {
    if (capabilityName !== PROGRAM || typeof previous !== 'string' || typeof wanted !== 'string') return;
    await this.exclusive(async () => {
      const now = this.now();
      const finish = worthRetrying(error?.cause ?? error);
      this.waiting.delete('programSwitch');
      await this.save({
        ...this.restores(),
        programSwitch: {
          previous, boosted: wanted, until: now, uncertainAt: now, circuit: circuitOf(this.device), finish,
        },
      });
      this.device.log(`The program switch to ${wanted} stopped halfway; it is ${finish ? 'finished' : 'undone'} once a poll shows the program`);
      this.schedule('programSwitch', now);
    });
  }

  /** Schedules the restores kept in the store (on start). */
  resume() {
    this.stopped = false;
    const earliest = this.now() + STARTUP_DELAY_MS;
    for (const [kind, restore] of Object.entries(this.restores())) {
      this.schedule(kind, Math.max(Number(restore?.until) || 0, earliest));
    }
  }

  /** Stops the timers (the device is unloaded or deleted); the store keeps what is pending. */
  stop() {
    this.stopped = true;
    for (const kind of Object.keys(this.timers)) this.clearTimer(kind);
  }

  /**
   * The end time of a boost: `minutes` from now, or later when a running boost ends later.
   * @param {Restore | undefined} running
   * @param {number} minutes
   * @returns {number}
   */
  endTime(running, minutes) {
    return Math.max(this.now() + minutes * MINUTE, running?.until || 0);
  }

  /**
   * Stores the restore, applies the change and schedules the restore. When the change fails,
   * the store goes back to what it was; except when the change may still have taken effect
   * (mayHaveTakenEffect): then the restore stays scheduled (it writes nothing when the boost
   * never took effect). A change of several writes calls `partlyMade` once a write went through:
   * when a later one fails, the restore runs right away. `replaces`: the kind whose restore this
   * one takes over (handOver at the top), dropped with this one stored; when the change is not
   * made, or only partly, it is put back, and a partly made change is restored to its value.
   * When it is not known whether the change took effect, it is put back as well, next to this
   * one: each restore writes only while the set point shows its own boosted value, so the one
   * whose change took effect restores it.
   * @param {string} kind
   * @param {Restore} restore
   * @param {(partlyMade: () => void) => Promise<void>} apply
   * @param {{ replaces?: string | false }} [options]
   */
  async start(kind, restore, apply, { replaces } = {}) {
    this.waiting.delete(kind);
    const before = this.restores()[kind];
    const replaced = replaces ? this.restores()[replaces] : undefined;
    const stored = { ...this.restores(), [kind]: restore };
    if (replaces && replaced) {
      this.device.log(`The temporary change (${kind}) takes over the restore of ${replaces}`);
      this.clearTimer(replaces);
      delete stored[replaces];
    }
    await this.save(stored);
    let partly = false;
    try {
      await apply(() => {
        partly = true;
      });
    } catch (error) {
      if (mayHaveTakenEffect(error)) {
        this.device.log(`The temporary change (${kind}) may have taken effect; its restore stays scheduled`);
        // Until a poll shows whether it did, the device shows the value from before (waitsForPoll)
        const uncertainAt = this.now();
        const restores = { ...this.restores(), [kind]: { ...restore, uncertainAt } };
        // The set point may still show the replaced change's value (a partly made change has
        // already changed it, and keeps the take-over)
        const putBack = Boolean(replaces && replaced && !partly);
        if (replaces && replaced && putBack) {
          this.device.log(`The restore of ${replaces} stays scheduled too`);
          restores[replaces] = { ...replaced, uncertainAt };
        }
        await this.save(restores);
        if (replaces && replaced && putBack) this.schedule(replaces, replaced.until);
        this.schedule(kind, restore.until);
        throw error;
      }
      const restores = this.restores();
      if (replaces && replaced) restores[replaces] = replaced;
      if (partly) {
        this.device.log(`The temporary change (${kind}) was only partly made; restoring it`);
        // Back to the value the replaced change set, which then restores at its own time
        if (replaces && replaced) restores[kind] = { ...restore, previous: replaced.boosted };
      } else if (before) {
        restores[kind] = before;
      } else {
        delete restores[kind];
      }
      await this.save(restores);
      if (replaces && replaced) this.schedule(replaces, replaced.until);
      if (partly) this.schedule(kind, this.now());
      throw error;
    }
    this.schedule(kind, restore.until);
  }

  /**
   * @param {string} kind
   * @param {number} at
   */
  schedule(kind, at) {
    this.clearTimer(kind);
    if (this.stopped) return;
    this.timers[kind] = this.device.homey.setTimeout(() => {
      delete this.timers[kind];
      this.exclusive(() => this.runRestore(kind)).catch(() => {});
    }, Math.max(0, at - this.now()));
  }

  /** @param {string} kind */
  clearTimer(kind) {
    if (this.timers[kind] === undefined) return;
    this.device.homey.clearTimeout(this.timers[kind]);
    delete this.timers[kind];
  }

  /**
   * Restores one kind; on failure, schedules a retry (retryDelay) and throws. A restore that
   * Viessmann refused, or that failed for GIVE_UP_MS from its first failure, is given up.
   * @param {string} kind
   */
  async runRestore(kind) {
    this.clearTimer(kind);
    try {
      await this.restore(kind);
    } catch (error) {
      this.device.error(`Could not restore after the temporary change (${kind}):`, error);
      const restore = this.restores()[kind];
      if (!restore) throw error;
      const now = this.now();
      const failedSince = restore.failedSince ?? now;
      const attempts = (restore.attempts || 0) + 1;
      if (!worthRetrying(error) || now - failedSince >= GIVE_UP_MS) {
        await this.giveUp(kind, restore);
      } else {
        await this.save({ ...this.restores(), [kind]: { ...restore, failedSince, attempts } });
        this.schedule(kind, now + retryDelay(attempts, error));
      }
      throw error;
    }
  }

  /**
   * Forgets a restore that will not be done, and tells the user: a notification, and the
   * device's warning (deviceMonitor.js).
   * @param {string} kind
   * @param {Restore} restore
   */
  async giveUp(kind, restore) {
    this.device.error(`Giving up restoring ${kind}`);
    await this.drop(kind);
    const shown = RESTORED[kind]?.(this.device, restore);
    if (!shown) return;
    try {
      const actual = this.device.getCapabilityValue(shown.capabilityName);
      // The ViCare device's monitor (deviceMonitor.js)
      const monitor = /** @type {any} */ (this.device).getMonitor?.();
      await monitor?.restoreFailed?.(shown.capabilityName, shown.wanted, actual, shown.restore !== false);
    } catch (error) {
      this.device.error('Could not tell about the restore given up:', error);
    }
  }

  /**
   * Undoes one boost, if it is still in effect, and forgets it.
   * @param {string} kind
   */
  async restore(kind) {
    const restore = this.restores()[kind];
    if (!restore) return;
    if (this.waitsForPoll(kind, restore)) return;
    await UNDO[kind]?.(this.device, restore, this.owned.has(kind));
    await this.drop(kind);
  }

  /**
   * Whether the restore of a change that may have taken effect (`uncertainAt`: sending it got
   * no clear answer) waits for a poll that shows whether it did. Until then the device shows the
   * value from before the change, and the restore would take it for a change in the meantime and
   * leave the boosted value in place. A poll counts from WRITE_CHECK_AFTER after the change
   * (Viessmann needs a moment to show a write). The restore looks again every POLL_WAIT_MS, for
   * at most GIVE_UP_MS after the change; then it goes by the value shown.
   * @param {string} kind
   * @param {Restore} restore
   * @returns {boolean}
   */
  waitsForPoll(kind, restore) {
    if (typeof restore.uncertainAt !== 'number') return false;
    const polledAt = lastPollAt(this.device);
    if (polledAt !== undefined && polledAt - restore.uncertainAt >= WRITE_CHECK_AFTER) return false;
    const now = this.now();
    if (now - restore.uncertainAt >= GIVE_UP_MS) {
      this.device.log(`No poll has shown whether the temporary change (${kind}) took effect; restoring by the value shown`);
      return false;
    }
    if (!this.waiting.has(kind)) {
      this.device.log(`Waiting for a poll to show whether the temporary change (${kind}) took effect before restoring it`);
      this.waiting.add(kind);
    }
    this.schedule(kind, now + POLL_WAIT_MS);
    return true;
  }

  /** @param {string} kind */
  async drop(kind) {
    this.clearTimer(kind);
    this.owned.delete(kind);
    this.waiting.delete(kind);
    const restores = this.restores();
    if (!(kind in restores)) return;
    delete restores[kind];
    await this.save(restores);
  }

}

/**
 * The device's boost controller (created on first use).
 * @param {BoostDevice & { _boosts?: BoostController }} device
 * @returns {BoostController}
 */
function boostsOf(device) {
  if (!device._boosts) device._boosts = new BoostController(device);
  return device._boosts;
}

module.exports = {
  BoostController,
  boostsOf,
  mayHaveTakenEffect,
  worthRetrying,
  retryDelay,
  STORE_KEY,
  RETRY_MS,
  MAX_RETRY_MS,
  GIVE_UP_MS,
  STARTUP_DELAY_MS,
  POLL_WAIT_MS,
  AFTER_POLL_MS,
  HEAT_ONCE_MAX_MINUTES,
};
