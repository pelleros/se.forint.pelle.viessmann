'use strict';

// The CI workflow checks what the tests cannot: the committed app.json, which the tests and the app
// read, is the one the Homey CLI generates from .homeycompose/ and the driver compose files.

const fs = require('fs');
const path = require('path');

const CI = fs.readFileSync(path.join(__dirname, '../.github/workflows/ci.yml'), 'utf8');

test('the tests run with the whole history, so that the checks against released commits run', () => {
  const testJob = CI.slice(CI.indexOf('  test:'), CI.indexOf('- name: Test'));
  expect(testJob).toMatch(/actions\/checkout@[^\n]*\n\s+with:\n(\s+[a-z-]+: [^\n]+\n)*\s+fetch-depth: 0/);
});

test('CI fails when the committed app.json differs from the one validating generates', () => {
  const validate = CI.indexOf('app validate --level publish');
  const diff = CI.indexOf('git diff --exit-code app.json');
  expect(validate).toBeGreaterThan(-1);
  expect(diff).toBeGreaterThan(validate);
});
