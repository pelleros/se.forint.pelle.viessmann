'use strict';

// The CI workflow checks what the tests cannot: the committed app.json, which the tests and the app
// read, is the one the Homey CLI generates from .homeycompose/ and the driver compose files.

const fs = require('fs');
const path = require('path');

const CI = fs.readFileSync(path.join(__dirname, '../.github/workflows/ci.yml'), 'utf8');

test('CI fails when the committed app.json differs from the one validating generates', () => {
  const validate = CI.indexOf('app validate --level publish');
  const diff = CI.indexOf('git diff --exit-code app.json');
  expect(validate).toBeGreaterThan(-1);
  expect(diff).toBeGreaterThan(validate);
});
