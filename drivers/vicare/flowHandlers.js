/*
 *
 *  Copyright (C) 2024 Per Rosengren
 *  This file is part of se.forint.pelle.viessmann project.
 *
 *  se.forint.pelle.viessmann project is free software: you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation, either version 3 of the License, or
 *  (at your option) any later version.
 *
 *  se.forint.pelle.viessmann project is distributed in the hope that it will be useful,
 *  but WITHOUT ANY WARRANTY; without even the implied warranty of
 *  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 *  GNU General Public License for more details.
 *
 *  You should have received a copy of the GNU General Public License
 *  along with se.forint.pelle.viessmann project.  If not, see <http://www.gnu.org/licenses/>.
 *
 */

// @ts-check

'use strict';

// How the Flow cards in flowCards.js run. Cards without a `kind` read or write their capability
// directly (registerFlowCards). Cards with a kind run from one table per card group, keyed by
// kind, so a new card type is one entry here and its mapping in flowCards.js:
//
//   CONDITIONS  answer from the card's arguments; capability conditions use knownValue, which
//               fails while the value is unknown (null) instead of answering "no". The generic
//               condition reads any numeric feature like the read cards (featureCards.js).
//   TRIGGERS    for a capability change from a known value to a known value: the card's tokens,
//               or null to not fire. Fired from device.setCapabilityValueIfPossible; the first
//               value after pairing, after a start or after a gap (value cleared) is no change.
//   ACTIONS     run with the card's arguments (the device in args.device); what they return
//               becomes the card's tokens.
//   AUTOCOMPLETE  the choices of an autocomplete argument, for conditions and actions. Without
//               an `arg`, the card's mapping names it (`argument`).
//
// Every handler also gets the card's mapping (flowCards.js), for kinds that several cards share.
// The extra devices' drivers register their own cards with the same tables (extraDriver.js).
//
// An action refused by a limit on writes (writeLimits.js, writeQuota.js) also tells the user in a
// notification (withRefusalNotice), at most once an hour per device and limit: a card's error only
// shows in the Flow's history. So does a write of several commands that a limit stopped after its
// first step (commands.js, command_partly_done with the refusal as its cause). The card still
// fails with the error.

const heatingCurve = require('./heatingCurve');
const { boostsOf } = require('./boost');
const featureCards = require('./featureCards');
const { userError } = require('./userErrors');
const { featureMapper } = require('./featureMapper');
const holiday = require('./holiday');
const { runHygiene } = require('./hygiene');

/** @typedef {import('./flowCards').FlowCardMapping} FlowCardMapping */
/** @typedef {Record<string, any> & { device: any }} CardArgs */

// The errors of the limits on writes: the device's hourly limits for Flow cards (writeLimits.js)
// and the account's limits on bursts and on the calls the day's updates need (writeQuota.js)
const LIMIT_REFUSALS = Object.freeze(['rate_limited', 'write_burst', 'write_quota_reserved']);
const REFUSAL_NOTICE_INTERVAL = 60 * 60 * 1000;

/**
 * The limit that refused a write: the error's own code, or that of its cause (a write of several
 * commands that the limit stopped after its first step, commands.js); undefined for other errors.
 * @param {unknown} error
 * @returns {string | undefined}
 */
function refusalCode(error) {
  const { code, cause } = /** @type {any} */ (error) || {};
  return [code, cause?.code].find((candidate) => LIMIT_REFUSALS.includes(candidate));
}

/**
 * Tells the user in a notification, with the device's name first, that a limit refused a write
 * from a Flow card: the error's own text, at most once per REFUSAL_NOTICE_INTERVAL per device and
 * kind of refusal (kept in memory). Other errors tell nothing. Never throws.
 * @param {any} device
 * @param {unknown} error
 * @param {number} [now]
 */
async function noticeRefusal(device, error, now = Date.now()) {
  const code = refusalCode(error);
  if (!device || !code) return;
  if (!(device._refusalNotices instanceof Map)) device._refusalNotices = new Map();
  const last = device._refusalNotices.get(code);
  if (last !== undefined && now - last < REFUSAL_NOTICE_INTERVAL) return;
  device._refusalNotices.set(code, now);
  try {
    let name = 'Viessmann';
    try {
      name = device.getName?.() || name;
    } catch (nameError) {
      // the default name
    }
    await device.homey?.notifications?.createNotification?.({ excerpt: `${name}: ${/** @type {Error} */ (error).message}` });
  } catch (notifyError) {
    device.error?.('Could not send a notification:', notifyError);
  }
}

/**
 * Runs an action card's write; a refusal by a limit is also told in a notification
 * (noticeRefusal), and the card fails with the error as before.
 * @template T
 * @param {any} device
 * @param {() => Promise<T>} run
 * @returns {Promise<T>}
 */
async function withRefusalNotice(device, run) {
  try {
    return await run();
  } catch (error) {
    await noticeRefusal(device, error);
    throw error;
  }
}

/**
 * The card's capability value; throws a translated error while it is unknown.
 * @param {any} device
 * @param {FlowCardMapping} mapping
 * @returns {any}
 */
function knownValue(device, mapping) {
  const value = device.getCapabilityValue(/** @type {string} */ (mapping.capability));
  if (value === null || value === undefined) throw userError(device, 'value_unknown');
  return value;
}

/**
 * The id chosen in the card's `argument`, an autocomplete of the device's values; throws a
 * translated error when nothing from the list was chosen.
 * @param {CardArgs} args
 * @param {FlowCardMapping} mapping
 * @returns {string}
 */
function chosenId(args, mapping) {
  const id = args[/** @type {string} */ (mapping.argument)]?.id;
  if (typeof id !== 'string') throw userError(args.device, 'choose_from_list');
  return id;
}

/**
 * The answer of an above/below card.
 * @param {number} value
 * @param {string} comparison 'above' or 'below'
 * @param {number} limit
 * @returns {boolean}
 */
function compareNumber(value, comparison, limit) {
  return comparison === 'below' ? value < limit : value > limit;
}

// The only choice of an action whose device has no value it can be set to (choosable)
const NOTHING_TO_CHOOSE = 'none';

/**
 * The user's text for that choice: why the device has no value it can be set to now (the derived
 * capability's `noChoice`), or that an entry must be chosen once it has some again.
 * @param {any} device
 * @param {string} capabilityName
 * @returns {Error & { code: string }}
 */
function nothingToChoose(device, capabilityName) {
  const derived = featureMapper.derivedByName(capabilityName);
  const context = device.deviceContext();
  if (derived?.choices && derived.choices(context).length > 0) return userError(device, 'choose_from_list');
  return userError(device, derived?.noChoice?.(context) ?? 'no_program_to_choose');
}

/**
 * The values of the card's capability on the device (an enum, such as its operating modes) as
 * autocomplete choices, titled in Homey's language and filtered by what the user typed. With
 * `choosable` (an action), only the values the device can be set to now (a derived capability's
 * `choices`); when there are none, one entry that says why.
 * @param {any} device
 * @param {string} capabilityName
 * @param {string} query
 * @param {{ choosable?: boolean }} [options]
 * @returns {{ id: string, name: string }[]}
 */
function capabilityChoices(device, capabilityName, query, { choosable = false } = {}) {
  let values = [];
  try {
    values = device.getCapabilityOptions(capabilityName)?.values || [];
  } catch (error) {
    // no device, or it does not have the capability (any more): no choices
  }
  const derived = choosable ? featureMapper.derivedByName(capabilityName) : undefined;
  if (derived?.choices && device && values.length > 0) {
    const allowed = derived.choices(device.deviceContext());
    values = values.filter((/** @type {{ id: string }} */ value) => allowed.includes(value.id));
    if (values.length === 0) return [{ id: NOTHING_TO_CHOOSE, name: nothingToChoose(device, capabilityName).message }];
  }
  const language = device?.homeyLanguage?.() || 'en';
  const search = String(query || '').toLowerCase();
  return values
    .map((/** @type {{ id: string, title?: Record<string, string> }} */ value) => ({
      id: value.id, name: value.title?.[language] || value.title?.en || value.id,
    }))
    .filter((/** @type {{ id: string, name: string }} */ choice) => choice.name.toLowerCase().includes(search)
      || choice.id.toLowerCase().includes(search));
}

/** @type {Record<string, (args: CardArgs, mapping: FlowCardMapping) => boolean | Promise<boolean>>} */
const CONDITIONS = {
  isOn: (args, mapping) => knownValue(args.device, mapping) === true,
  // The value is the card's `argument` (a dropdown of the capability's values)
  equals: (args, mapping) => knownValue(args.device, mapping) === args[/** @type {string} */ (mapping.argument)],
  // The value is the one chosen in the card's `argument` (an autocomplete of the device's values)
  chooseValue: (args, mapping) => knownValue(args.device, mapping) === chosenId(args, mapping),
  // Above or below the number in the card's `argument` (`temperature` on the temperature cards)
  compare: (args, mapping) => compareNumber(knownValue(args.device, mapping), args.comparison,
    Number(args[mapping.argument || 'temperature'])),
  // Any numeric feature of the device (featureCards.js), for standard Flows
  async compareFeature(args) {
    const { number } = await featureCards.readNumber(args.device, args.feature);
    return compareNumber(number, args.comparison, Number(args.value));
  },
};

/**
 * The title of an enum capability's value in Homey's language: from the device's options of the
 * capability, else from the capability's definition in the app's manifest; the value itself when
 * neither has it, and empty for no value.
 * @param {any} device
 * @param {string} capabilityName
 * @param {any} value
 * @returns {string}
 */
function valueTitle(device, capabilityName, value) {
  if (value === null || value === undefined) return '';
  let values;
  try {
    values = device.getCapabilityOptions(capabilityName)?.values;
  } catch (error) {
    // no options
  }
  if (!Array.isArray(values) || values.length === 0) values = device.homey?.manifest?.capabilities?.[capabilityName.split('.')[0]]?.values;
  const entry = Array.isArray(values) ? values.find((/** @type {{ id: string }} */ candidate) => candidate.id === value) : undefined;
  const language = device.homeyLanguage?.() || 'en';
  return entry?.title?.[language] || entry?.title?.en || String(value);
}

/** @type {Record<string, (value: any, previous: any, mapping: FlowCardMapping, device: any) => Record<string, any> | null>} */
const TRIGGERS = {
  turnedOn: (value) => (value === true ? {} : null),
  turnedOff: (value) => (value === false ? {} : null),
  changed: (value) => ({ temperature: value }),
  // The new value as the card's `token`, and its title in Homey's language as its `titleToken`
  valueChanged: (value, previous, mapping, device) => ({
    [/** @type {string} */ (mapping.token)]: value,
    ...(mapping.titleToken ? { [mapping.titleToken]: valueTitle(device, /** @type {string} */ (mapping.capability), value) } : {}),
  }),
};

/** @type {Record<string, (args: CardArgs, mapping: FlowCardMapping) => Promise<any>>} */
const ACTIONS = {
  setCurveShift: async (args) => {
    await heatingCurve.writeCurve(args.device, { shift: Number(args.shift) });
  },
  adjustCurveShift: async (args) => {
    await heatingCurve.adjustShift(args.device, Number(args.change));
  },
  setCurveSlope: async (args) => {
    await heatingCurve.writeCurve(args.device, { slope: Number(args.slope) });
  },
  boostHotWater: (args) => boostsOf(args.device).boostHotWater(Number(args.temperature), Number(args.minutes)),
  boostCurveShift: (args) => boostsOf(args.device).boostCurveShift(Number(args.change), Number(args.minutes)),
  boostHotWaterCharge: (args) => boostsOf(args.device).boostHotWaterCharge(Number(args.minutes)),
  heatHotWaterOnce: (args) => boostsOf(args.device).heatHotWaterOnce(Number(args.temperature)),
  // The mode chosen in the card's `argument` (an autocomplete of the device's own modes)
  boostOperatingMode: async (args, mapping) => boostsOf(args.device).boostOperatingMode(chosenId(args, mapping), Number(args.minutes)),
  endBoosts: (args) => boostsOf(args.device).endAll(),
  readNumber: (args) => featureCards.readNumber(args.device, args.feature),
  readText: (args) => featureCards.readText(args.device, args.feature),
  runCommand: (args) => featureCards.runCommand(args.device, args.command, args.parameters),
  // Writes the capability value chosen in the card's `argument` (an autocomplete of the device's values)
  chooseValue: async (args, mapping) => {
    const id = chosenId(args, mapping);
    if (mapping.choosable && id === NOTHING_TO_CHOOSE) throw nothingToChoose(args.device, /** @type {string} */ (mapping.capability));
    await args.device.writeCapability(mapping.capability, id);
  },
  startHoliday: (args) => holiday.startHoliday(args.device, args.start, args.end),
  endHoliday: (args) => holiday.endHoliday(args.device),
  runHygiene: (args) => runHygiene(args.device),
};

/**
 * @type {Record<string, { arg?: string,
 *   choices: (device: any, query: string, mapping: FlowCardMapping) => Promise<any[]> | any[] }>}
 */
const AUTOCOMPLETE = {
  compareFeature: { arg: 'feature', choices: (device, query) => featureCards.valueChoices(device, query, { numbers: true }) },
  readNumber: { arg: 'feature', choices: (device, query) => featureCards.valueChoices(device, query, { numbers: true }) },
  readText: { arg: 'feature', choices: (device, query) => featureCards.valueChoices(device, query) },
  runCommand: { arg: 'command', choices: (device, query) => featureCards.commandChoices(device, query) },
  chooseValue: {
    choices: (device, query, mapping) => capabilityChoices(device, /** @type {string} */ (mapping.capability), query, { choosable: mapping.choosable }),
  },
  boostOperatingMode: {
    choices: (device, query, mapping) => capabilityChoices(device, /** @type {string} */ (mapping.capability), query),
  },
};

/**
 * The handler of a kind from one of the tables; throws for a kind it does not have.
 * @template T
 * @param {Record<string, T>} table
 * @param {FlowCardMapping} mapping
 * @returns {T}
 */
function handlerFor(table, mapping) {
  const handler = table[/** @type {string} */ (mapping.kind)];
  if (!handler) throw new Error(`Unknown Flow card kind: ${mapping.kind} (${mapping.id})`);
  return handler;
}

/**
 * The answer of a condition card with a kind.
 * @param {CardArgs} args
 * @param {FlowCardMapping} mapping
 * @returns {boolean | Promise<boolean>}
 */
function checkCondition(args, mapping) {
  return handlerFor(CONDITIONS, mapping)(args, mapping);
}

/**
 * Runs an action card with a kind; returns the card's tokens, if it has any.
 * @param {CardArgs} args
 * @param {FlowCardMapping} mapping
 * @returns {Promise<any>}
 */
async function runAction(args, mapping) {
  return handlerFor(ACTIONS, mapping)(args, mapping);
}

/**
 * The trigger cards with a kind, per capability: what fireValueTriggers fires, from the driver's
 * getValueTriggers.
 * @param {{ flow: { getDeviceTriggerCard: (id: string) => any } }} homey
 * @param {FlowCardMapping[]} triggers
 * @returns {Map<string, { card: any, mapping: FlowCardMapping }[]>}
 */
function valueTriggerCards(homey, triggers) {
  /** @type {Map<string, { card: any, mapping: FlowCardMapping }[]>} */
  const cards = new Map();
  for (const mapping of triggers.filter((trigger) => trigger.kind && !trigger.event)) {
    const { capability = '' } = mapping;
    cards.set(capability, [...(cards.get(capability) || []), { card: homey.flow.getDeviceTriggerCard(mapping.id), mapping }]);
  }
  return cards;
}

/**
 * Fires the trigger cards with a kind for a capability whose value changed from `previous` to
 * `value` (both as the capability shows them). A failing card is logged; the others still run.
 * @param {any} device
 * @param {string} capabilityName
 * @param {any} value
 * @param {any} previous
 */
async function fireValueTriggers(device, capabilityName, value, previous) {
  if (previous === null || previous === undefined || value === null || value === undefined) return;
  /** @type {{ card: { trigger: Function }, mapping: FlowCardMapping }[]} */
  const triggers = device.driver?.getValueTriggers?.(capabilityName) || [];
  for (const { card, mapping } of triggers) {
    try {
      const tokens = handlerFor(TRIGGERS, mapping)(value, previous, mapping, device);
      if (tokens) await card.trigger(device, tokens, {});
    } catch (error) {
      device.error(`Could not run the trigger ${mapping.id}:`, error);
    }
  }
}

/**
 * Registers the autocomplete of a card whose kind has one.
 * @param {{ registerArgumentAutocompleteListener: Function }} card
 * @param {FlowCardMapping} mapping
 */
function registerAutocomplete(card, mapping) {
  const autocomplete = AUTOCOMPLETE[/** @type {string} */ (mapping.kind)];
  if (!autocomplete) return;
  card.registerArgumentAutocompleteListener(autocomplete.arg ?? mapping.argument,
    async (/** @type {string} */ query, /** @type {CardArgs} */ args) => autocomplete.choices(args.device, query, mapping));
}

/**
 * Registers the run listeners of the condition and action cards without a kind: a condition
 * answers whether its capability is on (no while it is unknown), an action writes its first
 * argument to its capability
 * (device.writeCapability: the feature path the device has, or a derived capability's commands).
 * A card that cannot be registered is logged; the others still work.
 * @param {{ homey: any, log: (...args: any[]) => void, error: (...args: any[]) => void }} driver
 * @param {{ conditions: FlowCardMapping[], actions: FlowCardMapping[] }} cards
 */
function registerPlainFlowCards(driver, { conditions, actions }) {
  for (const condition of conditions.filter((mapping) => !mapping.kind)) {
    driver.log(`Registering condition: ${condition.id}`);
    try {
      const card = driver.homey.flow.getConditionCard(condition.id);
      card.registerRunListener(async (/** @type {CardArgs} */ args) => args.device.getCapabilityValue(condition.capability) === true);
    } catch (error) {
      driver.error(`Failed to register condition ${condition.id}:`, error);
    }
  }
  for (const action of actions.filter((mapping) => !mapping.kind)) {
    driver.log(`Registering action: ${action.id}`);
    try {
      const card = driver.homey.flow.getActionCard(action.id);
      card.registerRunListener(async (/** @type {CardArgs} */ args) => {
        const { device, ...actionArgs } = args;
        const value = actionArgs[Object.keys(actionArgs)[0]]; // the value of the first argument
        return withRefusalNotice(device, () => device.writeCapability(action.capability, value));
      });
    } catch (error) {
      driver.error(`Failed to register action ${action.id}:`, error);
    }
  }
}

/**
 * Registers the run (and autocomplete) listeners of the condition and action cards with a kind.
 * A card that cannot be registered is logged; the others still work.
 * @param {{ homey: any, error: (...args: any[]) => void }} driver
 * @param {{ conditions: FlowCardMapping[], actions: FlowCardMapping[] }} cards
 */
function registerFlowCardsWithKind(driver, { conditions, actions }) {
  for (const condition of conditions.filter((mapping) => mapping.kind)) {
    try {
      const card = driver.homey.flow.getConditionCard(condition.id);
      card.registerRunListener(async (/** @type {CardArgs} */ args) => checkCondition(args, condition));
      registerAutocomplete(card, condition);
    } catch (error) {
      driver.error(`Failed to register condition ${condition.id}:`, error);
    }
  }
  for (const action of actions.filter((mapping) => mapping.kind)) {
    try {
      const card = driver.homey.flow.getActionCard(action.id);
      card.registerRunListener(async (/** @type {CardArgs} */ args) => withRefusalNotice(args.device, () => runAction(args, action)));
      registerAutocomplete(card, action);
    } catch (error) {
      driver.error(`Failed to register action ${action.id}:`, error);
    }
  }
}

/**
 * Registers the run listeners of every condition and action card: those without a kind, then
 * those with one. Trigger cards are fired by the app (driver.js keeps them per capability).
 * @param {{ homey: any, log: (...args: any[]) => void, error: (...args: any[]) => void }} driver
 * @param {{ conditions: FlowCardMapping[], actions: FlowCardMapping[] }} cards
 */
function registerFlowCards(driver, cards) {
  registerPlainFlowCards(driver, cards);
  registerFlowCardsWithKind(driver, cards);
}

module.exports = {
  noticeRefusal,
  withRefusalNotice,
  REFUSAL_NOTICE_INTERVAL,
  CONDITIONS,
  TRIGGERS,
  ACTIONS,
  AUTOCOMPLETE,
  knownValue,
  checkCondition,
  runAction,
  fireValueTriggers,
  valueTitle,
  valueTriggerCards,
  registerFlowCards,
  registerPlainFlowCards,
  registerFlowCardsWithKind,
};
