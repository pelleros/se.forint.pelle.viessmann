/* eslint-env jest */

'use strict';

// The app, driver and capability icons are black drawings on a square canvas with a transparent
// background, which Homey tints; the driver icons use Homey's 960 × 960 canvas. Every capability
// icon exists and every icon in assets/ is used. Homey's mobile app fills every shape and ignores
// strokes, so the icons are filled outlines only: a line is a shape of its own, and the inside of
// a closed shape is a hole in the path.

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const CAPABILITIES_DIR = path.join(ROOT, '.homeycompose/capabilities');

// Folders and JSON files only, so that files such as macOS's .DS_Store don't count
const driverIds = fs.readdirSync(path.join(ROOT, 'drivers'), { withFileTypes: true })
  .filter((entry) => entry.isDirectory()).map((entry) => entry.name);
const capabilityIcons = fs.readdirSync(CAPABILITIES_DIR)
  .filter((file) => file.endsWith('.json'))
  .map((file) => JSON.parse(fs.readFileSync(path.join(CAPABILITIES_DIR, file), 'utf8')).icon)
  .filter(Boolean);
const assetIcons = fs.readdirSync(path.join(ROOT, 'assets')).filter((file) => file.endsWith('.svg'));
const driverIcons = driverIds.map((driver) => `drivers/${driver}/assets/icon.svg`);
const allIcons = [...assetIcons.map((file) => `assets/${file}`), ...driverIcons];

// Every SVG under assets/ and drivers/*/assets/, in subfolders too
const svgFilesIn = (dir) => (fs.existsSync(path.join(ROOT, dir)) ? fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }) : [])
  .flatMap((entry) => {
    const file = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return svgFilesIn(file);
    return entry.name.endsWith('.svg') ? [file] : [];
  });
const allSvgs = [
  ...svgFilesIn('assets'),
  ...driverIds.flatMap((driver) => svgFilesIn(`drivers/${driver}/assets`)),
];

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
  const colours = [...svg.matchAll(/fill="([^"]+)"/g)].map((match) => match[1].toLowerCase());
  expect(colours.filter((colour) => !['#000', '#000000', 'black'].includes(colour))).toEqual([]);
});

test('the SVG list covers every icon', () => {
  expect(allSvgs).toEqual(expect.arrayContaining(allIcons));
});

test.each(allSvgs)('%s has no stroke and no unfilled shape, which the mobile app would fill', (file) => {
  const svg = fs.readFileSync(path.join(ROOT, file), 'utf8');
  expect(svg).not.toMatch(/\bstroke(-[a-z]+)?\s*[=:]/);
  expect(svg).not.toMatch(/\bfill\s*[=:]\s*["']?none/);
});
