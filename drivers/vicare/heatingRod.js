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

// Whether the electric heating rod runs, on a device that reports how long it has run
// (config/state.js uses it where the device does not report the rod's status). The runtime per stage
// is a counter in seconds. Several polls in a row can show the same number while the rod runs, so a
// report with a longer runtime counts as running until the next one is overdue (HOLD). The times
// are the feature's own (when the number was reported), not the polls'.
//
// A longer runtime says that the rod ran, not that it still does. It counts only when it was
// reported while the device was followed, so the first response after a start, a gap (a failed
// poll, an outage) and a counter that went down are only where the next comparison starts. Two
// signs say that a running rod has stopped: a report that adds less than the time since the one
// before it, and the end of hot water charging, after which only a runtime measured since then
// counts.
//
// Pure; kept in memory only, so that nothing from before a restart counts.

const { PATHS } = require('./config');
const { isConnected } = require('./featureMapper');
const { newestTimestamp } = require('./frozenValues');

/** @typedef {import('./featureMapper').FeaturesResponse} FeaturesResponse */
/** @typedef {import('./featureMapper').Feature} Feature */

const MINUTE = 60 * 1000;
// How long a report with a longer runtime counts as running: a little over five minutes between two
// reports, and room for a late one. A rod that stops right after a report shows as running for at
// most this long
const HOLD = 7 * MINUTE;
// A report that adds this much less than the time since the one before it: the rod ran only part of
// that time, so it has started or stopped
const STOPPED = 90 * 1000;

/**
 * The runtime per stage at one report.
 * @typedef {object} RuntimeReport
 * @property {Record<string, number>} levels seconds per stage
 * @property {number} at when the runtime was reported
 * @property {number} heardAt the newest report of any feature in the same response
 */

/**
 * When a feature was reported, at most `now` (clocks can differ); `now` without a timestamp.
 * @param {any} feature
 * @param {number} now
 * @returns {number}
 */
function reportedAt(feature, now) {
  const time = Date.parse(feature?.timestamp);
  return Number.isFinite(time) ? Math.min(time, now) : now;
}

/**
 * The seconds per stage, or null when the feature has none in seconds.
 * @param {Feature} feature
 * @returns {Record<string, number> | null}
 */
function stageSeconds(feature) {
  const stages = Object.entries(feature.properties || {}).filter(([name]) => name.startsWith('level'));
  if (stages.length === 0 || !stages.every(([, stage]) => stage?.unit === 'seconds' && Number.isFinite(stage.value))) return null;
  return Object.fromEntries(stages.map(([name, stage]) => [name, stage.value]));
}

/**
 * The milliseconds the stages ran between two reports; null when they cannot be compared (a stage
 * went down, or is not in both).
 * @param {Record<string, number>} before
 * @param {Record<string, number>} after
 * @returns {number | null}
 */
function ranBetween(before, after) {
  const names = Object.keys(after);
  if (names.length !== Object.keys(before).length || !names.every((name) => after[name] >= before[name])) return null;
  return names.reduce((sum, name) => sum + (after[name] - before[name]), 0) * 1000;
}

class HeatingRodRuntime {

  constructor() {
    /** @type {RuntimeReport | null} */
    this.last = null;
    // Whether the last response reported the runtime at all
    this.reported = false;
    // When the runtime last changed, and what that said: true runs, false stopped, null unknown
    this.changedAt = 0;
    /** @type {boolean | null} */
    this.state = null;
  }

  /**
   * Takes a (circuit-normalized) features response.
   * @param {FeaturesResponse} response
   * @param {{ now: number, pollInterval?: number }} context the device's poll interval in milliseconds
   */
  update(response, { now, pollInterval = 0 }) {
    const feature = (/** @type {string} */ path) => response.data.find((entry) => entry?.feature === path);
    const runtime = feature(PATHS.HEATING_ROD_RUNTIME);
    this.reported = isConnected(runtime);
    if (!runtime || !this.reported) return;
    const levels = stageSeconds(runtime);
    const before = this.last;
    this.last = levels && { levels, at: reportedAt(runtime, now), heardAt: Math.min(newestTimestamp(response) ?? now, now) };
    if (!this.last) {
      this.state = null;
      this.changedAt = now;
      return;
    }

    const charging = feature(PATHS.HOT_WATER_CHARGING);
    const chargeEndedAt = isConnected(charging) && charging?.properties?.active?.value === false ? reportedAt(charging, now) : 0;
    const ran = before && ranBetween(before.levels, this.last.levels);
    if (ran === 0) {
      if (this.state && chargeEndedAt > this.changedAt) this.state = false;
      return;
    }
    this.state = before && ran ? this.stillRuns(before, this.last, ran, chargeEndedAt, pollInterval) : null;
    this.changedAt = this.last.at;
  }

  /**
   * What a report with a longer runtime says about the rod now.
   * @param {RuntimeReport} before
   * @param {RuntimeReport} report
   * @param {number} ran milliseconds
   * @param {number} chargeEndedAt when hot water charging ended (0: it is on, or not reported)
   * @param {number} pollInterval
   * @returns {boolean | null}
   */
  stillRuns(before, report, ran, chargeEndedAt, pollInterval) {
    // Not followed meanwhile (failed polls, or a heating system that sent nothing): it ran at some time
    if (report.at - before.heardAt > pollInterval + HOLD) return null;
    // The runtime can be from before the end of charging: from the report before on, but no longer
    // before the last response than a report takes
    if (chargeEndedAt > Math.max(before.at, before.heardAt - HOLD)) return false;
    if (ran >= report.at - before.at - STOPPED) return true;
    // It ran only part of the time: a rod that ran before has stopped, one that was off has
    // started, and after an unknown state it can be either
    const ranBefore = this.running(before.heardAt);
    return ranBefore === null ? null : !ranBefore;
  }

  /**
   * Whether the rod runs: true while it is known to, false when it stopped or its runtime has not
   * changed for HOLD, null when that cannot be told yet, undefined on a device whose last response
   * did not report the runtime.
   * @param {number} now
   * @returns {boolean | null | undefined}
   */
  running(now) {
    if (!this.reported) return undefined;
    return this.last && now - this.changedAt > HOLD ? false : this.state;
  }

}

module.exports = { HeatingRodRuntime, HOLD, STOPPED };
