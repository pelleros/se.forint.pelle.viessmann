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

// Adding a device: the views around Homey's login and device list (see driver.compose.json).
// `client_id` asks for the Client ID until one is known to work; after the login `pair_check` shows what
// the account has, or why nothing can be added, and offers a report for the developer, which needs
// only the login. The device list reuses the check's result, so the API is read once. Also the
// device list's entries (driver.onPairListDevices), the names new devices get, the checks with
// specific messages and what the pairing log says about the account.

const { translate, apiStateMessage } = require('../../lib/errorMessages');
const {
  apiErrorState, isAuthenticationFailure, isDeviceOffline, API_STATES,
} = require('../../lib/apiError');
const { collectReport, summarizeReport } = require('../../lib/report');
const { isVerifiedClientId } = require('../../lib/verifiedClientId');

// Homey's redirect URI for OAuth logins, which the user enters in the Viessmann client
const DEFAULT_REDIRECT_URI = 'https://callback.athom.com/oauth2/callback';
// The check's result is reused by the device list for this long
const LIST_REUSE = 5 * 60 * 1000;
const CLIENT_ID_PATTERN = /^\S{8,128}$/;
// The Viessmann device types that are added as a ViCare device: a heating system that is one
// device (`heating`), and the two parts of a heat pump that is several devices: its system
// controller (heating circuits, hot water, energy) and its outdoor unit (compressor)
const SYSTEM_CONTROLLER = 'systemController';
const OUTDOOR_UNIT = 'outdoorUnit';
const HEATING_DEVICE_TYPES = Object.freeze(['heating', SYSTEM_CONTROLLER, OUTDOOR_UNIT]);
// A home battery system: added as ViCare – home battery and ViCare – solar panels (extraPairing.js)
const BATTERY_SYSTEM = 'electricityStorage';

/** @typedef {(key: string, tags?: Record<string, unknown>) => string} Translate */

/**
 * A model name from a Viessmann model id: 'E3_Vitodens_200_0821' → 'Vitodens 200',
 * 'E3_Vitovalor_PT2_0620' → 'Vitovalor PT2'. Undefined for ids that are no product name.
 * @param {unknown} modelId
 * @returns {string | undefined}
 */
function modelName(modelId) {
  if (typeof modelId !== 'string') return undefined;
  const parts = modelId.replace(/^E3_/i, '').split('_').filter(Boolean);
  if (parts.length === 0 || !/^vito[a-z]+$/i.test(parts[0])) return undefined;
  // A trailing date or variant code (0821, x05) is no part of the name
  while (parts.length > 1 && /^(\d{4}|x\d+)$/i.test(parts[parts.length - 1])) parts.pop();
  return parts.join(' ');
}

/**
 * The name of a new device: its model, or what it is (an outdoor unit, else by its role; a system
 * controller without a role stands for the heat pump); a second one of the same name gets a number.
 * @param {any} device the device in the installations response
 * @param {string[]} taken names already given in this pairing
 * @param {Translate} t
 * @returns {string}
 */
function deviceName(device, taken, t) {
  const model = modelName(device?.modelId);
  const roles = Array.isArray(device?.roles) ? device.roles.join(' ') : '';
  let name;
  if (model) name = `Viessmann ${model}`;
  else if (device?.deviceType === OUTDOOR_UNIT) name = t('pair.device_name.outdoor_unit');
  else if (/heatpump/i.test(roles)) name = t('pair.device_name.heat_pump');
  else if (/fuelcell/i.test(roles)) name = t('pair.device_name.fuel_cell');
  else if (/boiler/i.test(roles)) name = t('pair.device_name.boiler');
  else if (device?.deviceType === SYSTEM_CONTROLLER) name = t('pair.device_name.heat_pump');
  else name = t('pair.device_name.other');
  let unique = name;
  for (let number = 2; taken.includes(unique); number++) unique = `${name} ${number}`;
  return unique;
}

/**
 * Throws a specific message when the login works but there is nothing to add: no installation,
 * or no device of a type in HEATING_DEVICE_TYPES (with the types the account has; an account with
 * a home battery is told where to add that).
 * @param {any} installations the installations response
 * @param {Translate} t
 */
function checkInstallations(installations, t) {
  const list = Array.isArray(installations?.data) ? installations.data : [];
  const devices = list.flatMap((installation) => installation?.gateways || []).flatMap((gateway) => gateway?.devices || []);
  if (list.length === 0) throw new Error(t('pair.no_installations'));
  if (!devices.some((device) => HEATING_DEVICE_TYPES.includes(device?.deviceType))) {
    if (devices.some((device) => device?.deviceType === BATTERY_SYSTEM)) throw new Error(t('pair.only_battery'));
    const types = [...new Set(devices.map((device) => [device?.deviceType, device?.modelId].filter(Boolean).join(' ')))];
    throw new Error(t('pair.no_heating_device', { types: types.join(', ') || '–' }));
  }
}

/**
 * What pairing found, for the log: counts, device types and models, no ids or personal data
 * (the installations response contains serials, installation ids and the address).
 * @param {any} response the installations response
 * @returns {string}
 */
function summarizeInstallations(response) {
  const installations = Array.isArray(response?.data) ? response.data : [];
  const gateways = installations.flatMap((/** @type {any} */ installation) => installation.gateways || []);
  const devices = gateways.flatMap((/** @type {any} */ gateway) => gateway.devices || []);
  const describe = (/** @type {any[]} */ items, /** @type {(item: any) => string} */ describeItem) => (items.length > 0 ? `: ${items.map(describeItem).join(', ')}` : '');
  const gatewayType = (/** @type {any} */ gateway) => gateway.gatewayType || 'unknown type';
  const deviceType = (/** @type {any} */ device) => [device.deviceType, device.modelId].filter(Boolean).join(' ') || 'unknown type';
  return `${installations.length} installation(s), ${gateways.length} gateway(s)${describe(gateways, gatewayType)}, `
    + `${devices.length} device(s)${describe(devices, deviceType)}`;
}

/**
 * The devices that can be added (HEATING_DEVICE_TYPES) with their gateway, in the order of the
 * installations response.
 * @param {any} installations the installations response (checked with checkInstallations)
 * @returns {Generator<{ gateway: any, device: any }>}
 */
function* heatingDevices(installations) {
  for (const installation of installations.data) {
    for (const gateway of installation.gateways) {
      for (const device of gateway.devices) {
        if (HEATING_DEVICE_TYPES.includes(device.deviceType)) yield { gateway, device };
      }
    }
  }
}

/**
 * True when the installation list reports the gateway or the device as offline.
 * @param {any} gateway
 * @param {any} device
 * @returns {boolean}
 */
function reportedOffline(gateway, device) {
  return [gateway?.aggregatedStatus, device?.status]
    .some((status) => typeof status === 'string' && status.toLowerCase() === 'offline');
}

/**
 * The error for a device whose features could not be read: without a clearer cause, the
 * installation list may already say that the gateway or the device is offline.
 * @param {any} error
 * @param {any} gateway
 * @param {any} device
 * @returns {any}
 */
function featureReadError(error, gateway, device) {
  if (!apiErrorState(error) && !isDeviceOffline(error) && reportedOffline(gateway, device)) {
    return Object.assign(new Error(`Gateway offline: ${error?.message}`, { cause: error }), { apiReason: 'GATEWAY_OFFLINE' });
  }
  return error;
}

/**
 * A device for Homey's device list. Its `data.id` and store keys are frozen: never change them
 * (CONTRIBUTING.md, ground rule 1).
 * @param {any} gateway
 * @param {any} device the device in the installations response
 * @param {import('./deviceMetadata').CircuitMetadata} metadata read from its features
 * @param {{ name: string, version: string }} options its name and the app version
 */
function pairedDevice(gateway, device, metadata, { name, version }) {
  const {
    features, constraints, operatingModes, heatingCircuitId, commandMetadata,
  } = metadata;
  return {
    name,
    data: {
      id: `${gateway.installationId}-${gateway.serial}-${device.id}`,
    },
    store: {
      installationId: gateway.installationId,
      gatewaySerial: gateway.serial,
      deviceId: device.id,
      roles: device.roles,
      features,
      constraints,
      operatingModes,
      heatingCircuitId,
      commandMetadata,
      version,
    },
  };
}

/**
 * Whether the app has a saved login (of devices added before), which pairing then uses without
 * logging in again (homey-oauth2app keeps one login per app).
 * @param {any} homey
 * @returns {boolean}
 */
function hasSavedLogin(homey) {
  return Object.keys(homey?.app?.getSavedOAuth2Sessions?.() || {}).length > 0;
}

/**
 * The error to show while adding a device: a translated message for a known API state, for a device
 * that is offline, or for a login Viessmann did not accept (the saved login of devices added before,
 * or a new one), instead of the API's English text. When the account does not own the Client ID, a
 * saved login is only replaced by Repair of a device that has it, so the message is then the one the
 * devices show.
 * @param {any} homey
 * @param {any} error
 * @param {number} [now]
 * @returns {any}
 */
function pairingError(homey, error, now = Date.now()) {
  const retryAt = Number.isFinite(error?.retryAfterMs) ? now + error.retryAfterMs : undefined;
  const repairFirst = apiErrorState(error) === API_STATES.CLIENT_NOT_OWNED && hasSavedLogin(homey);
  const message = apiStateMessage(homey, error, { retryAt, pairing: !repairFirst })
    || (isDeviceOffline(error) ? translate(homey, 'errors.device_offline') : null);
  if (message) return new Error(message, { cause: error });
  if (isAuthenticationFailure(error)) {
    return Object.assign(new Error(translate(homey, 'pair.login_failed'), { cause: error }), {
      status: error?.status, authenticationFailed: true,
    });
  }
  return error;
}

/**
 * The pairing views of one pairing session, on top of the SDK's pairing (homey-oauth2app).
 */
class PairSession {

  /**
   * @param {any} driver the ViessmannDriver
   * @param {any} socket the pairing session
   */
  constructor(driver, socket) {
    this.driver = driver;
    this.socket = socket;
    /** @type {any} the OAuth client of this pairing, once the device list ran */
    this.client = undefined;
    /** @type {{ devices?: any[], error?: unknown, at: number } | undefined} */
    this.result = undefined;
    /** @type {((data?: unknown) => Promise<any[]>) | undefined} */
    this.listDevices = undefined;
  }

  get homey() {
    return this.driver.homey;
  }

  /** @type {Translate} */
  t = (key, tags) => translate(this.homey, key, tags);

  /**
   * Runs the SDK's onPair with the device list handler wrapped (it shares its result with the
   * check), then registers the views' handlers.
   * @param {() => Promise<unknown> | unknown} sdkOnPair
   */
  async attach(sdkOnPair) {
    const { socket } = this;
    const setHandler = socket.setHandler.bind(socket);
    socket.setHandler = (/** @type {string} */ event, /** @type {Function} */ handler) => {
      if (event !== 'list_devices') return setHandler(event, handler);
      this.listDevices = /** @type {any} */ (handler);
      return setHandler(event, (/** @type {unknown} */ data) => this.list(data));
    };
    let result;
    try {
      result = await sdkOnPair();
    } finally {
      socket.setHandler = setHandler;
    }
    socket.setHandler('get_client_id', async () => this.getClientId());
    socket.setHandler('save_client_id', async (/** @type {unknown} */ value) => this.saveClientId(value));
    socket.setHandler('pair_check', async () => this.check());
    socket.setHandler('prepare_report', async () => this.prepareReport());
    return result;
  }

  // The driver's onPairListDevices hands its client here (see captureClient)
  captureClient(client) {
    this.client = client;
  }

  /**
   * The SDK's device list, run once for the check and the list. The SDK calls onPairListDevices
   * right away, which takes the client from driver._pairSession.
   * @param {unknown} [data]
   * @returns {Promise<any[]>}
   */
  async list(data) {
    if (this.result && Date.now() - this.result.at < LIST_REUSE) {
      const { devices, error } = this.result;
      if (error) {
        this.result = undefined;
        throw error;
      }
      return devices || [];
    }
    if (!this.listDevices) throw new Error('The device list is not ready');
    this.driver._pairSession = this;
    let pending;
    try {
      pending = this.listDevices(data);
    } finally {
      this.driver._pairSession = undefined;
    }
    try {
      const devices = await pending;
      this.result = { devices, at: Date.now() };
      return devices;
    } catch (error) {
      this.result = { error, at: Date.now() };
      throw error;
    }
  }

  /**
   * What the Client ID view needs. It goes straight on to the login only with a Client ID that is
   * known to work: a login has worked with it, or the app has a saved login (devices added before,
   * also with 1.0.x), which pairing then uses without logging in again (homey-oauth2app keeps one
   * login per app). Otherwise it asks, with a saved Client ID filled in, so that a wrong one can be
   * corrected instead of leading to the same failing login every time.
   * @returns {{ saved: boolean, verified: boolean, clientId: string, redirectUri: string }}
   */
  getClientId() {
    const { settings } = this.homey;
    const clientId = settings.get('clientId');
    const saved = typeof clientId === 'string' && clientId.trim() !== '';
    return {
      saved,
      verified: saved && (isVerifiedClientId(settings, clientId) || hasSavedLogin(this.homey)),
      clientId: saved ? clientId : '',
      redirectUri: this.homey.app?.getConfig?.()?.redirectUrl || DEFAULT_REDIRECT_URI,
    };
  }

  /**
   * Saves a plausible Client ID (no spaces, a sensible length) that Viessmann does not refuse:
   * the OAuth client's checkClientId asks Viessmann first, so that a wrong one gets a message here
   * instead of Viessmann's error page in Homey's login. An unclear answer saves it.
   * @param {unknown} value
   */
  async saveClientId(value) {
    const clientId = typeof value === 'string' ? value.trim() : '';
    if (!CLIENT_ID_PATTERN.test(clientId)) throw new Error(this.t('pair.client_id.invalid'));
    const config = this.homey.app?.getConfig?.() || {};
    const redirectUri = config.redirectUrl || DEFAULT_REDIRECT_URI;
    let result = 'ok';
    try {
      result = (await config.client?.checkClientId?.(clientId, { redirectUri, authorizationUrl: config.authorizationUrl, scopes: config.scopes })) || 'ok';
    } catch (error) {
      this.driver.error('Could not check the Client ID:', error);
    }
    this.driver.log('Client ID check:', result);
    if (result === 'unknown_client') throw new Error(this.t('pair.client_id.unknown'));
    if (result === 'redirect_uri') throw new Error(this.t('pair.client_id.redirect_uri', { uri: redirectUri }));
    this.homey.settings.set('clientId', clientId);
    return true;
  }

  // What the account has, before the device list: the devices found, or why there are none
  async check() {
    this.result = undefined;
    try {
      const devices = await this.list();
      return { devices: devices.map((device) => device.name), error: null };
    } catch (error) {
      this.result = undefined;
      return { devices: [], error: error instanceof Error ? error.message : String(error) };
    }
  }

  // The report for the developer, with only the login (no device needs to be added)
  async prepareReport() {
    if (!this.client) throw new Error(this.t('pair.check.no_login'));
    const report = await collectReport(this.client, { appVersion: this.homey.manifest?.version });
    const summary = summarizeReport(report);
    for (const line of summary) this.driver.log(line);
    return { report, summaryLines: summary.length };
  }

}

module.exports = {
  HEATING_DEVICE_TYPES,
  SYSTEM_CONTROLLER,
  BATTERY_SYSTEM,
  PairSession,
  modelName,
  deviceName,
  checkInstallations,
  summarizeInstallations,
  heatingDevices,
  reportedOffline,
  featureReadError,
  pairedDevice,
  pairingError,
};
