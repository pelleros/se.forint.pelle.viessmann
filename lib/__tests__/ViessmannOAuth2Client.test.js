/* eslint-env jest */

'use strict';

jest.mock('homey-oauth2app', () => ({
  OAuth2Client: class {
    debug() {}
    log() {}
    error() {}
    save() {}
    async onRequestResponse() {
      throw new Error('Token refresh failed');
    }

    getToken() {
      return this._token;
    }
  },
  OAuth2Token: class {
    constructor(body) {
      Object.assign(this, body);
    }
  },
  OAuth2Error: class extends Error {},
}));
jest.mock('../http', () => ({ fetchWithTimeout: jest.fn() }));

const { OAuth2Client } = require('homey-oauth2app');
const { fetchWithTimeout: fetch } = require('../http');
const Client = require('../ViessmannOAuth2Client');
const { apiError } = require('../apiError');
const { POLL_TIMEOUT } = require('../DevicePoller');

let client;
beforeEach(() => {
  client = new Client();
  client._token = { access_token: 'old-access', refresh_token: 'old-refresh' };
  client.save = jest.fn();
  fetch.mockReset();
});

test.each([
  { ok: false, status: 401, json: async () => ({ error: 'invalid_grant' }) },
  { ok: true, json: async () => ({ error: 'invalid_grant' }) },
  { ok: true, json: async () => ({ access_token: '' }) },
  { ok: true, json: async () => ({ access_token: 'new', refresh_token: null }) },
  { ok: true, json: async () => null },
  {
    ok: true,
    json: async () => {
      throw new Error('malformed JSON');
    },
  },
])('failed refresh preserves credentials and does not save: %#', async (response) => {
  const previous = client._token;
  fetch.mockResolvedValue(response);
  await expect(client.onRefreshToken()).rejects.toThrow();
  expect(client._token).toBe(previous);
  expect(client.save).not.toHaveBeenCalled();
});

test.each([undefined, 'rotated-refresh'])('successful refresh retains or rotates refresh token: %s', async (refreshToken) => {
  const body = { access_token: 'new-access', expires_in: 3600 };
  if (refreshToken) body.refresh_token = refreshToken;
  fetch.mockResolvedValue({ ok: true, json: async () => body });
  await client.onRefreshToken();
  expect(client._token.access_token).toBe('new-access');
  expect(client._token.refresh_token).toBe(refreshToken || 'old-refresh');
  expect(client.save).toHaveBeenCalledTimes(1);
});

test('debug output redacts SDK headers, request bodies and token objects', () => {
  const debug = jest.spyOn(OAuth2Client.prototype, 'debug');
  client.debug('Authorization: Bearer unknown-token');
  client.debug('refresh_token=old-refresh&client_secret=hidden');
  client.debug({ access_token: 'old-access', nested: { refresh_token: 'old-refresh' } });
  const output = JSON.stringify(debug.mock.calls);
  for (const secret of ['unknown-token', 'old-access', 'old-refresh', 'hidden']) expect(output).not.toContain(secret);
  expect(output).toContain('[redacted]');
  debug.mockRestore();
});

test('API errors preserve HTTP status, error code, request ID and safe details', async () => {
  const error = await client.onHandleNotOK({
    status: 403,
    body: {
      message: 'Command not permitted', errorType: 'FORBIDDEN', viErrorId: 'synthetic-request',
    },
  });
  expect(error.status).toBe(403);
  expect(error.message).toContain('Command not permitted');
  expect(error.apiCode).toBe('FORBIDDEN');
  expect(error.requestId).toBe('synthetic-request');
});

test('rate limiting bypasses the generic SDK error and preserves status and Retry-After', async () => {
  const headers = { get: () => '600' };
  // The SDK then reads the body and calls onHandleNotOK, as for any other error
  await expect(client.onIsRateLimited({ status: 429, headers })).resolves.toBe(false);
  await expect(client.onHandleNotOK({ status: 429, headers, body: '' })).resolves.toMatchObject({ status: 429, retryAfterMs: 600000 });
});

test('Retry-After accepts HTTP dates and ignores malformed values', () => {
  jest.useFakeTimers().setSystemTime(new Date('2026-01-01T00:00:00Z'));
  expect(apiError({ status: 429, headers: { get: () => 'Thu, 01 Jan 2026 00:10:00 GMT' } }).retryAfterMs).toBe(600000);
  expect(apiError({ status: 429, headers: { get: () => 'invalid' } }).retryAfterMs).toBeUndefined();
  jest.useRealTimers();
});

test('a rejected request after refresh remains an HTTP 401 error', async () => {
  await expect(client.onRequestResponse({ response: { status: 401 }, didRefreshToken: true })).rejects.toMatchObject({ status: 401 });
});

test('a failing refresh keeps its own error instead of becoming a 401', async () => {
  const networkError = new Error('request to https://iam/token failed, reason: ETIMEDOUT');
  jest.spyOn(OAuth2Client.prototype, 'onRequestResponse').mockRejectedValueOnce(networkError);
  await expect(client.onRequestResponse({ response: { status: 401 }, didRefreshToken: false })).rejects.toBe(networkError);
  OAuth2Client.prototype.onRequestResponse.mockRestore();
});

describe('token refresh errors', () => {
  const refreshWith = async (response) => {
    fetch.mockResolvedValue(response);
    return client.onRefreshToken().catch((error) => error);
  };
  const reply = (status, body, statusText = '') => ({
    ok: false, status, statusText, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  });

  test.each([
    ['invalid_grant (HTTP 400)', reply(400, { error: 'invalid_grant', error_description: 'Invalid grant' }), 'invalid_grant: Invalid grant'],
    ['invalid_client (HTTP 400)', reply(400, { error: 'invalid_client', error_description: 'Unknown client' }), 'invalid_client: Unknown client'],
    ['HTTP 401', reply(401, { error: 'unauthorized_client' }), 'unauthorized_client'],
  ])('%s needs a new login, keeps the IdP description and the credentials', async (_, response, detail) => {
    const previous = client._token;
    const error = await refreshWith(response);

    expect(error.authenticationFailed).toBe(true);
    expect(error.message).toContain(detail);
    expect(error.message).toContain('open the device and choose Repair');
    expect(error.message).not.toContain('Invalid command');
    expect(client._token).toBe(previous);
    expect(client.save).not.toHaveBeenCalled();
  });

  test.each([
    ['HTTP 503 with an HTML page', reply(503, '<html>maintenance</html>', 'Service Unavailable'), 'HTTP 503 Service Unavailable'],
    ['HTTP 500 with JSON', reply(500, { error: 'server_error', error_description: 'Try later' }), 'server_error: Try later'],
    ['another 4xx', reply(400, { error: 'invalid_request' }), 'invalid_request'],
  ])('%s is temporary: no Repair prompt', async (_, response, detail) => {
    const error = await refreshWith(response);

    expect(error.authenticationFailed).toBe(false);
    expect(error.message).toContain(detail);
    expect(error.message).not.toMatch(/Repair|Invalid command/);
  });

  test('a network error or timeout is passed on unchanged (temporary)', async () => {
    const timeout = Object.assign(new Error('network timeout at: https://iam/token'), { type: 'request-timeout' });
    fetch.mockRejectedValue(timeout);
    await expect(client.onRefreshToken()).rejects.toBe(timeout);
    expect(timeout.authenticationFailed).toBeUndefined();
  });

  test('without a stored refresh token only a new login helps', async () => {
    client._token = { access_token: 'old-access' };
    const error = await client.onRefreshToken().catch((caught) => caught);
    expect(error.authenticationFailed).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('the Client ID check fails open', () => {
  const check = () => Client.checkClientId('0123456789abcdef', { redirectUri: 'https://callback.athom.com/oauth2/callback' });

  test('an answer whose body cannot be read is OK, not an error', async () => {
    fetch.mockResolvedValue({
      status: 401,
      text: async () => {
        throw new Error('body lost');
      },
    });
    await expect(check()).resolves.toBe('ok');
  });

  test('a request that fails is OK; a readable refusal still counts', async () => {
    fetch.mockRejectedValue(new Error('offline'));
    await expect(check()).resolves.toBe('ok');
    fetch.mockResolvedValue({ status: 401, text: async () => JSON.stringify({ error: 'invalid_request', error_description: 'Client not registered.' }) });
    await expect(check()).resolves.toBe('unknown_client');
  });
});

describe('a request for a whole gateway', () => {
  const ids = { installationId: 900001, gatewaySerial: '9999000000000001' };
  const path = '/features/installations/900001/gateways/9999000000000001/features?includeDevicesFeatures=true';

  test('asks for the features of its devices too, all or the ones named, without the disabled ones', async () => {
    client.get = jest.fn(async () => ({ data: [] }));
    await expect(client.getGatewayFeatures({ ...ids, filter: 'a,b' })).resolves.toEqual({ data: [] });
    await client.getGatewayFeatures(ids);
    expect(client.get.mock.calls).toEqual([[{ path: `${path}&filter=a,b&skipDisabled=true` }], [{ path: `${path}&skipDisabled=true` }]]);
  });

  test('a failure is passed on', async () => {
    const error = new Error('refused');
    client.get = jest.fn(async () => {
      throw error;
    });
    await expect(client.getGatewayFeatures(ids)).rejects.toBe(error);
  });

  test('two requests that take as long as they can fit in one poll', () => {
    expect(2 * Client.DEFAULT_TIMEOUT).toBeLessThan(POLL_TIMEOUT);
    expect(Client.DEFAULT_TIMEOUT).toBe(30 * 1000); // gatewayReader.test.js polls with it
  });
});
