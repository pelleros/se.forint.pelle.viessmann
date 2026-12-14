// @ts-check

'use strict';

const RateLimiter = require('./rateLimiter');

// Counts the app's calls to the Viessmann API per Viessmann login (OAuth session) and UTC day.
// Viessmann's free plan allows about 1,450 calls a day per account, shared with every other
// integration that uses the same client, and the count resets at 00:00 UTC. The app has no way
// to read Viessmann's own count, so this is the app's share only. Stored in the app settings
// (`apiCallsToday`): written at most every 10 minutes, at the start of a new day and when the app
// stops (flush), so that the polls do not write the settings on nearly every call. A crash loses
// at most 10 minutes of counts.

const DAILY_LIMIT = 1450;
// Planned updates (polls and event log reads) may use at most this many, so that adding devices,
// the maintenance action and troubleshooting still have calls left
const PLANNED_LIMIT = 1400;
const SETTINGS_KEY = 'apiCallsToday';
const SAVE_INTERVAL = 10 * 60 * 1000;
// Writes (commands) per account in any 10 minutes, well below Viessmann's own limit of 120 calls
// per 10 minutes, so that a burst of writes never makes the updates fail (writeQuota.js)
const WRITE_BURST_LIMIT = 20;
const WRITE_BURST_WINDOW = 10 * 60 * 1000;

/** @type {WeakMap<object, ApiQuota>} */
const instances = new WeakMap();

/**
 * The UTC date (YYYY-MM-DD) of a moment.
 * @param {number} time
 * @returns {string}
 */
const utcDate = (time) => new Date(time).toISOString().slice(0, 10);

/**
 * Calls a day for a poll interval in minutes.
 * @param {number} minutes
 * @returns {number}
 */
const callsPerDay = (minutes) => (minutes > 0 ? Math.ceil((24 * 60) / minutes) : 0);

/**
 * The next 00:00 UTC, when the daily count starts again (epoch milliseconds).
 * @param {number} now
 * @returns {number}
 */
function nextReset(now) {
  const next = new Date(now);
  next.setUTCHours(24, 0, 0, 0);
  return next.getTime();
}

class ApiQuota {

  /**
   * The counter of an app instance (one per Homey).
   * @param {any} homey
   * @returns {ApiQuota}
   */
  static for(homey) {
    // Without a Homey (tests, tools) the count is kept by a throw-away counter
    if (!homey || typeof homey !== 'object') return new ApiQuota(undefined);
    let quota = instances.get(homey);
    if (!quota) {
      quota = new ApiQuota(homey);
      instances.set(homey, quota);
    }
    return quota;
  }

  /**
   * @param {any} homey
   */
  constructor(homey) {
    this.homey = homey;
    /** @type {{ date: string, sessions: Record<string, number> }} */
    this.state = { date: '', sessions: {} };
    this.savedAt = 0;
    // Counted since the last save
    this.unsaved = false;
    /** @type {Map<string, RateLimiter>} the recent writes per session, in memory */
    this.writeWindows = new Map();
    this.load();
  }

  load() {
    try {
      const stored = this.homey?.settings?.get?.(SETTINGS_KEY);
      if (stored && typeof stored.date === 'string' && stored.sessions && typeof stored.sessions === 'object') {
        this.state = { date: stored.date, sessions: { ...stored.sessions } };
      }
    } catch (error) {
      // a fresh count
    }
  }

  save(now) {
    try {
      this.homey?.settings?.set?.(SETTINGS_KEY, this.state);
      this.savedAt = now;
      this.unsaved = false;
    } catch (error) {
      // counted in memory; saved with the next call
    }
  }

  /**
   * Saves what was counted since the last save (the app stops).
   * @param {number} [now]
   */
  flush(now = Date.now()) {
    if (this.unsaved) this.save(now);
  }

  /**
   * Starts a new count at 00:00 UTC.
   * @param {number} now
   */
  rollOver(now) {
    const today = utcDate(now);
    if (this.state.date !== today) {
      this.state = { date: today, sessions: {} };
      return true;
    }
    return false;
  }

  /**
   * Counts one API call of a session.
   * @param {string | undefined} sessionId
   * @param {number} [now]
   */
  count(sessionId, now = Date.now()) {
    const newDay = this.rollOver(now);
    const key = sessionId || 'unknown';
    this.state.sessions[key] = (this.state.sessions[key] || 0) + 1;
    this.unsaved = true;
    if (newDay || now - this.savedAt >= SAVE_INTERVAL) this.save(now);
  }

  /**
   * Calls of a session today (UTC).
   * @param {string | undefined} sessionId
   * @param {number} [now]
   * @returns {number}
   */
  usedToday(sessionId, now = Date.now()) {
    this.rollOver(now);
    return this.state.sessions[sessionId || 'unknown'] || 0;
  }

  /**
   * The recent writes of a session: at most WRITE_BURST_LIMIT in any WRITE_BURST_WINDOW.
   * @param {string | undefined} sessionId
   * @param {() => number} [now] the clock of a new window
   * @returns {RateLimiter}
   */
  writeWindow(sessionId, now = Date.now) {
    const key = sessionId || 'unknown';
    let window = this.writeWindows.get(key);
    if (!window) {
      window = new RateLimiter(WRITE_BURST_LIMIT, WRITE_BURST_WINDOW, now);
      this.writeWindows.set(key, window);
    }
    return window;
  }

}

module.exports = {
  ApiQuota, DAILY_LIMIT, PLANNED_LIMIT, WRITE_BURST_LIMIT, WRITE_BURST_WINDOW, callsPerDay, utcDate, nextReset, SETTINGS_KEY, SAVE_INTERVAL,
};
