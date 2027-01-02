// @ts-check

'use strict';

// A poll that takes longer than this counts as failed and the next one is scheduled anyway.
// Every API request times out after 30 seconds; a poll can need three (request, token
// refresh, repeated request) plus processing.
const POLL_TIMEOUT = 100 * 1000;
// stop() waits at most this long for a poll in progress (it never applies its result anyway)
const STOP_TIMEOUT = 5 * 1000;
// The backoff after failed polls doubles up to this long (longer only when the interval is)
const MAX_BACKOFF = 30 * 60 * 1000;

function pollTimeoutError(timeout) {
  const error = new Error(`Poll did not finish within ${Math.round(timeout / 1000)} seconds`);
  error.name = 'PollTimeoutError';
  return error;
}

// Schedule after completion, so slow requests never overlap.
module.exports = class DevicePoller {

  // retryDelay(error): the least time to wait before the next poll after this error
  // (default: the error's Retry-After). The usual backoff applies when it is longer.
  // maxBackoff(error): the longest backoff after this error (MAX_BACKOFF without it, or when it
  // gives nothing). The interval and retryDelay still apply when they are longer.
  // onError(error, consecutiveFailures, { nextPollAt }) is told when the next poll will run.
  // getLogin(): what stands for the login a poll that starts now is made with (see pollWith).
  constructor({
    homey, poll, getInterval, onError, retryDelay = (error) => error?.retryAfterMs || 0, maxBackoff,
    getLogin = () => undefined, timeout = POLL_TIMEOUT, stopTimeout = STOP_TIMEOUT,
  }) {
    this.homey = homey;
    this.poll = poll;
    this.getInterval = getInterval;
    this.onError = onError;
    this.retryDelay = retryDelay;
    this.maxBackoff = maxBackoff;
    this.getLogin = getLogin;
    this.timeout = timeout;
    this.stopTimeout = stopTimeout;
    this.failures = 0;
    // When the last poll failed (epoch ms; 0: never). retryNow forgets the failures, not this
    this.failedAt = 0;
    // The last poll that finished: the login it started with and why it failed (undefined when it
    // worked), and who waits for the next one to finish (pollWith)
    this.lastPoll = undefined;
    this.waiting = [];
    this.stopped = false;
    this.retryAt = 0;
    // The longest backoff after the last failure
    this.backoffLimit = MAX_BACKOFF;
    this.attempt = null;
    this.paused = false;
    // How many times polling was paused: an answer asked for before a pause is not taken after it
    this.pauses = 0;
    // When the scheduled timer runs (epoch ms), and a sooner poll asked for during a running one
    this.dueAt = 0;
    this.soon = undefined;
  }

  // `given`: the answer of this poll when it is already here (take), with the login it was asked with
  async start(given) {
    if (this.stopped || this.paused || this.running) return;
    this.running = this.run(given);
    try {
      await this.running;
    } finally {
      this.running = null;
      if (!this.stopped) this.schedule();
      for (const finished of this.waiting.splice(0)) finished();
    }
  }

  // Whether the poller can take an answer now: not while paused or stopped, or during a poll
  canTake() {
    return !this.stopped && !this.paused && !this.running;
  }

  // A poll whose answer another device's poll has already brought (drivers/vicare/gatewayReader.js):
  // `poll` gets it and makes no request. In everything else it is a poll like any other: the next
  // one comes an interval later, and the failures and waits of earlier ones are over when it works
  async take({ answer, login }) {
    if (!this.canTake()) return;
    if (this.timer) this.homey.clearTimeout(this.timer);
    this.timer = null;
    await this.start({ answer, login });
  }

  async run(given) {
    // A poll that is abandoned (timed out or stopped) must not apply its result later
    const attempt = {};
    this.attempt = attempt;
    const login = given ? given.login : this.getLogin();
    const abandoned = () => this.stopped || this.attempt !== attempt;
    let deadline;
    try {
      await Promise.race([
        this.poll(abandoned, given?.answer),
        new Promise((resolve, reject) => {
          deadline = this.homey.setTimeout(() => reject(pollTimeoutError(this.timeout)), this.timeout);
        }),
      ]);
      if (abandoned()) return;
      this.failures = 0;
      this.lastPoll = { login, error: undefined };
      this.retryAt = 0;
    } catch (error) {
      if (abandoned()) return;
      this.failures++;
      this.failedAt = Date.now();
      this.lastPoll = { login, error };
      this.retryAt = Date.now() + Math.max(0, Number(this.retryDelay(error)) || 0);
      this.backoffLimit = this.maxBackoff?.(error) ?? MAX_BACKOFF;
      await this.onError(error, this.failures, { nextPollAt: Date.now() + this.nextDelay() });
    } finally {
      this.homey.clearTimeout(deadline);
      if (this.attempt === attempt) this.attempt = null;
    }
  }

  schedule() {
    if (this.stopped || this.paused || this.running) return;
    let delay = this.nextDelay();
    // A poll asked for soon (pollSoon) while one was running
    if (this.soon !== undefined && this.failures === 0 && Date.now() >= this.retryAt) delay = Math.min(delay, this.soon);
    this.soon = undefined;
    this.setTimer(delay);
  }

  // The next poll after `delay` (replacing a timer that is set)
  setTimer(delay) {
    if (this.timer) this.homey.clearTimeout(this.timer);
    this.dueAt = Date.now() + delay;
    this.timer = this.homey.setTimeout(() => {
      this.timer = null;
      // A very long Retry-After is checked again instead of overflowing setTimeout.
      if (Date.now() < this.retryAt) this.schedule();
      else this.start().catch((error) => this.homey.error('Polling failed:', error));
    }, Math.min(delay, 2147483647));
  }

  // Brings the next poll forward to `delay` from now (a device joined that has no values yet),
  // so that several devices joining at once share one poll. While a poll runs, the poll after it
  // comes that soon. Unchanged when polling is paused or stopped, or after a failed poll (its
  // backoff and Retry-After stand).
  pollSoon(delay) {
    if (this.stopped || this.paused || this.failures > 0 || Date.now() < this.retryAt) return;
    if (this.running) {
      this.soon = Math.min(this.soon ?? delay, delay);
      return;
    }
    if (this.timer && this.dueAt <= Date.now() + delay) return;
    this.setTimer(delay);
  }

  // Polls now instead of at the next scheduled time (a device joined that has no values yet); while
  // a poll runs, right after it. Unchanged when polling is paused or stopped, or after a failed
  // poll (its backoff and Retry-After stand)
  async pollNow() {
    if (this.stopped || this.paused || this.failures > 0 || Date.now() < this.retryAt) return;
    if (this.running) {
      this.soon = 0;
      return;
    }
    if (this.timer) this.homey.clearTimeout(this.timer);
    this.timer = null;
    await this.start();
  }

  // Forgets the backoff of failed polls and polls now (a new login after Repair: the failures were
  // the old login's); a wait the API asked for (retryDelay, e.g. Retry-After) still stands, and the
  // poll then comes when it ends. While a poll runs, right after it when that one succeeds.
  // Unchanged when polling is paused or stopped
  async retryNow() {
    if (this.stopped || this.paused) return;
    this.failures = 0;
    if (this.running) {
      this.soon = 0;
      return;
    }
    if (Date.now() < this.retryAt) {
      this.setTimer(this.retryAt - Date.now());
      return;
    }
    await this.pollNow();
  }

  // The last poll (lastPoll), once one that started with `login` has finished; undefined as soon as
  // none is running or due within `ms` (paused, stopped, backoff, Retry-After). Only watches: it
  // starts no poll and moves none. A poll that runs can take longer than `ms`
  async pollWith(login, ms) {
    const until = Date.now() + ms;
    while (!(this.lastPoll && this.lastPoll.login === login)) {
      if (!this.running && !(this.timer && this.dueAt <= until)) return undefined;
      await new Promise((resolve) => {
        this.waiting.push(resolve);
      });
    }
    return this.lastPoll;
  }

  // Time until the next poll: the interval, the backoff after failures, or the retry delay. Never
  // less than the interval, so failed polls make no more calls than the plan
  nextDelay() {
    const base = this.getInterval();
    const backoff = this.failures ? Math.max(base, Math.min(base * (2 ** Math.min(this.failures, 10)), this.backoffLimit)) : base;
    return Math.max(backoff, this.retryAt - Date.now());
  }

  async stop() {
    this.stopped = true;
    this.attempt = null;
    if (this.timer) this.homey.clearTimeout(this.timer);
    this.timer = null;
    await this.waitForPoll();
  }

  // Stops polling for a while (e.g. while the device switches heating circuits) but keeps
  // the backoff and Retry-After state. A poll in progress is dropped, as in stop().
  async pause() {
    if (this.stopped) return;
    this.paused = true;
    this.pauses++;
    this.attempt = null;
    if (this.timer) this.homey.clearTimeout(this.timer);
    this.timer = null;
    await this.waitForPoll();
  }

  // Schedules the next poll as if the last one had just finished (backoff and Retry-After included)
  resume() {
    if (this.stopped || !this.paused) return;
    this.paused = false;
    this.schedule();
  }

  // Waits for a poll in progress, but not longer than stopTimeout
  async waitForPoll() {
    if (!this.running) return;
    let timer;
    await Promise.race([
      this.running.catch(() => {}),
      new Promise((resolve) => {
        timer = this.homey.setTimeout(resolve, this.stopTimeout);
      }),
    ]);
    this.homey.clearTimeout(timer);
  }

};

module.exports.POLL_TIMEOUT = POLL_TIMEOUT;
module.exports.STOP_TIMEOUT = STOP_TIMEOUT;
module.exports.MAX_BACKOFF = MAX_BACKOFF;
