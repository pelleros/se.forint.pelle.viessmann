/* eslint-disable max-classes-per-file */

'use strict';

// In-memory stand-in for the parts of homey-oauth2app (and the Homey SDK device and driver
// surface) that drivers/vicare uses. Use it with
//   jest.mock('homey-oauth2app', () => require('<path>/test/helpers/fakeHomeyOAuth2App'));
// It deliberately has no `setStore` method, like the real SDK. Timers are recorded, not run.

class OAuth2Error extends Error {}

class OAuth2Token {

  constructor(body) {
    Object.assign(this, body);
  }

}

class FakeOAuth2Device {

  constructor() {
    this.__values = new Map();
    this.__options = new Map();
    this.__listeners = new Map();
    this.__store = {};
    this.__settings = {};
    this.__data = {};
    this.__available = true;

    this.log = jest.fn();
    this.error = jest.fn();
    this.setAvailable = jest.fn(async () => {
      this.__available = true;
    });
    this.setUnavailable = jest.fn(async () => {
      this.__available = false;
    });
    this.setLastSeenAt = jest.fn(async () => {});
    this.addCapability = jest.fn(async (id) => {
      if (!this.__values.has(id)) this.__values.set(id, null);
    });
    this.removeCapability = jest.fn(async (id) => {
      this.__values.delete(id);
      this.__options.delete(id);
      // As if Homey dropped the capability's listener with it (the worst case)
      this.__listeners.delete(id);
    });
    this.setCapabilityOptions = jest.fn(async (id, options) => {
      this.__options.set(id, options);
    });
    this.setCapabilityValue = jest.fn(async (id, value) => {
      if (!this.__values.has(id)) throw new Error(`Invalid Capability: ${id}`);
      this.__values.set(id, value);
    });
    this.registerCapabilityListener = jest.fn((id, listener) => {
      if (!this.__values.has(id)) throw new Error(`Invalid Capability: ${id}`);
      this.__listeners.set(id, listener);
    });
    this.setStoreValue = jest.fn(async (key, value) => {
      this.__store[key] = value;
    });
  }

  getAvailable() {
    return this.__available;
  }

  getCapabilities() {
    return [...this.__values.keys()];
  }

  hasCapability(id) {
    return this.__values.has(id);
  }

  getCapabilityValue(id) {
    return this.__values.has(id) ? this.__values.get(id) : null;
  }

  getCapabilityOptions(id) {
    if (!this.__values.has(id)) throw new Error(`Invalid Capability: ${id}`);
    return this.__options.get(id) || {};
  }

  getStoreValue(key) {
    return this.__store[key];
  }

  getStore() {
    return { ...this.__store };
  }

  getSetting(key) {
    return this.__settings[key];
  }

  getData() {
    return this.__data;
  }

  // As homey-oauth2app 3.7's OAuth2Device (without the migration of old pairings): onInit takes
  // the login's shared client from the app, adds this device's save, destroy and expired
  // listeners to it, then runs onOAuth2Init; onDeleted runs onOAuth2Deleted. The library never
  // removes the listeners. Tests that use them give the device a `homey.app`
  async onInit() {
    const { OAuth2SessionId: sessionId, OAuth2ConfigId: configId } = this.getStore();
    this.oAuth2Client = this.homey.app.getOAuth2Client({ sessionId, configId });
    this.oAuth2Client.on('save', () => {
      this.onOAuth2Saved().catch((error) => this.error(error));
    });
    this.oAuth2Client.on('destroy', () => {
      this.onOAuth2Destroyed().catch((error) => this.error(error));
    });
    this.oAuth2Client.on('expired', () => {
      this.onOAuth2Expired().catch((error) => this.error(error));
    });
    await this.onOAuth2Init();
  }

  async onOAuth2Init() {
    // Extended by the device
  }

  async onOAuth2Saved() {
    // As the library: nothing
  }

  async onOAuth2Destroyed() {
    await this.setUnavailable('The session has been revoked. Please re-authorize.');
  }

  async onOAuth2Expired() {
    await this.setUnavailable('The session has expired. Please re-authorize.');
  }

  async onDeleted() {
    await this.onOAuth2Deleted();
  }

  async onOAuth2Deleted() {
    // Extended by the device
  }

}

class FakeOAuth2Driver {

  constructor() {
    this.log = jest.fn();
    this.error = jest.fn();
    let nextTimer = 0;
    this.homey = {
      setTimeout: jest.fn(() => {
        nextTimer += 1;
        return { timer: nextTimer };
      }),
      clearTimeout: jest.fn(),
      error: jest.fn(),
      manifest: { version: '1.0.15' },
    };
    this.getDevices = jest.fn(() => []);
  }

}

module.exports = {
  OAuth2Device: FakeOAuth2Device,
  OAuth2Driver: FakeOAuth2Driver,
  OAuth2Error,
  OAuth2Token,
};
