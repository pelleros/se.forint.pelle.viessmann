/* eslint-env jest */

'use strict';

// Runs ViessmannOAuth2Client on the real homey-oauth2app and the global fetch against a local
// HTTP server, so that request options and error handling are checked end to end.

const crypto = require('crypto');
const http = require('http');
const querystring = require('querystring');

jest.mock('homey', () => ({
  env: {}, manifest: { drivers: [] }, App: class {}, Driver: class {}, Device: class {}, SimpleClass: class {},
}), { virtual: true });

const { OAuth2Token } = jest.requireActual('homey-oauth2app');
const ViessmannOAuth2Client = require('../ViessmannOAuth2Client');
const {
  isAuthenticationFailure, apiErrorState, maxBackoff, API_STATES, NETWORK_MAX_BACKOFF,
} = require('../apiError');
const { isNetworkError } = require('../http');
const { clientNotOwnedBody, expectNoAccountIds } = require('../../test/helpers/clientNotOwned');

const TIMEOUT = 300;
const REQUEST = {
  installationId: 900001, gatewaySerial: '9999000000000001', deviceId: '0', filter: 'heating.sensors.temperature.outside',
};

let server;
let baseUrl;
let respond; // (req, res) => void, set per test; a handler that never ends the response hangs

class TestClient extends ViessmannOAuth2Client {

  static DEFAULT_TIMEOUT = TIMEOUT;

  static CLIENT_ID_CHECK_TIMEOUT = TIMEOUT;

}

function createClient() {
  const client = new TestClient({
    token: OAuth2Token,
    apiUrl: baseUrl,
    tokenUrl: TestClient.TOKEN_URL,
    authorizationUrl: `${baseUrl}/authorize`,
    redirectUrl: `${baseUrl}/callback`,
    scopes: [],
    clientId: 'test-client',
  });
  for (const event of ['log', 'error', 'debug']) client.on(event, () => {});
  client.save = jest.fn();
  client._clientId = 'test-client';
  client._token = new OAuth2Token({ access_token: 'old-access', refresh_token: 'old-refresh' });
  return client;
}

// A new server (and so a new origin and connection pool) for every test: afterEach destroys
// hanging connections, which a pooled connection of the next test must not run into
beforeEach(async () => {
  server = http.createServer((req, res) => respond(req, res));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  TestClient.TOKEN_URL = `${baseUrl}/token`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

describe('API requests time out', () => {
  test('when the server never answers', async () => {
    respond = () => {}; // e.g. a half-open connection
    const started = Date.now();

    await expect(createClient().getFeatures(REQUEST)).rejects.toMatchObject({ type: 'request-timeout' });
    expect(Date.now() - started).toBeLessThan(TIMEOUT + 2000);
  });

  test('when the response body never completes', async () => {
    respond = (req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.write('{"data": [');
    };

    await expect(createClient().getFeatures(REQUEST)).rejects.toMatchObject({ type: 'body-timeout' });
  });

  test('commands time out too', async () => {
    respond = () => {};

    await expect(createClient().executeCommand({
      ...REQUEST, feature: 'heating.dhw.temperature.main', command: 'setTargetTemperature', body: { temperature: 50 },
    })).rejects.toMatchObject({ type: 'request-timeout' });
  });

  test('a normal answer is unaffected', async () => {
    respond = (req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ feature: 'heating.sensors.temperature.outside' }] }));
    };

    await expect(createClient().getFeatures(REQUEST)).resolves.toEqual({ data: [{ feature: 'heating.sensors.temperature.outside' }] });
  });
});

test('an API whose name is not found is a network error, never a login problem', async () => {
  const reason = Object.assign(new Error('getaddrinfo ENOTFOUND api.example'), { code: 'ENOTFOUND' });
  const fetchSpy = jest.spyOn(globalThis, 'fetch').mockRejectedValue(Object.assign(new TypeError('fetch failed'), { cause: reason }));
  try {
    const error = await createClient().getFeatures(REQUEST).catch((caught) => caught);
    expect(error).toMatchObject({ type: 'system', code: 'ENOTFOUND' });
    expect(isNetworkError(error)).toBe(true);
    expect(isAuthenticationFailure(error)).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  } finally {
    fetchSpy.mockRestore();
  }
});

describe('an expired access token whose refresh fails', () => {
  const json = (status, body) => (req, res) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  // The API answers 401 until the request carries the refreshed token
  function serve(tokenEndpoint, { acceptNewToken = true } = {}) {
    respond = (req, res) => {
      if (req.url.startsWith('/token')) {
        tokenEndpoint(req, res);
        return;
      }
      const authorized = acceptNewToken && req.headers.authorization === 'Bearer new-access';
      json(authorized ? 200 : 401, authorized ? { data: [] } : { errorType: 'TOKEN_EXPIRED', message: 'Token expired' })(req, res);
    };
  }

  test('a refresh token the IdP rejects (invalid_grant) needs Repair and keeps the IdP description', async () => {
    serve(json(400, { error: 'invalid_grant', error_description: 'Invalid grant' }));
    const client = createClient();

    const error = await client.getFeatures(REQUEST).catch((caught) => caught);

    expect(isAuthenticationFailure(error)).toBe(true);
    expect(error.message).toContain('invalid_grant: Invalid grant');
    expect(error.message).toContain('open the device and choose Repair');
    expect(error.message).not.toContain('Invalid command');
    expect(client._token.refresh_token).toBe('old-refresh');
    expect(client.save).not.toHaveBeenCalled();
  });

  test.each([
    ['answers HTTP 503', (req, res) => {
      res.writeHead(503, { 'Content-Type': 'text/html' });
      res.end('<html>maintenance</html>');
    }],
    ['never answers', () => {}],
  ])('a token endpoint that %s is a temporary failure', async (_, tokenEndpoint) => {
    serve(tokenEndpoint);
    const client = createClient();

    const error = await client.getFeatures(REQUEST).catch((caught) => caught);

    expect(error).toBeInstanceOf(Error);
    expect(isAuthenticationFailure(error)).toBe(false);
    expect(error.message).not.toMatch(/Repair|Invalid command/);
    expect(client._token.refresh_token).toBe('old-refresh');
  });

  test('an unreachable token endpoint is a network error, after one call to the API', async () => {
    serve(json(500, {}));
    const answer = respond;
    const requests = [];
    respond = (req, res) => {
      requests.push(req.url);
      answer(req, res);
    };
    const closed = http.createServer();
    await new Promise((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const unreachable = `http://127.0.0.1:${closed.address().port}/token`;
    await new Promise((resolve) => closed.close(resolve));
    const tokenUrl = TestClient.TOKEN_URL;
    TestClient.TOKEN_URL = unreachable;
    try {
      const error = await createClient().getFeatures(REQUEST).catch((caught) => caught);
      expect(error).toMatchObject({ type: 'system', code: 'ECONNREFUSED' });
      expect(isNetworkError(error)).toBe(true);
      expect(maxBackoff(error)).toBe(NETWORK_MAX_BACKOFF);
      expect(isAuthenticationFailure(error)).toBe(false);
      // What every such poll costs of the daily quota (driver.quota.test.js counts the polls)
      expect(requests).toHaveLength(1);
    } finally {
      TestClient.TOKEN_URL = tokenUrl;
    }
  });

  test('a refreshed token that the API still rejects is an authentication failure (401)', async () => {
    serve(json(200, { access_token: 'new-access', refresh_token: 'new-refresh' }), { acceptNewToken: false });
    const client = createClient();

    const error = await client.getFeatures(REQUEST).catch((caught) => caught);

    expect(error.status).toBe(401);
    expect(isAuthenticationFailure(error)).toBe(true);
  });

  test('a successful refresh repeats the request with the new token', async () => {
    serve(json(200, { access_token: 'new-access', refresh_token: 'new-refresh' }));
    const client = createClient();

    await expect(client.getFeatures(REQUEST)).resolves.toEqual({ data: [] });
    expect(client._token.refresh_token).toBe('new-refresh');
    expect(client.save).toHaveBeenCalled();
  });

  test('a request made while the token is refreshed waits for the refresh and carries the new token', async () => {
    const tokenRequests = [];
    const sent = [];
    let tokenResponse;
    let tokenRequested;
    const refreshing = new Promise((resolve) => {
      tokenRequested = resolve;
    });
    respond = (req, res) => {
      if (req.url.startsWith('/token')) {
        // Held until the second request has been made
        tokenRequests.push(req.url);
        tokenResponse = res;
        tokenRequested();
        return;
      }
      sent.push(req.headers.authorization);
      const authorized = req.headers.authorization === 'Bearer new-access';
      json(authorized ? 200 : 401, authorized ? { data: [] } : { errorType: 'TOKEN_EXPIRED', message: 'Token expired' })(req, res);
    };
    const client = createClient();

    const first = client.getFeatures(REQUEST);
    await refreshing;
    const second = client.getFeatures(REQUEST);
    // eslint-disable-next-line homey-app/global-timers
    await new Promise((resolve) => setTimeout(resolve, 50));
    // The second request is not sent with the expired token
    expect(sent).toEqual(['Bearer old-access']);

    json(200, { access_token: 'new-access', refresh_token: 'new-refresh' })(null, tokenResponse);
    await expect(Promise.all([first, second])).resolves.toEqual([{ data: [] }, { data: [] }]);
    expect(tokenRequests).toHaveLength(1);
    expect(sent).toEqual(['Bearer old-access', 'Bearer new-access', 'Bearer new-access']);
  });
});

describe('a new login (Repair) while the token of the old one is refreshed', () => {
  const json = (status, body) => (res) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const REFRESHED = json(200, { access_token: 'refreshed-old-access', refresh_token: 'refreshed-old-refresh' });
  const newLogin = () => new OAuth2Token({ access_token: 'login-access', refresh_token: 'login-refresh' });

  // An API that accepts only the token of the new login (and what `accepted` adds), and a token
  // endpoint that holds its answer: `refreshing` resolves with it when the refresh has started
  function serve(accepted = []) {
    const sent = [];
    const refreshTokens = [];
    let started;
    const refreshing = new Promise((resolve) => {
      started = resolve;
    });
    respond = async (req, res) => {
      if (req.url.startsWith('/token')) {
        let body = '';
        for await (const chunk of req) body += chunk;
        refreshTokens.push(querystring.parse(body).refresh_token);
        started(res);
        return;
      }
      const { authorization } = req.headers;
      sent.push(authorization);
      const authorized = ['login-access', ...accepted].some((token) => authorization === `Bearer ${token}`);
      json(authorized ? 200 : 401, authorized ? { data: [] } : { errorType: 'TOKEN_EXPIRED', message: 'Token expired' })(res);
    };
    return { sent, refreshTokens, refreshing };
  }

  test.each([
    ['works', REFRESHED],
    ['is refused (invalid_grant)', json(400, { error: 'invalid_grant', error_description: 'Invalid grant' })],
    ['is refused (HTTP 401)', json(401, { error: 'invalid_client' })],
    ['fails for now (HTTP 503)', json(503, { error: 'server_error' })],
    ['gives no valid token', json(200, { expires_in: 3600 })],
    ['loses its connection', (res) => res.destroy()],
    ['is never answered', () => {}],
  ])('the refresh %s: the new token stays, and the reads that waited go on with it', async (_, answer) => {
    const { sent, refreshTokens, refreshing } = serve();
    const client = createClient();

    const first = client.getFeatures(REQUEST);
    const tokenResponse = await refreshing;
    const second = client.getFeatures(REQUEST);
    const token = newLogin();
    client.setToken({ token });
    const login = client.getLogin();
    answer(tokenResponse);

    await expect(Promise.all([first, second])).resolves.toEqual([{ data: [] }, { data: [] }]);
    expect(refreshTokens).toEqual(['old-refresh']);
    expect(sent).toEqual(['Bearer old-access', 'Bearer login-access', 'Bearer login-access']);
    expect(client.getToken()).toBe(token);
    expect(client.getLogin()).toBe(login);
    // Homey saves the token of the login when Repair is done
    expect(client.save).not.toHaveBeenCalled();
  });

  test('the new login refreshes its own token afterwards', async () => {
    const { refreshTokens, refreshing } = serve(['refreshed-login-access']);
    const client = createClient();
    const read = client.getFeatures(REQUEST);
    const tokenResponse = await refreshing;
    client.setToken({ token: new OAuth2Token({ access_token: 'login-access', refresh_token: 'login-refresh' }) });
    REFRESHED(tokenResponse);
    await read;

    const refreshed = client.refreshToken();
    const next = serve(['refreshed-login-access']);
    json(200, { access_token: 'refreshed-login-access' })(await next.refreshing);
    await refreshed;
    expect(refreshTokens).toEqual(['old-refresh']);
    expect(next.refreshTokens).toEqual(['login-refresh']);
    expect(client.getToken()).toMatchObject({ access_token: 'refreshed-login-access', refresh_token: 'login-refresh' });
    expect(client.save).toHaveBeenCalledTimes(1);
  });
});

describe('error states the user is told about', () => {
  // Bodies shaped like the API's, with made-up ids
  const PRIVATE = { clientId: 'client-id-123', userId: 'user-id-456' };
  const answer = (status, body, headers = {}) => {
    respond = (req, res) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
      res.end(JSON.stringify(body));
    };
  };
  const failure = () => createClient().getFeatures(REQUEST).catch((caught) => caught);

  test('HTTP 402 PACKAGE_NOT_PAID_FOR: a paid API package is required', async () => {
    answer(402, {
      viErrorId: 'synthetic-402', statusCode: 402, errorType: 'PACKAGE_NOT_PAID_FOR', message: 'User does not have access to the given feature.', extendedPayload: PRIVATE,
    });

    const error = await failure();

    expect(error).toMatchObject({ status: 402, apiCode: 'PACKAGE_NOT_PAID_FOR', requestId: 'synthetic-402' });
    expect(apiErrorState(error)).toBe(API_STATES.PACKAGE_NOT_PAID);
    expect(isAuthenticationFailure(error)).toBe(false);
    expect(error.message).toBe('Viessmann HTTP 402: Paid API package required — PACKAGE_NOT_PAID_FOR: User does not have access to the given feature.');
  });

  test('HTTP 429 without Retry-After: the quota reset time comes from the body', async () => {
    const limitReset = Date.now() + 3 * 60 * 60 * 1000;
    answer(429, {
      viErrorId: 'synthetic-429',
      statusCode: 429,
      errorType: 'RATE_LIMIT_EXCEEDED',
      message: 'API calls rate limit has been exceeded. Please wait until your limit will reset.',
      extendedPayload: {
        ...PRIVATE, name: 'ViCare day limit', requestCountLimit: 1450, limitReset,
      },
    });

    const error = await failure();

    expect(error.status).toBe(429);
    expect(apiErrorState(error)).toBe(API_STATES.RATE_LIMITED);
    expect(error.retryAfterMs).toBeGreaterThan(limitReset - Date.now() - 5000);
    expect(error.retryAfterMs).toBeLessThanOrEqual(limitReset - Date.now() + 1000);
    expect(error.message).not.toMatch(/client-id-123|user-id-456/);
    expect(error.message).not.toBe('Rate Limited');
  });

  test('HTTP 429 with Retry-After and no body keeps the Retry-After', async () => {
    respond = (req, res) => {
      res.writeHead(429, { 'Retry-After': '600' });
      res.end();
    };

    await expect(failure()).resolves.toMatchObject({ status: 429, retryAfterMs: 600000 });
  });

  test('DEVICE_COMMUNICATION_ERROR with reason GATEWAY_OFFLINE: the gateway is offline', async () => {
    answer(400, {
      viErrorId: 'synthetic-400', statusCode: 400, errorType: 'DEVICE_COMMUNICATION_ERROR', message: '', extendedPayload: { ...PRIVATE, reason: 'GATEWAY_OFFLINE' },
    });

    const error = await failure();

    expect(error).toMatchObject({ status: 400, apiCode: 'DEVICE_COMMUNICATION_ERROR', apiReason: 'GATEWAY_OFFLINE' });
    expect(apiErrorState(error)).toBe(API_STATES.GATEWAY_OFFLINE);
    expect(error.message).toContain('DEVICE_COMMUNICATION_ERROR (GATEWAY_OFFLINE)');
    expect(error.message).not.toMatch(/client-id-123|user-id-456/);
  });

  test('HTTP 403 "Only owner of client can use API": the account does not own the Client ID', async () => {
    answer(403, clientNotOwnedBody());

    const error = await failure();

    expect(error).toMatchObject({ status: 403, apiCode: 'FORBIDDEN', requestId: 'synthetic-403' });
    expect(apiErrorState(error)).toBe(API_STATES.CLIENT_NOT_OWNED);
    expect(isAuthenticationFailure(error)).toBe(false);
    expectNoAccountIds(error.message);
  });
});

describe('PKCE per login', () => {
  const S256 = (verifier) => crypto.createHash('sha256').update(verifier).digest('base64url');
  // The static challenge that versions up to 1.0.16 sent with every login
  const OLD_STATIC_CHALLENGE = '5M5nhkBfkWZCGfLZYcTL-l7esjPUN7PpZ4rq8k4cmys';

  // A token endpoint that records what it receives
  function idp(received, token = { access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 3600 }) {
    respond = (req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        if (req.url.startsWith('/token')) received.push(querystring.parse(body));
        const authorized = req.headers.authorization === 'Bearer new-access';
        res.writeHead(req.url.startsWith('/token') || authorized ? 200 : 401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(req.url.startsWith('/token') ? token : { data: [] }));
      });
    };
  }
  const challengeOf = (url) => new URL(url).searchParams;

  test('every login sends a new S256 challenge, and its code goes with that login\'s verifier', async () => {
    const received = [];
    idp(received);
    const client = createClient();
    const debug = jest.fn();
    client.removeAllListeners('debug');
    client.on('debug', debug);

    const logins = [];
    for (const code of ['code-1', 'code-2']) {
      const params = challengeOf(client.getAuthorizationUrl({ state: code }));
      await client.getTokenByCode({ code });
      logins.push({ params, sent: received[received.length - 1] });
    }

    for (const { params, sent } of logins) {
      expect(params.get('code_challenge_method')).toBe('S256');
      expect(params.get('client_id')).toBe('test-client');
      expect(params.get('code_challenge')).not.toBe(OLD_STATIC_CHALLENGE);
      expect(sent).toMatchObject({ grant_type: 'authorization_code', client_id: 'test-client' });
      expect(sent.code_verifier).toMatch(/^[A-Za-z0-9\-._~]{43,128}$/);
      expect(S256(sent.code_verifier)).toBe(params.get('code_challenge'));
    }
    expect(logins[0].params.get('code_challenge')).not.toBe(logins[1].params.get('code_challenge'));
    expect(logins[0].sent.code_verifier).not.toBe(logins[1].sent.code_verifier);
    expect(client.getToken().access_token).toBe('new-access');
    // The verifier is a secret of the login: never in the debug output
    const output = JSON.stringify(debug.mock.calls);
    for (const { sent } of logins) expect(output).not.toContain(sent.code_verifier);
  });

  test('a code verifier is used once: a second exchange needs a new login', async () => {
    const received = [];
    idp(received);
    const client = createClient();
    client.getAuthorizationUrl({ state: 's' });
    await client.getTokenByCode({ code: 'code-1' });

    await expect(client.getTokenByCode({ code: 'code-2' })).rejects.toThrow('no PKCE code verifier');
    expect(received).toHaveLength(1);
  });

  test('every login that works is another one (getLogin); a refreshed token keeps its login', async () => {
    idp([]);
    const client = createClient();
    const first = client.getLogin();
    expect(first).toEqual({});

    // The code is being exchanged: still the old login, up to the moment the new token is in place
    client.getAuthorizationUrl({ state: 's' });
    const setToken = jest.spyOn(client, 'setToken').mockImplementationOnce(function put(args) {
      expect(this.getLogin()).toBe(first);
      expect(this.getToken().access_token).toBe('old-access');
      return ViessmannOAuth2Client.prototype.setToken.call(this, args);
    });
    await client.getTokenByCode({ code: 'code-1' });
    expect(setToken).toHaveBeenCalledTimes(1);
    const second = client.getLogin();
    expect(second).not.toBe(first);
    // It says nothing about the token
    expect(second).toEqual({});

    client._token = new OAuth2Token({ access_token: 'expired-access', refresh_token: 'stored-refresh' });
    await client.getFeatures(REQUEST);
    expect(client.getToken().access_token).toBe('new-access');
    expect(client.getLogin()).toBe(second);

    // A login that fails leaves the old one
    await expect(client.getTokenByCode({ code: 'code-2' })).rejects.toThrow('no PKCE code verifier');
    expect(client.getLogin()).toBe(second);
  });

  test('a login that works remembers its Client ID; a failed one does not', async () => {
    const settings = new Map([['clientId', 'wrong-client']]);
    const homey = { settings: { get: (key) => settings.get(key), set: jest.fn((key, value) => settings.set(key, value)) } };

    // The IdP refuses an unknown client: nothing is remembered
    respond = (req, res) => {
      req.resume();
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'invalid_client' }));
    };
    const failing = createClient();
    failing.homey = homey;
    failing.getAuthorizationUrl({ state: 's' });
    await expect(failing.getTokenByCode({ code: 'code-1' })).rejects.toThrow();
    expect(settings.has('verifiedClientId')).toBe(false);

    // Corrected in the pairing view: the next login reads it, works and remembers it
    settings.set('clientId', 'right-client');
    idp([]);
    const client = createClient();
    client.homey = homey;
    client.getAuthorizationUrl({ state: 's' });
    await client.getTokenByCode({ code: 'code-2' });
    expect(settings.get('verifiedClientId')).toBe('right-client');
    // Written once, not again for every login with the same Client ID
    client.getAuthorizationUrl({ state: 's' });
    await client.getTokenByCode({ code: 'code-3' });
    expect(homey.settings.set).toHaveBeenCalledTimes(1);
  });

  test('a session from before this version refreshes its token and keeps working', async () => {
    const received = [];
    idp(received);
    // Stored by an earlier version: a token, no code verifier
    const client = createClient();
    client._token = new OAuth2Token({ access_token: 'expired-access', refresh_token: 'stored-refresh' });

    await expect(client.getFeatures(REQUEST)).resolves.toEqual({ data: [] });
    expect(received).toEqual([{ client_id: 'test-client', grant_type: 'refresh_token', refresh_token: 'stored-refresh' }]);
    expect(client.getToken()).toMatchObject({ access_token: 'new-access', refresh_token: 'new-refresh' });
    expect(client.save).toHaveBeenCalled();
  });
});

describe('checking a Client ID before the login', () => {
  const REDIRECT_URI = 'https://callback.athom.com/oauth2/callback';
  const check = (clientId, authorizationUrl = `${baseUrl}/authorize`) => TestClient.checkClientId(clientId, { redirectUri: REDIRECT_URI, authorizationUrl });

  // Viessmann's authorization endpoint, answering every request the same; returns the request URLs
  function authorize(status, body, headers = { 'Content-Type': 'application/json' }) {
    const requests = [];
    respond = (req, res) => {
      requests.push(req.url);
      res.writeHead(status, headers);
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    return requests;
  }

  test('an unknown Client ID: Viessmann answers 401 "Client not registered", asked like a real login', async () => {
    const requests = authorize(401, { error: 'invalid_request', error_description: 'Client not registered.' });
    await expect(check('HomeyClient')).resolves.toBe('unknown_client');
    expect(requests).toHaveLength(1);
    const params = new URL(requests[0], baseUrl).searchParams;
    expect(Object.fromEntries(params)).toMatchObject({
      client_id: 'HomeyClient', redirect_uri: REDIRECT_URI, response_type: 'code', scope: 'IoT User offline_access', code_challenge_method: 'S256',
    });
    expect(params.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // invalid_client is the standard error for the same
    authorize(401, { error: 'invalid_client' });
    await expect(check('HomeyClient')).resolves.toBe('unknown_client');
  });

  test('a client without the redirect URI: an error that names it', async () => {
    authorize(400, { error: 'invalid_request', error_description: 'Invalid redirection URI.' });
    await expect(check('0123456789abcdef')).resolves.toBe('redirect_uri');
  });

  test.each([
    ['a redirect (to the login page), which is not followed', 302, '', { Location: '/login' }],
    ['the login page', 200, '<html><body>Login</body></html>', { 'Content-Type': 'text/html' }],
    ['another error', 400, { error: 'invalid_scope', error_description: 'Unknown scope.' }, undefined],
    ['an error page that is no JSON', 401, '<html>Unauthorized</html>', { 'Content-Type': 'text/html' }],
    ['a server error, even one that names the client', 500, { error: 'server_error', error_description: 'Client not registered.' }, undefined],
  ])('anything else is OK: %s', async (name, status, body, headers) => {
    const requests = authorize(status, body, headers);
    await expect(check('0123456789abcdef')).resolves.toBe('ok');
    expect(requests).toHaveLength(1);
  });

  test('no answer in time, or no connection: OK', async () => {
    respond = () => {}; // never answers
    await expect(check('0123456789abcdef')).resolves.toBe('ok');
    await expect(check('0123456789abcdef', 'http://127.0.0.1:1/authorize')).resolves.toBe('ok');
  });
});

describe('the log', () => {
  test('debug output masks the Client ID, installation ids and gateway serials', async () => {
    respond = (req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"data":[]}');
    };
    const client = createClient();
    client._clientId = 'client-abcdef123456';
    const debug = jest.fn();
    client.removeAllListeners('debug');
    client.on('debug', debug);

    await client.getFeatures(REQUEST);
    client.debug('client_id=client-abcdef123456');

    const output = JSON.stringify(debug.mock.calls);
    expect(output).toContain('/installations/…001/gateways/…001/devices/0/');
    for (const id of ['900001', '9999000000000001', 'client-abcdef123456', 'old-access']) expect(output).not.toContain(id);
  });
});
