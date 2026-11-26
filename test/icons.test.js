/* eslint-env jest */

'use strict';

// The app, driver and capability icons are black drawings on a square canvas with a transparent
// background, which Homey tints; the driver icons use Homey's 960 × 960 canvas. Every capability
// icon exists and every icon in assets/ is used.

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const CAPABILITIES_DIR = path.join(ROOT, '.homeycompose/capabilities');

const capabilityIcons = fs.readdirSync(CAPABILITIES_DIR)
  .map((file) => JSON.parse(fs.readFileSync(path.join(CAPABILITIES_DIR, file), 'utf8')).icon)
  .filter(Boolean);
const assetIcons = fs.readdirSync(path.join(ROOT, 'assets')).filter((file) => file.endsWith('.svg'));
const driverIcons = fs.readdirSync(path.join(ROOT, 'drivers')).map((driver) => `drivers/${driver}/assets/icon.svg`);
const allIcons = [...assetIcons.map((file) => `assets/${file}`), ...driverIcons];

test('every capability icon exists', () => {
  const missing = capabilityIcons.filter((icon) => !fs.existsSync(path.join(ROOT, icon)));
  expect(missing).toEqual([]);
});

test('every icon in assets/ is the app icon or used by a capability', () => {
  const used = new Set(capabilityIcons.map((icon) => path.basename(icon)));
  expect(assetIcons.filter((file) => file !== 'icon.svg' && !used.has(file))).toEqual([]);
});

test.each(allIcons)('%s is a black drawing on a square canvas', (file) => {
  const svg = fs.readFileSync(path.join(ROOT, file), 'utf8');
  const [, width, height] = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(svg) || [];
  expect(Number(width)).toBeGreaterThan(0);
  expect(Number(width)).toBe(Number(height));
  if (file.startsWith('drivers/')) expect(Number(width)).toBe(960);
  // No embedded images, text or styles, and no colour but black
  expect(svg).not.toMatch(/<(image|text|style)\b/);
  const colours = [...svg.matchAll(/(?:fill|stroke)="([^"]+)"/g)].map((match) => match[1].toLowerCase());
  expect(colours.filter((colour) => !['#000', '#000000', 'black', 'none'].includes(colour))).toEqual([]);
});
