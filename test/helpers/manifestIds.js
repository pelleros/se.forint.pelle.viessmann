'use strict';

// The IDs of an app manifest (app.json) that users' Homeys, Flows and Insights depend on: the
// custom capabilities with their types, each driver's class, pairing capabilities and settings
// (with their types and dropdown values), and each Flow card's arguments (name, type, device
// filter, dropdown values) and tokens (name, type). Pure; the same for a released manifest and
// the current one, so a frozen copy can be compared (releasedIds.test.js).

const valueIds = (values) => (values || []).map((value) => value.id);

/** @param {any[] | undefined} settings */
function settingsOf(settings) {
  /** @type {Record<string, any>} */
  const result = {};
  for (const setting of settings || []) {
    if (setting.type === 'group') Object.assign(result, settingsOf(setting.children));
    else result[setting.id] = { type: setting.type, values: valueIds(setting.values) };
  }
  return result;
}

/** @param {any} card */
const cardOf = (card) => ({
  args: (card.args || []).map((arg) => ({
    name: arg.name, type: arg.type, filter: arg.filter ?? null, values: valueIds(arg.values),
  })),
  tokens: (card.tokens || []).map((token) => ({ name: token.name, type: token.type })),
});

/**
 * @param {any} app the parsed app.json
 */
function manifestIds(app) {
  return {
    capabilities: Object.fromEntries(Object.entries(app.capabilities || {}).map(([id, capability]) => [id, capability.type])),
    drivers: Object.fromEntries((app.drivers || []).map((driver) => [driver.id, {
      class: driver.class, capabilities: driver.capabilities || [], settings: settingsOf(driver.settings),
    }])),
    flow: Object.fromEntries(['triggers', 'conditions', 'actions'].map((kind) => [kind,
      Object.fromEntries((app.flow?.[kind] || []).map((card) => [card.id, cardOf(card)]))])),
  };
}

module.exports = { manifestIds };
