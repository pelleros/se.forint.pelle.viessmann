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

describe('the OAuth2 clients', () => {
  const { OAuth2App } = jest.requireActual('homey-oauth2app');
  afterEach(() => jest.restoreAllMocks());

  test('every client knows its session, so that API calls are counted per account', () => {
    const client = { setSessionId: jest.fn() };
    jest.spyOn(OAuth2App.prototype, 'createOAuth2Client').mockReturnValue(client);
    const app = new ViessmannApp();
    expect(app.createOAuth2Client({ sessionId: 'session-1', configId: 'default' })).toBe(client);
    expect(client.setSessionId).toHaveBeenCalledWith('session-1');
    // A client without sessions is returned as it is
    const plain = {};
    OAuth2App.prototype.createOAuth2Client.mockReturnValue(plain);
    expect(app.createOAuth2Client()).toBe(plain);
  });
});

describe('start', () => {
  afterEach(() => {
    delete process.env.DEBUG;
  });

  test('turns on the library\'s debug log only with DEBUG set', async () => {
    const app = new ViessmannApp();
    app.log = jest.fn();
    app.error = jest.fn();
    app.enableOAuth2Debug = jest.fn();
    await app.onOAuth2Init();
    expect(app.enableOAuth2Debug).not.toHaveBeenCalled();

    process.env.DEBUG = '1';
    await app.onOAuth2Init();
    expect(app.enableOAuth2Debug).toHaveBeenCalledTimes(1);

    const failure = new Error('no debug');
    app.enableOAuth2Debug = jest.fn(() => {
      throw failure;
    });
    await expect(app.onOAuth2Init()).rejects.toBe(failure);
    expect(app.error).toHaveBeenCalledWith('Error in onOAuth2Init:', failure);
  });
});
