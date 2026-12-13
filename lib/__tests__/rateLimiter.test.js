/* eslint-env jest */

'use strict';

const RateLimiter = require('../rateLimiter');

describe('RateLimiter', () => {
  test('allows `limit` times per window and says how long to wait for the next', () => {
    let now = 0;
    const limiter = new RateLimiter(2, 1000, () => now);

    expect(limiter.take()).toBe(0);
    now = 100;
    expect(limiter.take()).toBe(0);
    now = 400;
    // The first one leaves the window at 1000
    expect(limiter.take()).toBe(600);
    expect(limiter.waitTime()).toBe(600);
    now = 1000;
    expect(limiter.take()).toBe(0);
    // Now the second (100) and the third (1000) are in the window
    expect(limiter.take()).toBe(100);
  });

  test('a refused time is not recorded', () => {
    let now = 0;
    const limiter = new RateLimiter(1, 1000, () => now);
    expect(limiter.take()).toBe(0);
    now = 500;
    expect(limiter.take()).toBe(500);
    expect(limiter.take()).toBe(500);
    now = 1000;
    expect(limiter.take()).toBe(0);
  });

  test('says how long to wait until several times are allowed at once', () => {
    let now = 0;
    const limiter = new RateLimiter(3, 1000, () => now);
    expect(limiter.waitTime(3)).toBe(0);
    limiter.take();
    now = 100;
    limiter.take();
    now = 200;
    // One left: one more now; two more when the first (0) has left the window
    expect(limiter.waitTime()).toBe(0);
    expect(limiter.waitTime(2)).toBe(800);
    // Three more when the second (100) has left it too
    expect(limiter.waitTime(3)).toBe(900);
    // More than the limit at once: never
    expect(limiter.waitTime(4)).toBe(Infinity);
    // Asking records nothing
    expect(limiter.times).toEqual([0, 100]);
  });

  test('uses the clock by default', () => {
    const limiter = new RateLimiter(1, 60 * 1000);
    expect(limiter.take()).toBe(0);
    expect(limiter.take()).toBeGreaterThan(0);
  });
});
