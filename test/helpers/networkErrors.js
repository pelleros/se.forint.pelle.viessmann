'use strict';

// Failed requests to Viessmann without an HTTP answer, as lib/http.js reports them.

const { FetchError } = require('../../lib/http');

const failure = (code, reason) => new FetchError(`Viessmann request failed: ${reason}`, 'system', Object.assign(new TypeError('fetch failed'), {
  cause: Object.assign(new Error(reason), { code }),
}));

// The name of the API's (or the login's) server is not found, e.g. behind a DNS filter
const dnsFailure = () => failure('ENOTFOUND', 'getaddrinfo ENOTFOUND api.example');
const connectionRefused = () => failure('ECONNREFUSED', 'connect ECONNREFUSED 192.0.2.1:443');
const connectionReset = () => failure('ECONNRESET', 'read ECONNRESET');
const unreachable = () => failure('ENETUNREACH', 'connect ENETUNREACH 192.0.2.1:443');
const connectTimeout = () => failure('UND_ERR_CONNECT_TIMEOUT', 'Connect Timeout Error');

// The request may have reached Viessmann
const requestTimeout = () => new FetchError('Viessmann request timed out after 30000 ms', 'request-timeout');
const bodyTimeout = () => new FetchError('Viessmann response timed out after 30000 ms', 'body-timeout');
const invalidJson = () => new FetchError('Invalid JSON in the Viessmann response (HTTP 200)', 'invalid-json');

module.exports = {
  NETWORK_ERRORS: Object.entries({
    'the name is not found (DNS)': dnsFailure,
    'the connection is refused': connectionRefused,
    'the connection is reset': connectionReset,
    'the network is unreachable': unreachable,
    'the connection is never made': connectTimeout,
  }),
  OTHER_FAILURES: Object.entries({
    'the request times out': requestTimeout,
    'the answer never completes': bodyTimeout,
    'the answer is no JSON': invalidJson,
  }),
  dnsFailure,
  requestTimeout,
};
