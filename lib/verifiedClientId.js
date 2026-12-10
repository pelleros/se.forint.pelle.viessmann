// @ts-check

'use strict';

// The Client ID a login has worked with, in the app setting `verifiedClientId`. Adding a device
// asks for the Client ID again, filled in, until a login with the saved one has worked
// (drivers/vicare/pairSession.js), so that a wrong one can be corrected instead of leading to the
// same failing login every time. The value, not a flag: a Client ID changed later in the settings
// counts as unchecked again. Pairing, adding an add-on device and Repair all log in through the
// OAuth client's onGetTokenByCode, which remembers it.

const VERIFIED_CLIENT_ID_SETTING = 'verifiedClientId';

/**
 * Remembers that a login has worked with this Client ID.
 * @param {any} settings homey.settings
 * @param {unknown} clientId
 */
function rememberVerifiedClientId(settings, clientId) {
  if (!settings || typeof clientId !== 'string' || clientId === '' || settings.get(VERIFIED_CLIENT_ID_SETTING) === clientId) return;
  settings.set(VERIFIED_CLIENT_ID_SETTING, clientId);
}

/**
 * True when a login has worked with this Client ID.
 * @param {any} settings homey.settings
 * @param {unknown} clientId
 * @returns {boolean}
 */
function isVerifiedClientId(settings, clientId) {
  return typeof clientId === 'string' && clientId !== '' && settings?.get(VERIFIED_CLIENT_ID_SETTING) === clientId;
}

module.exports = { VERIFIED_CLIENT_ID_SETTING, rememberVerifiedClientId, isVerifiedClientId };
