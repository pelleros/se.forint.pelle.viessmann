/* eslint-env jest */

'use strict';

const DevicePoller = require('../DevicePoller');

const { POLL_TIMEOUT, STOP_TIMEOUT, MAX_BACKOFF } = DevicePoller;

// Starts polling without waiting for the first poll
function startInBackground(poller) {
  poller.start().catch(() => {});
}

// Stops a poller whose poll never settles, without waiting for it
function stopAndForget(poller) {
  poller.stop().catch(() => {});
  jest.clearAllTimers();
}

beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
});

function makePoller(poll, options = {}) {
  return new DevicePoller({
    homey: { setTimeout, clearTimeout }, poll, getInterval: () => 120000, onError: jest.fn(), ...options,
  });
}

test('backs off on failures, honors Retry-After and returns to normal after success', async () => {
  const poll = jest.fn().mockRejectedValueOnce(Object.assign(new Error('rate limited'), { retryAfterMs: 600000 }))
    .mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);
  const poller = makePoller(poll);
  await poller.start();
  await jest.advanceTimersByTimeAsync(599999);
  expect(poll).toHaveBeenCalledTimes(1);
  await jest.advanceTimersByTimeAsync(1);
  expect(poll).toHaveBeenCalledTimes(2);
  await jest.advanceTimersByTimeAsync(480000);
  expect(poll).toHaveBeenCalledTimes(3);
  await jest.advanceTimersByTimeAsync(120000);
  expect(poll).toHaveBeenCalledTimes(4);
  await poller.stop();
  expect(jest.getTimerCount()).toBe(0);
});

describe('maxBackoff', () => {
  const MINUTE = 60 * 1000;
  const network = () => Object.assign(new Error('no connection'), { limit: 5 * MINUTE });
  const other = () => new Error('server error');

  // The waits in minutes after failed polls with these errors in a row
  async function waitsAfter(errors, options = {}) {
    const poll = jest.fn();
    for (const error of errors) poll.mockRejectedValueOnce(error);
    poll.mockResolvedValue(undefined);
    const poller = makePoller(poll, { maxBackoff: (error) => error.limit, ...options });
    const waits = [];
    await poller.start();
    while (waits.length < errors.length) {
      waits.push(poller.nextDelay() / MINUTE);
      await jest.advanceTimersByTimeAsync(poller.nextDelay());
    }
    // The poll after the errors worked: the interval again
    expect(poll).toHaveBeenCalledTimes(errors.length + 1);
    expect(poller.nextDelay()).toBe(poller.getInterval());
    await poller.stop();
    return waits;
  }

  test('limits the backoff after the errors it knows', async () => {
    await expect(waitsAfter([network(), network(), network(), network(), network(), network()])).resolves.toEqual([4, 5, 5, 5, 5, 5]);
  });

  test('leaves the backoff of other errors, which goes up to MAX_BACKOFF', async () => {
    expect(MAX_BACKOFF).toBe(30 * MINUTE);
    const errors = [other(), other(), other(), other(), other()];
    await expect(waitsAfter(errors)).resolves.toEqual([4, 8, 16, 30, 30]);
    await expect(waitsAfter(errors, { maxBackoff: undefined })).resolves.toEqual([4, 8, 16, 30, 30]);
  });

  test('applies to the last error only: the failures in a row count on', async () => {
    await expect(waitsAfter([network(), other(), network(), other(), network()])).resolves.toEqual([4, 8, 5, 30, 5]);
  });

  test('never polls sooner than the interval', async () => {
    await expect(waitsAfter([network(), network(), network()], { getInterval: () => 10 * MINUTE })).resolves.toEqual([10, 10, 10]);
    await expect(waitsAfter([network(), network()], { getInterval: () => 60 * MINUTE })).resolves.toEqual([60, 60]);
  });

  test('a longer wait the API asked for still stands', async () => {
    const asked = Object.assign(network(), { retryAfterMs: 20 * MINUTE });
    await expect(waitsAfter([network(), network(), asked, network()])).resolves.toEqual([4, 5, 20, 5]);
  });

  test('onError is told the limited wait, and it holds after a pause', async () => {
    const poller = makePoller(jest.fn().mockRejectedValue(network()), { maxBackoff: (error) => error.limit });
    await poller.start();
    await jest.advanceTimersByTimeAsync(4 * MINUTE);
    await jest.advanceTimersByTimeAsync(5 * MINUTE);
    expect(poller.onError).toHaveBeenLastCalledWith(expect.any(Error), 3, { nextPollAt: Date.now() + 5 * MINUTE });

    await poller.pause();
    poller.resume();
    expect(poller.dueAt).toBe(Date.now() + 5 * MINUTE);
    await poller.stop();
  });
});

test('slow requests within the deadline do not overlap and stopping drains an in-flight request', async () => {
  let resolve;
  const poll = jest.fn().mockImplementation(() => new Promise((done) => {
    resolve = done;
  }));
  const poller = makePoller(poll);
  const started = poller.start();
  await poller.start();
  poller.schedule();
  await jest.advanceTimersByTimeAsync(POLL_TIMEOUT - 1);
  expect(poll).toHaveBeenCalledTimes(1);
  const stopped = poller.stop();
  resolve();
  await Promise.all([started, stopped]);
  expect(jest.getTimerCount()).toBe(0);
});

describe('a poll that never settles (e.g. a request on a half-open connection)', () => {
  const never = () => new Promise(() => {});

  test('fails after the deadline and the next poll is still scheduled', async () => {
    const poll = jest.fn(never);
    const poller = makePoller(poll);
    startInBackground(poller);

    await jest.advanceTimersByTimeAsync(POLL_TIMEOUT);
    expect(poller.onError).toHaveBeenCalledWith(expect.objectContaining({ name: 'PollTimeoutError' }), 1, expect.any(Object));
    expect(poller.running).toBeNull();

    // Backoff after one failure: twice the interval
    await jest.advanceTimersByTimeAsync(2 * 120000);
    expect(poll).toHaveBeenCalledTimes(2);
    stopAndForget(poller);
  });

  test('keeps polling day after day while every request hangs', async () => {
    const poll = jest.fn(never);
    const poller = makePoller(poll);
    startInBackground(poller);

    await jest.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    // Backoff caps at 30 minutes between polls (plus the deadline)
    expect(poll.mock.calls.length).toBeGreaterThan(40);
    stopAndForget(poller);
  });

  test('a result that arrives after the deadline is not applied', async () => {
    let finish;
    const applied = jest.fn();
    const poll = jest.fn(async (isStopped) => {
      await new Promise((done) => {
        finish = done;
      });
      if (!isStopped()) applied();
    });
    const poller = makePoller(poll);
    startInBackground(poller);
    await jest.advanceTimersByTimeAsync(POLL_TIMEOUT);

    finish();
    await jest.advanceTimersByTimeAsync(0);
    expect(applied).not.toHaveBeenCalled();
    expect(poller.failures).toBe(1);
    await poller.stop();
  });

  test('stop() returns after a short wait instead of waiting for it', async () => {
    const poll = jest.fn(never);
    const poller = makePoller(poll);
    startInBackground(poller);
    await jest.advanceTimersByTimeAsync(1000);

    let stopped = false;
    poller.stop().then(() => {
      stopped = true;
    }, () => {});
    await jest.advanceTimersByTimeAsync(STOP_TIMEOUT);
    expect(stopped).toBe(true);

    // The abandoned poll ends at its deadline without reporting an error or polling again
    await jest.advanceTimersByTimeAsync(POLL_TIMEOUT);
    expect(poller.onError).not.toHaveBeenCalled();
    expect(poll).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('pause() and resume()', () => {
  test('keep the backoff and Retry-After and add no poll', async () => {
    const poll = jest.fn().mockRejectedValue(Object.assign(new Error('rate limited'), { retryAfterMs: 3600000 }));
    const poller = makePoller(poll);
    await poller.start();
    const { retryAt } = poller;

    await jest.advanceTimersByTimeAsync(600000);
    await poller.pause();
    await jest.advanceTimersByTimeAsync(3600000);
    expect(poll).toHaveBeenCalledTimes(1);

    poller.resume();
    expect(poller.failures).toBe(1);
    expect(poller.retryAt).toBe(retryAt);
    // Retry-After has passed meanwhile: the backoff (twice the interval) applies from now
    await jest.advanceTimersByTimeAsync(2 * 120000 - 1);
    expect(poll).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(poll).toHaveBeenCalledTimes(2);
    await poller.stop();
  });

  test('drop a poll in progress without counting it', async () => {
    let finish;
    const applied = jest.fn();
    const poll = jest.fn(async (isStopped) => {
      await new Promise((done) => {
        finish = done;
      });
      if (!isStopped()) applied();
    });
    const poller = makePoller(poll);
    startInBackground(poller);

    const paused = poller.pause();
    finish();
    await paused;
    poller.resume();

    expect(applied).not.toHaveBeenCalled();
    expect(poller.failures).toBe(0);
    expect(jest.getTimerCount()).toBe(1);
    await poller.stop();
  });
});

test('pollNow polls at once and keeps the interval after it; not while backing off', async () => {
  const poll = jest.fn().mockResolvedValue(undefined);
  const poller = makePoller(poll);
  await poller.start();
  await jest.advanceTimersByTimeAsync(30000);
  await poller.pollNow();
  expect(poll).toHaveBeenCalledTimes(2);
  // The next poll is an interval after this one, not after the first
  await jest.advanceTimersByTimeAsync(119999);
  expect(poll).toHaveBeenCalledTimes(2);
  await jest.advanceTimersByTimeAsync(1);
  expect(poll).toHaveBeenCalledTimes(3);
  poll.mockRejectedValueOnce(new Error('offline'));
  await jest.advanceTimersByTimeAsync(120000);
  expect(poll).toHaveBeenCalledTimes(4);
  await poller.pollNow();
  expect(poll).toHaveBeenCalledTimes(4);
  await poller.stop();
  await poller.pollNow();
  expect(poll).toHaveBeenCalledTimes(4);
});

test('pollSoon brings the next poll forward once for several callers, also while a poll runs', async () => {
  let finish;
  const poll = jest.fn().mockResolvedValue(undefined);
  const poller = makePoller(poll);
  await poller.start();
  poller.pollSoon(10000);
  poller.pollSoon(10000);
  // A later time does not postpone it
  poller.pollSoon(60000);
  await jest.advanceTimersByTimeAsync(10000);
  expect(poll).toHaveBeenCalledTimes(2);
  // While a poll runs: the poll after it comes that soon
  poll.mockImplementationOnce(() => new Promise((done) => {
    finish = done;
  }));
  await jest.advanceTimersByTimeAsync(120000);
  expect(poll).toHaveBeenCalledTimes(3);
  poller.pollSoon(5000);
  finish();
  await jest.advanceTimersByTimeAsync(5000);
  expect(poll).toHaveBeenCalledTimes(4);
  // After a failure the backoff stands
  poll.mockRejectedValueOnce(new Error('offline'));
  await jest.advanceTimersByTimeAsync(120000);
  expect(poll).toHaveBeenCalledTimes(5);
  poller.pollSoon(1000);
  await jest.advanceTimersByTimeAsync(1000);
  expect(poll).toHaveBeenCalledTimes(5);
  await poller.stop();
});

describe('take: the answer another device\'s poll brought', () => {
  const given = { answer: { data: ['given'] }, login: 'login' };

  test('counts as a poll: it is used without a request, and the next poll comes an interval later', async () => {
    const poll = jest.fn().mockResolvedValue(undefined);
    const poller = makePoller(poll);
    await poller.start();
    await jest.advanceTimersByTimeAsync(119000);
    await poller.take(given);
    expect(poll.mock.calls.map(([, answer]) => answer)).toEqual([undefined, given.answer]);
    expect(poller.lastPoll).toEqual({ login: 'login', error: undefined });
    await jest.advanceTimersByTimeAsync(119999);
    expect(poll).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(1);
    expect(poll.mock.calls[2][1]).toBeUndefined();
    await poller.stop();
  });

  test('ends the backoff and a Retry-After of earlier failures', async () => {
    const poll = jest.fn().mockRejectedValueOnce(Object.assign(new Error('rate limited'), { retryAfterMs: 600000 })).mockResolvedValue(undefined);
    const poller = makePoller(poll);
    await poller.start();
    await poller.take(given);
    expect([poller.failures, poller.retryAt]).toEqual([0, 0]);
    await jest.advanceTimersByTimeAsync(120000);
    expect(poll).toHaveBeenCalledTimes(3);
    await poller.stop();
  });

  test('one that can\'t be used is a failed poll', async () => {
    const error = new Error('unusable');
    const onError = jest.fn();
    const poller = makePoller(jest.fn().mockRejectedValue(error), { onError });
    await poller.take(given);
    expect(onError).toHaveBeenCalledWith(error, 1, expect.anything());
    await poller.stop();
  });

  test('not while a poll runs, nor while polling is paused or stopped', async () => {
    let finish;
    const poll = jest.fn(() => new Promise((resolve) => {
      finish = resolve;
    }));
    const poller = makePoller(poll);
    startInBackground(poller);
    expect(poller.canTake()).toBe(false);
    await poller.take(given);
    finish();
    await jest.advanceTimersByTimeAsync(0);
    expect([poller.canTake(), poller.pauses]).toEqual([true, 0]);
    await poller.pause();
    expect([poller.canTake(), poller.pauses]).toEqual([false, 1]);
    await poller.take(given);
    poller.resume();
    await poller.stop();
    expect(poller.canTake()).toBe(false);
    await poller.take(given);
    expect(poll).toHaveBeenCalledTimes(1);
  });
});

test('pollNow while a poll runs polls right after it', async () => {
  let finish;
  const poll = jest.fn().mockImplementationOnce(() => new Promise((done) => {
    finish = done;
  })).mockResolvedValue(undefined);
  const poller = makePoller(poll);
  const first = poller.start();
  await poller.pollNow();
  expect(poll).toHaveBeenCalledTimes(1);
  finish();
  await first;
  await jest.advanceTimersByTimeAsync(0);
  expect(poll).toHaveBeenCalledTimes(2);
  await poller.stop();
});

test('retryNow forgets the backoff and polls at once; a Retry-After still stands', async () => {
  const unauthorized = new Error('unauthorized');
  const poll = jest.fn().mockRejectedValue(unauthorized);
  const poller = makePoller(poll);
  await poller.start();
  await jest.advanceTimersByTimeAsync(240000);
  await jest.advanceTimersByTimeAsync(480000);
  expect(poll).toHaveBeenCalledTimes(3);
  expect(poller.nextDelay()).toBe(960000);

  // A new login: polled now, and an interval later after a success. When the last poll failed is
  // kept (driver.js: a response from before it is no longer current)
  const { failedAt } = poller;
  expect(failedAt).toBe(Date.now());
  poll.mockResolvedValue(undefined);
  await poller.retryNow();
  expect(poll).toHaveBeenCalledTimes(4);
  expect(poller.failures).toBe(0);
  expect(poller.failedAt).toBe(failedAt);
  await jest.advanceTimersByTimeAsync(120000);
  expect(poll).toHaveBeenCalledTimes(5);

  // A wait the API asked for is kept: the poll comes when it ends, not after the backoff
  poll.mockRejectedValueOnce(Object.assign(new Error('rate limited'), { retryAfterMs: 600000 }))
    .mockRejectedValueOnce(new Error('offline'));
  await jest.advanceTimersByTimeAsync(120000);
  expect(poll).toHaveBeenCalledTimes(6);
  await jest.advanceTimersByTimeAsync(300000);
  await poller.retryNow();
  expect(poll).toHaveBeenCalledTimes(6);
  await jest.advanceTimersByTimeAsync(299999);
  expect(poll).toHaveBeenCalledTimes(6);
  await jest.advanceTimersByTimeAsync(1);
  expect(poll).toHaveBeenCalledTimes(7);

  // Nothing while paused or stopped
  await poller.pause();
  await poller.retryNow();
  expect(poll).toHaveBeenCalledTimes(7);
  await poller.stop();
  await poller.retryNow();
  expect(poll).toHaveBeenCalledTimes(7);
});

describe('pollWith', () => {
  const OLD = { login: 'old' };
  const NEW = { login: 'new' };

  let login;
  let poll;
  let poller;
  beforeEach(() => {
    login = OLD;
    poll = jest.fn().mockResolvedValue(undefined);
    poller = makePoller(poll, { getLogin: () => login });
  });

  // A poll that runs until it is told how it ends
  function openPoll() {
    let end;
    poll.mockImplementationOnce(() => new Promise((resolve, reject) => {
      end = { succeed: resolve, fail: reject };
    }));
    return { succeed: () => end.succeed(), fail: (error) => end.fail(error) };
  }

  test('gives the last poll made with the login, with its error', async () => {
    const offline = new Error('offline');
    await poller.start();
    await expect(poller.pollWith(OLD, 0)).resolves.toEqual({ login: OLD, error: undefined });
    poll.mockRejectedValueOnce(offline);
    await jest.advanceTimersByTimeAsync(120000);
    await expect(poller.pollWith(OLD, 0)).resolves.toEqual({ login: OLD, error: offline });
    // It only watches
    expect(poll).toHaveBeenCalledTimes(2);
    await poller.stop();
  });

  test('passes over a poll of another login, and waits for the one that comes right after it', async () => {
    const refused = new Error('refused');
    const first = openPoll();
    startInBackground(poller);
    // A poll keeps the login it started with, also when another one takes over while it runs
    login = NEW;
    await poller.retryNow();
    let ended = false;
    const waiting = poller.pollWith(NEW, 10000).finally(() => {
      ended = true;
    });
    const second = openPoll();
    first.succeed();
    await jest.advanceTimersByTimeAsync(0);
    expect(poll).toHaveBeenCalledTimes(2);
    expect(ended).toBe(false);
    second.fail(refused);
    await expect(waiting).resolves.toEqual({ login: NEW, error: refused });
    await poller.stop();
  });

  test('gives nothing at once when no poll is running or due: backoff, Retry-After, paused, stopped', async () => {
    const first = openPoll();
    startInBackground(poller);
    login = NEW;
    // The poll that runs is the old login's, and the one after it comes after the backoff
    const waiting = poller.pollWith(NEW, 10000);
    first.fail(new Error('offline'));
    await expect(waiting).resolves.toBeUndefined();

    login = OLD;
    poll.mockRejectedValueOnce(Object.assign(new Error('rate limited'), { retryAfterMs: 600000 }));
    await jest.advanceTimersByTimeAsync(240000);
    expect(poll).toHaveBeenCalledTimes(2);
    login = NEW;
    await poller.retryNow();
    await expect(poller.pollWith(NEW, 10000)).resolves.toBeUndefined();
    await poller.pause();
    await expect(poller.pollWith(NEW, 10000)).resolves.toBeUndefined();
    await poller.stop();
    await expect(poller.pollWith(NEW, 10000)).resolves.toBeUndefined();
    expect(poll).toHaveBeenCalledTimes(2);
  });

  test('gives nothing for a poll that was dropped', async () => {
    const first = openPoll();
    startInBackground(poller);
    const waiting = poller.pollWith(OLD, 10000);
    const paused = poller.pause();
    first.fail(new Error('refused'));
    await paused;
    await expect(waiting).resolves.toBeUndefined();
    await poller.stop();
  });
});
