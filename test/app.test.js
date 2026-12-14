/* eslint-env jest */
/* eslint-disable max-classes-per-file */

'use strict';

// app.js on the real homey-oauth2app: what the app adds to the library's app.

jest.mock('homey', () => ({
  env: {}, manifest: { drivers: [] }, App: class {}, Driver: class {}, Device: class {}, SimpleClass: class {},
}), { virtual: true });

const ViessmannApp = require('../app');
const { ApiQuota, SETTINGS_KEY } = require('../lib/apiQuota');

test('the API calls counted since the last save are saved when the app stops', async () => {
  const settings = new Map();
  const homey = { settings: { get: (key) => settings.get(key), set: jest.fn((key, value) => settings.set(key, JSON.parse(JSON.stringify(value)))) } };
  const app = new ViessmannApp();
  app.homey = homey;
  const now = Date.parse('2026-11-26T12:00:00Z');
  ApiQuota.for(homey).count('session', now);
  ApiQuota.for(homey).count('session', now + 1000);
  expect(settings.get(SETTINGS_KEY).sessions.session).toBe(1);

  await app.onUninit();

  expect(settings.get(SETTINGS_KEY).sessions.session).toBe(2);
});
