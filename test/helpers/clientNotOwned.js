'use strict';

// Viessmann's answer when the account signed in is not the one that owns the Client ID, shaped like
// the API's, with made-up ids that must never reach the user, the log or a report.

const USER_ID = '01234567-89ab-4cde-8f01-23456789abcd';
const CLIENT_ID = 'aaaabbbbccccddddeeeeffff00001111';

const MESSAGE = `user ${USER_ID} is not allowed to use client ${CLIENT_ID}. Only owner of client can use API.`;

/**
 * The answer's body, with another text when given.
 * @param {string} [message]
 */
const clientNotOwnedBody = (message = MESSAGE) => ({
  viErrorId: 'synthetic-403', statusCode: 403, errorType: 'FORBIDDEN', message, extendedPayload: { userId: USER_ID, clientId: CLIENT_ID },
});

/**
 * Fails when a text, or anything in a value, holds one of the ids.
 * @param {unknown} value
 */
function expectNoAccountIds(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  for (const id of [USER_ID, CLIENT_ID]) expect(text).not.toContain(id);
}

module.exports = {
  USER_ID, CLIENT_ID, clientNotOwnedBody, expectNoAccountIds,
};
