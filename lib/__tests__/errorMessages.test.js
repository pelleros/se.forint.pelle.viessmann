/* eslint-env jest */

'use strict';

// Error states the user is told about (Viessmann refuses access, the quota is used up,
// the gateway is offline, the account does not own the Client ID): how they are recognised and the
// translated messages.

const fs = require('fs');
const path = require('path');

jest.mock('homey-oauth2app', () => ({ OAuth2Error: class extends Error {} }));

const {
  apiError, tokenError, apiErrorState, isAuthenticationFailure, isDeviceOffline, retryDelay, maxBackoff, API_STATES, REPAIR_MESSAGE,
} = require('../apiError');
const {
  translate, tryAgainIn, formatClockTime, formatDateTime, timeZoneOf, apiStateMessage, pollErrorMessage, readErrorMessage, repairError,
} = require('../errorMessages');

const LOCALES_DIR = path.join(__dirname, '../../locales');
const sv = require('../../locales/sv.json');
const { APP_LANGUAGES: LANGUAGES } = require('../../test/helpers/languages');
const { NETWORK_ERRORS, OTHER_FAILURES, dnsFailure } = require('../../test/helpers/networkErrors');
const { FetchError } = require('../http');
const {
  USER_ID, CLIENT_ID, clientNotOwnedBody, expectNoAccountIds,
} = require('../../test/helpers/clientNotOwned');

const KEYS = [
  'errors.package_not_paid', 'errors.gateway_offline', 'errors.api_limit', 'errors.client_not_owned',
  'errors.unreachable', 'errors.device_offline', 'errors.polls_failed',
  'pair.api_limit', 'pair.package_not_paid', 'pair.client_not_owned',
];
const lookup = (locale, key) => key.split('.').reduce((node, part) => node?.[part], locale);

const NOW = Date.parse('2026-01-15T12:00:00Z');
const fail = () => {
  throw new Error('unavailable');
};
const headers = (retryAfter) => ({ get: (name) => (name.toLowerCase() === 'retry-after' ? retryAfter : null) });

beforeEach(() => {
  jest.useFakeTimers().setSystemTime(NOW);
});
afterEach(() => {
  jest.useRealTimers();
});

describe('apiErrorState', () => {
  test.each([
    ['HTTP 402', apiError({ status: 402 }), API_STATES.PACKAGE_NOT_PAID],
    ['PACKAGE_NOT_PAID_FOR with another status', apiError({ status: 403, body: { errorType: 'PACKAGE_NOT_PAID_FOR' } }), API_STATES.PACKAGE_NOT_PAID],
    ['HTTP 429', apiError({ status: 429 }), API_STATES.RATE_LIMITED],
    ['GATEWAY_OFFLINE as reason', apiError({ status: 400, body: { errorType: 'DEVICE_COMMUNICATION_ERROR', extendedPayload: { reason: 'GATEWAY_OFFLINE' } } }), API_STATES.GATEWAY_OFFLINE],
    ['GATEWAY_OFFLINE as error type', apiError({ status: 502, body: { errorType: 'GATEWAY_OFFLINE' } }), API_STATES.GATEWAY_OFFLINE],
    ['another device communication error', apiError({ status: 400, body: { errorType: 'DEVICE_COMMUNICATION_ERROR', extendedPayload: { reason: 'TIMEOUT' } } }), null],
    ['HTTP 500', apiError({ status: 500 }), null],
    ['HTTP 401', apiError({ status: 401 }), null],
    ['a network error', new Error('socket hang up'), null],
    ['undefined', undefined, null],
    ['a string', 'HTTP 402', null],
  ])('%s', (_, error, expected) => {
    expect(apiErrorState(error)).toBe(expected);
  });
});

describe('a device that is offline while its gateway is not', () => {
  const offline = (reason = 'DEVICE_OFFLINE') => apiError({
    status: 400, body: { errorType: 'DEVICE_COMMUNICATION_ERROR', message: '', extendedPayload: { reason } },
  });

  test('is told from an offline gateway and from other communication errors', () => {
    expect(isDeviceOffline(offline())).toBe(true);
    for (const error of [offline('GATEWAY_OFFLINE'), offline('TIMEOUT'), apiError({ status: 400 }), new Error('DEVICE_OFFLINE'), null, undefined]) {
      expect(isDeviceOffline(error)).toBe(false);
    }
  });

  test('is no error state: nothing at once, and the waits of any other error', () => {
    expect(apiErrorState(offline())).toBeNull();
    expect(isAuthenticationFailure(offline())).toBe(false);
    expect(retryDelay(offline())).toBe(0);
    expect(maxBackoff(offline())).toBeUndefined();
    for (const failures of [1, 2]) expect(pollErrorMessage({}, offline(), failures)).toBeNull();
  });

  test.each(LANGUAGES)('from the third failed poll on, and when the user asked for a read, it is said in the user\'s language (%s)', (language) => {
    const locale = JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, `${language}.json`), 'utf8'));
    const homey = { __: (key) => lookup(locale, key) };
    for (const shown of [pollErrorMessage(homey, offline(), 3), pollErrorMessage(homey, offline(), 40), readErrorMessage(homey, offline())]) {
      expect(shown).toBe(locale.errors.device_offline);
      expect(shown).toMatch(/^Viessmann .*ViCare/);
      expect(shown).not.toMatch(/HTTP|DEVICE_/);
    }
  });

  test('the error itself keeps the technical text, for the log and the settings page', () => {
    const error = offline();
    expect(error.message).toBe('Viessmann HTTP 400: Invalid command or parameters — DEVICE_COMMUNICATION_ERROR (DEVICE_OFFLINE)');
    expect(repairError({}, error)).toBe(error);
  });
});

describe('apiErrorState: the account does not own the Client ID', () => {
  const answer = (message, status = 403) => apiError({ status, body: clientNotOwnedBody(message) });

  test.each([
    ['as Viessmann says it', undefined],
    ['in other letters', `USER ${USER_ID} IS NOT ALLOWED TO USE CLIENT ${CLIENT_ID}. ONLY OWNER OF CLIENT CAN USE API.`],
    ['with small changes in the sentence', `The user "${USER_ID}" may not use this client (${CLIENT_ID}): only the owner of the client can use the API`],
    ['with nothing around it', 'Only owner of client can use API'],
    ['after a text longer than the error message keeps', `${'Access refused. '.repeat(20)}Only owner of client can use API.`],
  ])('is recognised %s', (_, message) => {
    expect(apiErrorState(answer(message))).toBe(API_STATES.CLIENT_NOT_OWNED);
  });

  test('is recognised without a JSON content type', () => {
    expect(apiErrorState(apiError({ status: 403, body: JSON.stringify(clientNotOwnedBody()) }))).toBe(API_STATES.CLIENT_NOT_OWNED);
    expect(apiErrorState(apiError({ status: 403, body: 'Only owner of client can use API.' }))).toBe(API_STATES.CLIENT_NOT_OWNED);
  });

  test.each([
    ['a refused write', { errorType: 'FORBIDDEN', message: 'Command is not allowed' }, 'FORBIDDEN: Command is not allowed'],
    ['"Unknown"', { errorType: 'UNKNOWN', message: 'Unknown' }, 'UNKNOWN: Unknown'],
    ['a missing right of the client', { message: 'user is not allowed to use client' }, 'user is not allowed to use client'],
    ['an owner of something else', { message: 'Only owner of installation can use API' }, 'Only owner of installation can use API'],
  ])('any other 403 stays an error like the rest: %s', (_, body, detail) => {
    const error = apiError({ status: 403, body });
    expect(apiErrorState(error)).toBeNull();
    expect(error).not.toHaveProperty('clientNotOwned');
    expect(error.message).toBe(`Viessmann HTTP 403: Write access or API permission denied — ${detail}`);
    expect(pollErrorMessage({}, error, 1)).toBeNull();
    expect(pollErrorMessage({}, error, 2)).toBeNull();
    expect(pollErrorMessage({}, error, 3)).toBe(error.message);
    expect(repairError({}, error)).toBe(error);
  });

  test('a 403 without a body, and PACKAGE_NOT_PAID_FOR, stay as they are', () => {
    expect(apiErrorState(apiError({ status: 403 }))).toBeNull();
    const notPaid = apiError({ status: 403, body: { ...clientNotOwnedBody(), errorType: 'PACKAGE_NOT_PAID_FOR' } });
    expect(apiErrorState(notPaid)).toBe(API_STATES.PACKAGE_NOT_PAID);
  });

  test('the text with another status is not it', () => {
    for (const status of [400, 404, 500]) expect(apiErrorState(answer(undefined, status))).toBeNull();
  });

  test('its error message says what Viessmann said, without the user and the Client ID', () => {
    const error = answer();
    expect(error.message).toBe('Viessmann HTTP 403: Write access or API permission denied — '
      + 'FORBIDDEN: user [redacted] is not allowed to use client [redacted]. Only owner of client can use API.');
    expectNoAccountIds(error.message);
  });

  test('ids are left out of every other answer too, and serials and codes stay', () => {
    expectNoAccountIds(apiError({ status: 400, body: { message: `client ${CLIENT_ID.toUpperCase()} of ${USER_ID}` } }).message.toLowerCase());
    expectNoAccountIds(tokenError({ status: 400, body: { error: 'invalid_client', error_description: `Client ${CLIENT_ID} not found` } }).message);
    expect(apiError({ status: 404, body: { errorType: 'DEVICE_NOT_FOUND', message: 'gateway 7571381573112225' } }).message)
      .toContain('DEVICE_NOT_FOUND: gateway 7571381573112225');
  });
});

describe('apiError reads only safe parts of the extended payload', () => {
  test.each([
    ['lower case', 'gateway_offline'],
    ['free text', 'The gateway with serial 7571381573 is offline'],
    ['not a string', 42],
    ['too long', `A${'B'.repeat(80)}`],
  ])('a reason that is no short code (%s) is ignored', (_, reason) => {
    const error = apiError({ status: 400, body: { errorType: 'DEVICE_COMMUNICATION_ERROR', extendedPayload: { reason } } });
    expect(error.apiReason).toBeUndefined();
    expect(apiErrorState(error)).toBeNull();
    if (typeof reason === 'string') expect(error.message).not.toContain(reason);
  });

  test('the reason is not repeated when the description already has it', () => {
    const error = apiError({ status: 400, body: { reason: 'GATEWAY_OFFLINE', extendedPayload: { reason: 'GATEWAY_OFFLINE' } } });
    expect(error.message.match(/GATEWAY_OFFLINE/g)).toHaveLength(1);
  });
});

describe('apiError: when the quota resets', () => {
  const rateLimited = (extendedPayload, retryAfter) => apiError({
    status: 429, headers: headers(retryAfter), body: { errorType: 'RATE_LIMIT_EXCEEDED', extendedPayload },
  });

  test.each([
    ['limitReset only', { limitReset: NOW + 3600000 }, undefined, 3600000],
    ['the later of limitReset and Retry-After (limitReset)', { limitReset: NOW + 3600000 }, '600', 3600000],
    ['the later of limitReset and Retry-After (Retry-After)', { limitReset: NOW + 60000 }, '600', 600000],
    ['a limitReset in the past', { limitReset: NOW - 60000 }, undefined, 0],
    ['a limitReset that is no number', { limitReset: '2026-01-15T13:00:00Z' }, undefined, undefined],
    ['no limitReset and no Retry-After', {}, undefined, undefined],
    ['no extended payload', null, undefined, undefined],
  ])('%s', (_, extendedPayload, retryAfter, expected) => {
    expect(rateLimited(extendedPayload, retryAfter).retryAfterMs).toBe(expected);
  });

  test('limitReset is only read for HTTP 429', () => {
    expect(apiError({ status: 500, body: { extendedPayload: { limitReset: NOW + 3600000 } } }).retryAfterMs).toBeUndefined();
  });
});

describe('translate', () => {
  test('uses Homey\'s translation', () => {
    const homey = { __: jest.fn((key, tags) => `[${key} ${tags.time}]`) };
    expect(translate(homey, 'errors.api_limit', { time: '14:05' })).toBe('[errors.api_limit 14:05]');
  });

  test.each([
    ['no i18n', {}],
    ['no homey', undefined],
    ['a missing translation (Homey returns the key)', { __: (key) => key }],
    ['a failing i18n', { __: fail }],
  ])('falls back to English with %s', (_, homey) => {
    expect(translate(homey, 'errors.api_limit', { time: '14:05' })).toBe('Viessmann API limit reached, updates resume at 14:05.');
  });

  test('an unknown key comes back as it is', () => {
    expect(translate(undefined, 'errors.unknown')).toBe('errors.unknown');
  });
});

describe('tryAgainIn', () => {
  // Homey's i18n with the texts of one locale file
  const homeyIn = (language) => {
    const locale = JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, `${language}.json`), 'utf8'));
    return {
      __: (key, tags = {}) => Object.entries(tags)
        .reduce((text, [tag, value]) => text.split(`__${tag}__`).join(String(value)), lookup(locale, key)),
    };
  };
  const SAID = {
    en: ['Try again in 1 minute.', 'Try again in 2 minutes.'],
    de: ['Versuche es in 1 Minute erneut.', 'Versuche es in 2 Minuten erneut.'],
    nl: ['Probeer het over 1 minuut opnieuw.', 'Probeer het over 2 minuten opnieuw.'],
    fr: ['Réessayez dans 1 minute.', 'Réessayez dans 2 minutes.'],
    sv: ['Försök igen om 1 minut.', 'Försök igen om 2 minuter.'],
    pl: ['Spróbuj ponownie za 1 minutę.', 'Spróbuj ponownie za 2 min.'],
  };

  test('rounds the wait up to whole minutes, and never says less than one', () => {
    expect(tryAgainIn(undefined, 0)).toBe('Try again in 1 minute.');
    expect(tryAgainIn(undefined, 1)).toBe('Try again in 1 minute.');
    expect(tryAgainIn(undefined, 60 * 1000)).toBe('Try again in 1 minute.');
    expect(tryAgainIn(undefined, 60 * 1000 + 1)).toBe('Try again in 2 minutes.');
    expect(tryAgainIn(undefined, 48 * 60 * 1000)).toBe('Try again in 48 minutes.');
  });

  test('says one minute in the singular and more in the plural, in every language', () => {
    expect(Object.keys(SAID).sort()).toEqual(LANGUAGES);
    for (const [language, [one, two]] of Object.entries(SAID)) {
      expect(tryAgainIn(homeyIn(language), 30 * 1000)).toBe(one);
      expect(tryAgainIn(homeyIn(language), 2 * 60 * 1000)).toBe(two);
      expect(tryAgainIn(homeyIn(language), 10 * 60 * 1000)).toContain('10');
    }
  });

  test('the three messages that say when to try again end with it', () => {
    const homey = homeyIn('sv');
    expect(translate(homey, 'flow.rate_limited', { limit: 12, retry: tryAgainIn(homey, 59 * 1000) }))
      .toBe('För många ändringar på kort tid (högst 12 per timme). Försök igen om 1 minut.');
    expect(translate(homey, 'flow.write_burst', { limit: 20, retry: tryAgainIn(homey, 7 * 60 * 1000) })).toMatch(/ Försök igen om 7 minuter\.$/);
    expect(translate(homey, 'status.refresh_too_soon', { retry: tryAgainIn(homey, 1000) }))
      .toBe('Viessmann-funktionerna lästes in nyss. Försök igen om 1 minut.');
  });
});

describe('formatClockTime', () => {
  const stockholm = { clock: { getTimezone: () => 'Europe/Stockholm' } };

  test.each([
    ['in winter', '2026-01-15T13:05:00Z', '14:05'],
    ['in summer', '2026-07-15T13:05:00Z', '15:05'],
    ['rounded up to the next minute', '2026-01-15T13:05:01Z', '14:06'],
    ['after midnight', '2026-01-15T23:30:00Z', '00:30'],
  ])('in Homey\'s time zone %s', (_, time, expected) => {
    expect(formatClockTime(stockholm, Date.parse(time))).toBe(expected);
  });

  test.each([
    ['no clock', {}],
    ['an unknown time zone', { clock: { getTimezone: () => 'Mars/Olympus_Mons' } }],
    ['a failing clock', { clock: { getTimezone: fail } }],
  ])('in UTC with %s', (_, homey) => {
    expect(formatClockTime(homey, Date.parse('2026-01-15T13:05:00Z'))).toBe('13:05 UTC');
  });
});

describe('apiStateMessage', () => {
  const homey = { clock: { getTimezone: () => 'Europe/Stockholm' } };
  const retryAt = Date.parse('2026-01-15T15:00:00Z');

  test.each([
    ['access refused', apiError({ status: 402 }), {},
      "Viessmann is refusing access to this account's data. This is often a temporary problem at Viessmann; the app tries again every hour. If it lasts, contact Viessmann's developer support."],
    ['access refused while adding a device', apiError({ status: 402 }), { pairing: true },
      "Viessmann is refusing access to this account's data. This is often a temporary problem at Viessmann; try again later. If it lasts, contact Viessmann's developer support."],
    ['an offline gateway', apiError({ status: 400, body: { extendedPayload: { reason: 'GATEWAY_OFFLINE' } } }), {},
      'The Viessmann gateway is offline. Check that it has power and an internet connection.'],
    ['the quota', apiError({ status: 429 }), { retryAt }, 'Viessmann API limit reached, updates resume at 16:00.'],
    ['the quota while adding a device', apiError({ status: 429 }), { retryAt, pairing: true }, 'The Viessmann API limit has been reached. Try again after 16:00.'],
    ['the quota without a known reset', apiError({ status: 429 }), {}, null],
    ['any other error', apiError({ status: 500 }), { retryAt }, null],
  ])('%s', (_, error, options, expected) => {
    expect(apiStateMessage(homey, error, options)).toBe(expected);
  });
});

describe('locales', () => {
  test.each(LANGUAGES)('%s has every message, with the time placeholder where needed', (language) => {
    const locale = JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, `${language}.json`), 'utf8'));
    for (const key of KEYS) {
      const text = lookup(locale, key);
      expect([key, typeof text]).toEqual([key, 'string']);
      expect(text.trim().length).toBeGreaterThan(10);
      expect([key, text.includes('__time__')]).toEqual([key, key.endsWith('api_limit')]);
    }
  });
});

describe('formatDateTime', () => {
  test('a date and time in Homey\'s time zone, or in UTC saying so', () => {
    const time = Date.parse('2026-11-26T10:59:00Z');
    expect(formatDateTime({ clock: { getTimezone: () => 'Europe/Stockholm' } }, time)).toBe('26 Nov, 11:59');
    expect(formatDateTime({}, time)).toBe('26 Nov, 10:59 UTC');
    expect(timeZoneOf({
      clock: {
        getTimezone: () => {
          throw new Error('x');
        },
      },
    })).toBeUndefined();
  });

  test('month names in Homey\'s language; English for any other language', () => {
    const time = Date.parse('2026-11-26T10:59:00Z');
    const homey = (language) => ({ clock: { getTimezone: () => 'Europe/Stockholm' }, i18n: { getLanguage: () => language } });
    expect(formatDateTime(homey('en'), time)).toBe('26 Nov, 11:59');
    expect(formatDateTime(homey('de'), time)).toBe('26. Nov., 11:59');
    expect(formatDateTime(homey('nl'), time)).toBe('26 nov, 11:59');
    expect(formatDateTime(homey('fr'), time)).toBe('26 nov., 11:59');
    expect(formatDateTime(homey('sv'), time)).toBe('26 nov. 11:59');
    expect(formatDateTime(homey('pl'), time)).toBe('26 lis, 11:59');
    expect(formatDateTime(homey('it'), time)).toBe('26 Nov, 11:59');
    expect(formatDateTime({ i18n: { getLanguage: fail } }, time)).toBe('26 Nov, 10:59 UTC');
  });
});

describe('after a failed poll', () => {
  const homey = {};
  const UNREACHABLE = "Homey can't reach Viessmann. Check the internet connection and any DNS filter or ad blocker in your network.";
  const POLLS_FAILED = 'Getting data from Viessmann failed several times in a row. The app keeps trying.';
  const MINUTE = 60 * 1000;

  test('the next poll waits for Retry-After, and longer while access is refused or the gateway is offline', () => {
    expect(retryDelay(apiError({ status: 402 }))).toBe(60 * MINUTE);
    expect(retryDelay(apiError({ status: 502, body: { errorType: 'GATEWAY_OFFLINE' } }))).toBe(5 * MINUTE);
    expect(retryDelay(apiError({ status: 429, headers: headers('90') }))).toBe(90 * 1000);
    expect(retryDelay(apiError({ status: 502, headers: headers('600'), body: { errorType: 'GATEWAY_OFFLINE' } }))).toBe(10 * MINUTE);
    expect(retryDelay(apiError({ status: 500 }))).toBe(0);
    expect(retryDelay(new Error('socket hang up'))).toBe(0);
    // No least wait, which would still stand after the new login of Repair
    expect(retryDelay(apiError({ status: 403, body: clientNotOwnedBody() }))).toBe(0);
    expect(retryDelay(undefined)).toBe(0);
  });

  test('an error state is said at once; a rate limit only when the next poll is known to wait for its reset', () => {
    expect(pollErrorMessage(homey, apiError({ status: 402 }), 1)).toBe(translate(homey, 'errors.package_not_paid'));
    expect(pollErrorMessage(homey, apiError({ status: 502, body: { errorType: 'GATEWAY_OFFLINE' } }), 1)).toBe(translate(homey, 'errors.gateway_offline'));
    const nextPollAt = NOW + 90 * 1000;
    expect(pollErrorMessage(homey, apiError({ status: 429, headers: headers('90') }), 1, { nextPollAt }))
      .toBe(translate(homey, 'errors.api_limit', { time: formatClockTime(homey, nextPollAt) }));
    expect(pollErrorMessage(homey, apiError({ status: 429 }), 1, { nextPollAt })).toBeNull();
  });

  test('only a new login helps: the Repair message at once, in Homey\'s language', () => {
    expect(pollErrorMessage(homey, apiError({ status: 401 }), 1)).toBe(REPAIR_MESSAGE);
    expect(pollErrorMessage(homey, Object.assign(new Error('invalid_grant'), { authenticationFailed: true }), 1)).toBe(REPAIR_MESSAGE);
    // The English text is the one the log has
    expect(translate(undefined, 'errors.repair')).toBe(REPAIR_MESSAGE);
    for (const [language, words] of Object.entries({
      de: 'Reparieren', nl: 'Repareren', fr: 'Réparer', sv: 'Reparera', pl: 'Napraw',
    })) {
      // eslint-disable-next-line global-require, import/no-dynamic-require
      const texts = require(`../../locales/${language}.json`);
      const translated = { ...homey, __: (key) => key.split('.').reduce((node, part) => node?.[part], texts) };
      expect(pollErrorMessage(translated, apiError({ status: 401 }), 1)).toContain(words);
      expect(readErrorMessage(translated, apiError({ status: 401 }))).toContain(words);
    }
  });

  test('other errors are retried; the third in a row says what failed, without request URLs', () => {
    const serverError = apiError({ status: 500 });
    expect(pollErrorMessage(homey, serverError, 2)).toBeNull();
    expect(pollErrorMessage(homey, serverError, 3)).toBe(serverError.message);
    expect(pollErrorMessage(homey, new Error('request to https://api.example/installations/123 failed'), 3)).toBe(POLLS_FAILED);
  });

  test.each(NETWORK_ERRORS)('Viessmann cannot be reached (%s): polls are at most 5 minutes apart, and the third failure says what to check', (_, createError) => {
    const error = createError();
    expect(maxBackoff(error)).toBe(5 * MINUTE);
    expect(retryDelay(error)).toBe(0);
    expect(pollErrorMessage(homey, error, 1)).toBeNull();
    expect(pollErrorMessage(homey, error, 2)).toBeNull();
    expect(pollErrorMessage(homey, error, 3)).toBe(UNREACHABLE);
    expect(pollErrorMessage(homey, error, 40)).toBe(UNREACHABLE);
  });

  test.each(OTHER_FAILURES)('%s: the usual backoff, and the third failure says that getting data fails', (_, createError) => {
    const error = createError();
    expect(maxBackoff(error)).toBeUndefined();
    expect(pollErrorMessage(homey, error, 2)).toBeNull();
    expect(pollErrorMessage(homey, error, 3)).toBe(POLLS_FAILED);
  });

  test('errors Viessmann answered with keep the usual backoff', () => {
    for (const status of [400, 401, 402, 403, 404, 429, 500, 502, 503]) expect(maxBackoff(apiError({ status }))).toBeUndefined();
    expect(maxBackoff(tokenError({ status: 503 }))).toBeUndefined();
    expect(maxBackoff(Object.assign(new Error('Poll did not finish within 100 seconds'), { name: 'PollTimeoutError' }))).toBeUndefined();
    expect(maxBackoff(undefined)).toBeUndefined();
  });

  test('a network error never asks for Repair, whatever its text says', () => {
    const error = new FetchError('Viessmann request failed: proxy says 401 Unauthorized', 'system');
    expect(isAuthenticationFailure(error)).toBe(false);
    expect(pollErrorMessage(homey, error, 1)).toBeNull();
    expect(pollErrorMessage(homey, error, 3)).toBe(UNREACHABLE);
    expect(readErrorMessage(homey, error)).toBe(translate(homey, 'status.refresh_retry'));
    expect(repairError(homey, error)).toBe(error);
  });

  test.each(LANGUAGES)('%s: what to check when Viessmann cannot be reached, in one or two sentences', (language) => {
    const locale = JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, `${language}.json`), 'utf8'));
    const translated = { __: (key) => lookup(locale, key) };
    const message = pollErrorMessage(translated, dnsFailure(), 3);
    expect(message).toBe(locale.errors.unreachable);
    expect(message).toMatch(/Homey.*Viessmann.*DNS/);
    expect(message).not.toMatch(/https?:|\.com|api\.|ENOTFOUND/);
    expect(message.match(/\.(?:\s|$)/g)).toHaveLength(2);
    expect(pollErrorMessage(translated, new Error('socket hang up'), 3)).toBe(locale.errors.polls_failed);
  });
});

describe('the texts when the account does not own the Client ID', () => {
  const notOwned = apiError({ status: 403, body: clientNotOwnedBody() });
  const REPAIR = {
    en: 'Repair', de: 'Reparieren', nl: 'Repareren', fr: 'Réparer', sv: 'Reparera', pl: 'Napraw',
  };
  const homeyIn = (language) => {
    const locale = JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, `${language}.json`), 'utf8'));
    return { __: (key) => lookup(locale, key) };
  };

  test('every app language is checked', () => {
    expect(Object.keys(REPAIR).sort()).toEqual([...LANGUAGES].sort());
  });

  test.each(Object.entries(REPAIR))('%s: at the first failed poll, with Repair on the device and without it while pairing', (language, repair) => {
    const homey = homeyIn(language);
    const shown = pollErrorMessage(homey, notOwned, 1);
    const pairing = apiStateMessage(homey, notOwned, { pairing: true });
    expect(shown).toContain(repair);
    expect(pairing).not.toContain(repair);
    expect(pairing).not.toBe(shown);
    for (const text of [shown, pairing]) {
      expect(text).toContain('Client ID');
      // Our own text: no id, no status, nothing of the API's
      expect(text).not.toMatch(/[0-9_]|HTTP|FORBIDDEN|owner of client/);
      expect(text.length).toBeLessThan(280);
      if (language !== 'en') expect(text).not.toMatch(/Viessmann refuses/);
    }
    // The same text wherever else a failed read or write is shown
    expect(readErrorMessage(homey, notOwned)).toBe(shown);
    expect(repairError(homey, notOwned)).toMatchObject({
      message: shown, status: 403, authenticationFailed: true, cause: notOwned,
    });
  });
});

describe('readErrorMessage', () => {
  const homey = { clock: { getTimezone: () => 'Europe/Stockholm' } };

  test('says the error state, with the time updates resume when Viessmann gives it', () => {
    expect(readErrorMessage(homey, apiError({ status: 402 }))).toBe(translate(homey, 'errors.package_not_paid'));
    expect(readErrorMessage(homey, apiError({ status: 502, body: { errorType: 'GATEWAY_OFFLINE' } }))).toBe(translate(homey, 'errors.gateway_offline'));
    expect(readErrorMessage(homey, apiError({ status: 429, headers: headers('90') })))
      .toBe(translate(homey, 'errors.api_limit', { time: formatClockTime(homey, NOW + 90 * 1000) }));
  });

  test('says Repair when only a new login helps, and otherwise to try again, without technical details', () => {
    expect(readErrorMessage(homey, apiError({ status: 401 }))).toBe(REPAIR_MESSAGE);
    expect(readErrorMessage(homey, apiError({ status: 429 }))).toBe('Try again in a few minutes.');
    expect(readErrorMessage(homey, new Error('request to https://api.example/installations/123 failed'))).toBe('Try again in a few minutes.');
  });
});

describe('repairError', () => {
  const swedish = { __: (key) => lookup(sv, key) };

  test('an expired login becomes the Repair message in Homey\'s language, with its status and cause', () => {
    for (const error of [apiError({ status: 401 }), tokenError({ status: 400, body: { error: 'invalid_grant' } })]) {
      const shown = repairError(swedish, error);
      expect(shown.message).toBe(sv.errors.repair);
      expect(shown.message).not.toContain(REPAIR_MESSAGE);
      expect(shown).toMatchObject({ status: error.status, authenticationFailed: true, cause: error });
    }
    expect(repairError(undefined, apiError({ status: 401 })).message).toBe(REPAIR_MESSAGE);
  });

  test('any other error stays as it is', () => {
    const errors = [apiError({ status: 500 }), apiError({ status: 400 }), new Error('socket hang up'), tokenError({ status: 503 })];
    for (const error of errors) expect(repairError(swedish, error)).toBe(error);
  });
});
