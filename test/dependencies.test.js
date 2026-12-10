'use strict';

// What ships has to be what was tested: homey-oauth2app is pinned to an exact version, because
// lib/ViessmannOAuth2Client.js overrides its private _executeRequest and drivers/vicare/
// clientListeners.js relies on how it adds listeners; and publishing runs CI's checks on a clean
// install first, since the Homey CLI packs the local node_modules.

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (file) => JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));
// Review lib/ViessmannOAuth2Client.js and drivers/vicare/clientListeners.js against a new version
// before changing this
const OAUTH2APP_VERSION = '3.7.2';

test('homey-oauth2app is pinned to the reviewed version, in package.json, the lockfile and node_modules', () => {
  expect(read('package.json').dependencies['homey-oauth2app']).toBe(OAUTH2APP_VERSION);
  const lock = read('package-lock.json');
  expect(lock.packages[''].dependencies['homey-oauth2app']).toBe(OAUTH2APP_VERSION);
  expect(lock.packages['node_modules/homey-oauth2app'].version).toBe(OAUTH2APP_VERSION);
  // eslint-disable-next-line global-require
  expect(require('homey-oauth2app/package.json').version).toBe(OAUTH2APP_VERSION);
});

test('publishing runs the checks CI runs on a clean install, and the package check, first', () => {
  const { scripts } = read('package.json');
  expect(scripts['homey:publish']).toMatch(/^npm run homey:check && homey app publish$/);
  const steps = scripts['homey:check'].split(' && ');
  expect(steps).toEqual([
    'npm ci --ignore-scripts', 'npm run lint', 'npm run typecheck', 'npm run test:coverage', 'npm run homey:validate',
    'homey app build', 'node scripts/checkPackage.js',
  ]);
});

test('local troubleshooting data is never packaged', () => {
  const ignored = fs.readFileSync(path.join(ROOT, '.homeyignore'), 'utf8').split('\n').map((line) => line.trim());
  expect(ignored).toEqual(expect.arrayContaining(['/troubleshooting/', '/documentation/']));
});
