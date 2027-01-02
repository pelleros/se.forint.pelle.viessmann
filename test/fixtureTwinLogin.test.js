/* eslint-env jest */
/* eslint-disable max-classes-per-file */

'use strict';

// The fixture twin's login with the real homey-oauth2app: its login view sends the library's
// `login` event every time a device is added, and every device must belong to the one saved login.

jest.mock('homey', () => ({
  env: {}, manifest: { drivers: [] }, App: class {}, Driver: class {}, Device: class {}, SimpleClass: class {},
}), { virtual: true });

const ViessmannApp = require('../app');
const ViessmannOAuth2Client = require('../lib/ViessmannOAuth2Client');
const HomeBatteryDriver = require('../drivers/home-battery/driver');
const SolarPanelsDriver = require('../drivers/solar-panels/driver');
const { createFixtureClient } = require('../scripts/fixtureTwin/FixtureOAuth2Client');
const { findFixtureDevice } = require('./helpers/fixtureDevices');

// The app as scripts/devTwin.js starts it, on a Homey that keeps its settings in memory
async function startTwin() {
  const settings = new Map([['clientId', 'fixture-mode']]);
  const homey = {
    manifest: { version: '2.1.5' },
    settings: { get: (key) => settings.get(key), set: (key, value) => settings.set(key, value) },
    setTimeout: jest.fn(),
    clearTimeout: jest.fn(),
  };
  class FixtureApp extends ViessmannApp {

    static OAUTH2_CLIENT = createFixtureClient(ViessmannOAuth2Client, findFixtureDevice('pyvicare/Vitocharge03'));

  }
  const app = new FixtureApp();
  Object.assign(app, { homey, log: jest.fn(), error: jest.fn() });
  homey.app = app;
  await app.onInit();
  return app;
}

// Adds the first device a driver lists, through the twin's views: log in, list, add
async function addDevice(app, Driver) {
  const driver = new Driver();
  Object.assign(driver, { homey: app.homey, log: jest.fn(), error: jest.fn() });
  await driver.onInit();
  const handlers = {};
  const socket = {
    setHandler: (event, handler) => {
      handlers[event] = handler;
      return socket;
    },
    emit: jest.fn(async () => {}),
    nextView: jest.fn(async () => {}),
  };
  await driver.onPair(socket);
  await handlers.showView('fixture_login');
  await handlers.login({ username: 'fixture', password: 'fixture' });
  await handlers.showView('list_devices');
  const [device] = await handlers.list_devices();
  await handlers.add_device(device);
  return device;
}

test('a second device keeps the saved login, and both get its client', async () => {
  const app = await startTwin();
  const battery = await addDevice(app, HomeBatteryDriver);
  const solarPanels = await addDevice(app, SolarPanelsDriver);

  const saved = Object.keys(app.getSavedOAuth2Sessions());
  expect(saved).toHaveLength(1);
  expect([battery.store.OAuth2SessionId, solarPanels.store.OAuth2SessionId]).toEqual([saved[0], saved[0]]);
  // After a restart of the app, with no client in memory
  await app.onInit();
  for (const { store } of [battery, solarPanels]) {
    expect(app.getOAuth2Client({ sessionId: store.OAuth2SessionId, configId: store.OAuth2ConfigId }).getToken()).toMatchObject({ access_token: 'fixture-mode' });
  }
});

test('the first login gets a session of its own, also on older refs, whose client does not know its session', async () => {
  const Client = createFixtureClient(ViessmannOAuth2Client, findFixtureDevice('pyvicare/Vitocharge03'));
  const saved = { old: {} };
  const session = (known) => Client.prototype.onGetOAuth2SessionInformation.call(Object.assign(Object.create(Client.prototype), known));
  const app = { getSavedOAuth2Sessions: () => saved };

  await expect(session({ homey: { app }, getSessionId: () => 'old' })).resolves.toEqual({ id: 'old', title: null });
  for (const known of [{ homey: { app }, getSessionId: () => 'temporary' }, { homey: { app }, getSessionId: undefined }, { homey: undefined }]) {
    const { id } = await session(known);
    expect(id).toEqual(expect.any(String));
    expect(['old', 'temporary']).not.toContain(id);
  }
});
