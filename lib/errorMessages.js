// @ts-check

'use strict';

const {
  apiErrorState, isAuthenticationFailure, isDeviceOffline, API_STATES,
} = require('./apiError');
const { isNetworkError } = require('./http');
const EN = require('../locales/en.json');

/**
 * A translated text from locales/*.json. Falls back to the English text when Homey has no
 * translation for the key (or no i18n at all, as in tests).
 * @param {object} homey
 * @param {string} key e.g. 'errors.gateway_offline'
 * @param {object} [tags] values for __tag__ placeholders
 * @returns {string}
 */
function translate(homey, key, tags = {}) {
  let text;
  try {
    text = homey?.__?.(key, tags);
  } catch (error) {
    text = undefined;
  }
  if (typeof text === 'string' && text !== '' && text !== key) return text;
  const template = key.split('.').reduce((node, part) => node?.[part], EN);
  return Object.entries(tags).reduce(
    (result, [tag, value]) => result.split(`__${tag}__`).join(String(value)),
    typeof template === 'string' ? template : key,
  );
}

/**
 * "Try again in N minutes." in the user's language, for a wait in milliseconds, rounded up to
 * whole minutes (never less than one) so it never says a minute too early. One minute has a text
 * of its own: Homey's __() has no plural forms.
 * @param {object} homey
 * @param {number} waitMs
 * @returns {string}
 */
function tryAgainIn(homey, waitMs) {
  const minutes = Math.max(1, Math.ceil(waitMs / 60000));
  return translate(homey, minutes === 1 ? 'errors.try_again_in_one_minute' : 'errors.try_again_in_minutes', { minutes });
}

/**
 * HH:MM in Homey's time zone, rounded up to the next full minute (so the time shown is never
 * before the moment it stands for). Without a known time zone the time is in UTC and says so.
 * @param {object} homey
 * @param {number} timestamp epoch milliseconds
 * @returns {string}
 */
function formatClockTime(homey, timestamp) {
  const date = new Date(Math.ceil(timestamp / 60000) * 60000);
  const format = (timeZone) => {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(date);
    const part = (type) => parts.find((item) => item.type === type)?.value;
    return `${part('hour')}:${part('minute')}`;
  };
  try {
    const timeZone = homey?.clock?.getTimezone?.();
    if (typeof timeZone === 'string' && timeZone !== '') return format(timeZone);
  } catch (error) {
    // unknown time zone: use UTC below
  }
  return `${format('UTC')} UTC`;
}

/**
 * Homey's time zone, or undefined when it is not known.
 * @param {object} homey
 * @returns {string | undefined}
 */
function timeZoneOf(homey) {
  try {
    const timeZone = homey?.clock?.getTimezone?.();
    return typeof timeZone === 'string' && timeZone !== '' ? timeZone : undefined;
  } catch (error) {
    return undefined;
  }
}

// The locale that formats a date for each app language: English as in the United Kingdom (day
// before month, 24-hour clock)
const DATE_LOCALES = Object.freeze({
  en: 'en-GB', de: 'de', nl: 'nl', fr: 'fr', sv: 'sv', pl: 'pl',
});

/**
 * The locale for dates in Homey's language (English when it is not one of the app's).
 * @param {object} homey
 * @returns {string}
 */
function dateLocaleOf(homey) {
  let language;
  try {
    language = homey?.i18n?.getLanguage?.();
  } catch (error) {
    language = undefined;
  }
  return DATE_LOCALES[language] || DATE_LOCALES.en;
}

/**
 * A date and time in Homey's time zone and language, e.g. "26 Nov, 14:05" or "26. Nov., 14:05"
 * (in UTC, saying so, when the time zone is not known).
 * @param {object} homey
 * @param {number} timestamp epoch milliseconds
 * @returns {string}
 */
function formatDateTime(homey, timestamp) {
  const timeZone = timeZoneOf(homey);
  try {
    return new Intl.DateTimeFormat(dateLocaleOf(homey), {
      timeZone: timeZone || 'UTC', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).format(new Date(timestamp)) + (timeZone ? '' : ' UTC');
  } catch (error) {
    return new Date(timestamp).toISOString();
  }
}

/**
 * The message for an API error the user should see right away (see apiErrorState), or null
 * for any other error.
 * @param {object} homey
 * @param {*} error
 * @param {object} [options]
 * @param {number} [options.retryAt] when the app tries again; a rate limit without it gets no message
 * @param {boolean} [options.pairing] the message is shown while adding a device
 * @returns {string|null}
 */
function apiStateMessage(homey, error, { retryAt, pairing = false } = {}) {
  switch (apiErrorState(error)) {
    case API_STATES.PACKAGE_NOT_PAID:
      return translate(homey, pairing ? 'pair.package_not_paid' : 'errors.package_not_paid');
    case API_STATES.GATEWAY_OFFLINE:
      return translate(homey, 'errors.gateway_offline');
    case API_STATES.CLIENT_NOT_OWNED:
      return translate(homey, pairing ? 'pair.client_not_owned' : 'errors.client_not_owned');
    case API_STATES.RATE_LIMITED:
      if (retryAt === undefined || !Number.isFinite(retryAt)) return null;
      return translate(homey, pairing ? 'pair.api_limit' : 'errors.api_limit', { time: formatClockTime(homey, retryAt) });
    default:
      return null;
  }
}

/**
 * What a device says when a poll failed, or null to keep it available and retry with backoff.
 * Right away: what the user should know (Viessmann refuses access, the quota is used up when its
 * reset is known, the gateway is offline, the account does not own the Client ID), or the Repair
 * message when only a new login helps.
 * After three failures in a row: that Homey cannot reach Viessmann or that the device is offline, and
 * what to check, the API's error, whose message is safe and redacted, or that getting data keeps failing (a timeout, an
 * unreadable answer; the text of such an error is technical and could hold a request URL).
 * @param {object} homey
 * @param {*} error
 * @param {number} consecutiveErrors failed polls in a row, this one included
 * @param {{ nextPollAt?: number }} [options] when the next poll runs
 * @returns {string|null}
 */
function pollErrorMessage(homey, error, consecutiveErrors, { nextPollAt } = {}) {
  const stateMessage = apiStateMessage(homey, error, {
    retryAt: Number.isFinite(error?.retryAfterMs) ? nextPollAt : undefined,
  });
  if (stateMessage) return stateMessage;
  if (isAuthenticationFailure(error)) return translate(homey, 'errors.repair');
  if (consecutiveErrors < 3) return null;
  if (isNetworkError(error)) return translate(homey, 'errors.unreachable');
  if (isDeviceOffline(error)) return translate(homey, 'errors.device_offline');
  return error?.status && error.message ? error.message : translate(homey, 'errors.polls_failed');
}

/**
 * Why a read the user asked for (the maintenance action) failed, said to the user: the error
 * state's message (with the time updates resume when Viessmann gives it), that the device is offline,
 * the Repair message when only a new login helps, or else to try again later. Technical details stay in the log.
 * @param {object} homey
 * @param {*} error
 * @param {number} [now]
 * @returns {string}
 */
function readErrorMessage(homey, error, now = Date.now()) {
  const retryAt = Number.isFinite(error?.retryAfterMs) ? now + error.retryAfterMs : undefined;
  const stateMessage = apiStateMessage(homey, error, { retryAt });
  if (stateMessage) return stateMessage;
  if (isDeviceOffline(error)) return translate(homey, 'errors.device_offline');
  return translate(homey, isAuthenticationFailure(error) ? 'errors.repair' : 'status.refresh_retry');
}

/**
 * The error a user sees for a failed API request: when only a new login helps, the Repair message
 * in their language (the API's own text is English), or that the login needs the account that owns
 * the Client ID, keeping the status and the original error as its cause; any other error as it is.
 * @param {object} homey
 * @param {*} error
 * @returns {*}
 */
function repairError(homey, error) {
  const wrongAccount = apiErrorState(error) === API_STATES.CLIENT_NOT_OWNED;
  if (!wrongAccount && !isAuthenticationFailure(error)) return error;
  return Object.assign(new Error(translate(homey, wrongAccount ? 'errors.client_not_owned' : 'errors.repair'), { cause: error }), {
    status: error?.status, authenticationFailed: true,
  });
}

module.exports = {
  translate, tryAgainIn, formatClockTime, formatDateTime, timeZoneOf, apiStateMessage, pollErrorMessage, readErrorMessage, repairError,
};
