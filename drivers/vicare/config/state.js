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

// What the device is doing right now, combined from the running states of the compressor, the
// burner, the heating rod and the fuel cell, and from the heat output: heating now (yes/no, the
// tile's on/off look), the operating state (heating, hot water, defrost, cooling, standby) and a
// short status text; and whether the heating rod runs, from the rod's status or else its runtime
// (heatingRod.js). A rod that is only known to be available is not a running one. Everything is
// built from values the device reports; when they are missing, the value is left empty. A heat pump
// that does not report hot water charging says what the heat is for by its four/three-way valve, or
// heats nothing but hot water. One can also be several devices (heatPumpParts.js): its outdoor unit
// cannot say what the heat is for, its system controller says so by the valve.

const { PATHS: STATUS_PATHS } = require('./status');
const { PATHS: THERMOSTAT_PATHS } = require('./thermostat');
const { RUNNING_STATE_TEXTS, createActiveCapability } = require('./templates');
const { PATHS: TEMPERATURE_PATHS } = require('./temperatures');
const { PATHS: ENERGY_PATHS } = require('./energy');
const { PATHS: PROGRAM_PATHS } = require('./program');
const { isOutdoorUnit, heatsOnlyHotWater } = require('../heatPumpParts');

/** @type {import('./types').ConfigModule['PATHS']} */
const PATHS = {
  // Where a heat pump's valve sends the heat (see controllerState and heatPumpHeatsHotWater)
  VALVE_POSITION: 'heating.valves.fourThreeWay.position',
};

// Hot water charging is mapped in the hot water module; read here only to tell hot water apart
const HOT_WATER_CHARGING = 'heating.dhw.charging';

const {
  COMPRESSOR, BURNER, HEATING_ROD, HEATING_ROD_STATUS, FUEL_CELL_PHASE,
} = STATUS_PATHS;
const { HEATING_ROD_RUNTIME, HEAT_OUTPUT, POWER_CONSUMPTION } = ENERGY_PATHS;

const { titleTrue, titleFalse } = RUNNING_STATE_TEXTS.compressor;
const YES_NO = { titleTrue, titleFalse };

// Compressor phases in which a running compressor does not heat
const DEFROST_PHASES = ['defrost', 'preparing-defrost', 'passive-defrost'];
const NOT_HEATING_PHASES = ['cooling', 'pause', 'off', ...DEFROST_PHASES];

// The valve positions with one meaning. Any other says too little on its own: the one of the second
// heating circuit is also the one of a defrost
const VALVE_HOT_WATER = 'domesticHotWater';
const VALVE_HEATING = 'climateCircuitOne';
// Programs that cool (normalCooling), not their energy saving ones (normalCoolingEnergySaving)
const COOLING_PROGRAM = /Cooling$/;

// How long a heat output counts as heating after it was reported, so that the last one of a
// heating system that sends nothing more does not count for good
const HEAT_OUTPUT_VALID = 30 * 60 * 1000;

const STATES = {
  heating: {
    en: 'Heating', de: 'Heizen', nl: 'Verwarmen', fr: 'Chauffage', sv: 'Värmer', pl: 'Grzanie',
  },
  hotWater: {
    en: 'Hot water', de: 'Warmwasser', nl: 'Warm water', fr: 'Eau chaude', sv: 'Varmvatten', pl: 'Podgrzew cwu',
  },
  defrost: {
    en: 'Defrost', de: 'Abtauen', nl: 'Ontdooien', fr: 'Dégivrage', sv: 'Avfrostning', pl: 'Odszranianie',
  },
  cooling: {
    en: 'Cooling', de: 'Kühlen', nl: 'Koelen', fr: 'Refroidissement', sv: 'Kyler', pl: 'Chłodzenie',
  },
  standby: {
    en: 'Standby', de: 'Standby', nl: 'Stand-by', fr: 'Veille', sv: 'Standby', pl: 'Czuwanie',
  },
};

// Words of the status text
const STATUS_WORDS = {
  compressor: {
    en: 'compressor', de: 'Verdichter', nl: 'compressor', fr: 'compresseur', sv: 'kompressor', pl: 'sprężarka',
  },
  burner: {
    en: 'burner', de: 'Brenner', nl: 'brander', fr: 'brûleur', sv: 'brännare', pl: 'palnik',
  },
  fuelCell: {
    en: 'fuel cell', de: 'Brennstoffzelle', nl: 'brandstofcel', fr: 'pile à combustible', sv: 'bränslecell', pl: 'ogniwo paliwowe',
  },
  heatingRod: {
    en: 'heating rod', de: 'Heizstab', nl: 'elektrisch element', fr: 'résistance électrique', sv: 'elpatron', pl: 'grzałka',
  },
  hotWater: {
    en: 'hot water', de: 'Warmwasser', nl: 'warm water', fr: 'eau chaude', sv: 'varmvatten', pl: 'cwu',
  },
  holiday: {
    en: 'holiday', de: 'Urlaub', nl: 'vakantie', fr: 'vacances', sv: 'semester', pl: 'wakacje',
  },
};

/**
 * @param {Record<string, string>} texts
 * @param {string | undefined} language
 */
const translate = (texts, language) => texts[language || 'en'] || texts.en;

/**
 * A number with at most one decimal, with a decimal comma in the languages that use one.
 * @param {number} value
 * @param {string | undefined} language
 */
const formatNumber = (value, language) => {
  const text = String(Math.round(value * 10) / 10);
  return (language || 'en') === 'en' ? text : text.replace('.', ',');
};

/**
 * Whether the heating rod runs, as the device reports it: its status, else false when no rod is
 * available (`active`) and null, unknown, when one is; undefined when it reports neither.
 * @param {import('./types').FeatureReader} read
 * @returns {boolean | null | undefined}
 */
function reportedHeatingRod(read) {
  const overall = read(HEATING_ROD_STATUS, 'overall.value');
  if (typeof overall === 'boolean') return overall;
  const available = read(HEATING_ROD, 'active.value');
  if (typeof available !== 'boolean') return undefined;
  return available ? null : false;
}

/**
 * Whether the heating rod runs: as reported, else by its runtime (heatingRod.js: null when that
 * cannot tell yet); null on a device that only reports that a rod is available, undefined on one
 * that reports nothing about it.
 * @param {import('./types').FeatureReader} read
 * @param {import('./types').DeviceContext} [context]
 * @returns {boolean | null | undefined}
 */
function heatingRodActive(read, context = {}) {
  const reported = reportedHeatingRod(read);
  if (typeof reported === 'boolean' || context.heatingRodRuns === undefined) return reported;
  return context.heatingRodRuns;
}

/**
 * The running states this response reports: undefined for what it does not report, null for a
 * heating rod that is available and may run. The heating rod's runtime only says when the rod
 * runs (true), never that nothing heats.
 * @param {import('./types').FeatureReader} read
 * @param {import('./types').DeviceContext} [context]
 */
function runningStates(read, context = {}) {
  const compressorActive = read(COMPRESSOR, 'active.value');
  const phase = read(COMPRESSOR, 'phase.value');
  const burnerActive = read(BURNER, 'active.value');
  const compressor = typeof compressorActive === 'boolean' ? compressorActive : undefined;
  const burner = typeof burnerActive === 'boolean' ? burnerActive : undefined;
  const reportedRod = reportedHeatingRod(read);
  const heatingRod = typeof reportedRod === 'boolean' ? reportedRod : context.heatingRodRuns || reportedRod;
  const compressorHeating = compressor === undefined ? undefined
    : compressor && !NOT_HEATING_PHASES.includes(String(phase));
  const fuelCellPhase = read(FUEL_CELL_PHASE, 'value.value');
  const fuelCell = typeof fuelCellPhase === 'string' ? fuelCellPhase === 'generation' : undefined;
  return {
    compressor, burner, heatingRod, phase, compressorHeating, fuelCell,
  };
}

/** @type {(states: { phase: any, compressor?: boolean }) => 'defrost' | 'cooling' | undefined} */
function defrostOrCooling({ phase, compressor }) {
  if (DEFROST_PHASES.includes(String(phase))) return 'defrost';
  return phase === 'cooling' && compressor ? 'cooling' : undefined;
}

/**
 * Whether a heat pump charges the cylinder, outside defrost and cooling. That counts as heating
 * for the whole charge, also with the compressor off: its heating rod may run before the device
 * shows it. Not on a device with a burner, where the pump runs on for a while after the burner
 * has stopped.
 * @param {import('./types').FeatureReader} read
 * @returns {boolean}
 */
function heatPumpCharges(read) {
  const states = runningStates(read);
  return states.compressor !== undefined && states.burner === undefined && !defrostOrCooling(states)
    && read(HOT_WATER_CHARGING, 'active.value') === true;
}

/**
 * Whether the device produces heat now, by its heat output (outside defrost and cooling). Only a
 * yes says something: without an output, or with an old one (HEAT_OUTPUT_VALID), the running
 * states decide.
 * @param {import('./types').FeatureReader} read
 * @param {import('./types').DeviceContext} [context]
 * @returns {boolean}
 */
function producesHeat(read, { now, reportedAt } = {}) {
  const output = read(HEAT_OUTPUT, 'value.value');
  if (typeof output !== 'number' || output <= 0 || defrostOrCooling(runningStates(read))) return false;
  const at = reportedAt?.(HEAT_OUTPUT);
  return now === undefined || at === undefined || now - at <= HEAT_OUTPUT_VALID;
}

/**
 * Whether the device has a feature: this response lists it (enabled or not), or it is stored.
 * @param {import('./types').DeviceContext} context
 * @param {string} path
 * @returns {boolean}
 */
const hasFeature = ({ reports, features }, path) => Boolean(reports?.(path) || features?.includes(path));

/**
 * What the heat of a heat pump's system controller is for. It reports no compressor, burner or hot
 * water charging, only a heat output and the position of the four/three-way valve: hot water,
 * heating, or null where the valve cannot tell (VALVE_HEATING). `mayCool`: a cooling program is
 * active, so the output may be cooling. Undefined on every other device: one with a compressor, a
 * burner or charging is judged by those, also when it reports the valve (heatPumpHeatsHotWater).
 * @param {import('./types').FeatureReader} read
 * @param {import('./types').DeviceContext} [context]
 * @returns {{ use: 'hotWater' | 'heating' | null, mayCool: boolean } | undefined}
 */
function controllerState(read, context = {}) {
  if (!hasFeature(context, PATHS.VALVE_POSITION)) return undefined;
  if ([COMPRESSOR, BURNER, HOT_WATER_CHARGING].some((path) => hasFeature(context, path))) return undefined;
  const position = read(PATHS.VALVE_POSITION, 'value.value');
  if (position === VALVE_HOT_WATER) return { use: 'hotWater', mayCool: false };
  const mayCool = COOLING_PROGRAM.test(String(read(PROGRAM_PATHS.HEATING_CIRCUIT_0_PROGRAM, 'value.value')));
  return { use: position === VALVE_HEATING && !mayCool ? 'heating' : null, mayCool };
}

/**
 * True while the compressor (in a heating phase), the burner, the heating rod or the fuel cell
 * (generating) runs, also for hot water, while a heat pump charges the cylinder (heatPumpCharges)
 * and while the device produces heat (producesHeat); null (unknown) on a device that reports
 * nothing but an available heating rod and on a system controller whose output may be cooling,
 * undefined on one that reports none of these states.
 * @param {import('./types').FeatureReader} read
 * @param {import('./types').DeviceContext} [context]
 * @returns {boolean | null | undefined}
 */
function heatingNow(read, context) {
  const {
    burner, compressorHeating, heatingRod, fuelCell,
  } = runningStates(read, context);
  const states = [compressorHeating, burner, heatingRod, fuelCell];
  if (states.every((state) => state === undefined)) return undefined;
  if (states.includes(true) || heatPumpCharges(read)) return true;
  if (producesHeat(read, context)) return controllerState(read, context)?.mayCool ? null : true;
  return states.includes(false) ? false : null;
}

/**
 * Whether the heat of a heat pump that does not report charging is for hot water: its valve says
 * so or, on one without the valve, it has nothing else to heat (heatsOnlyHotWater). In any other
 * position it is heating: a defrost shows in the compressor's phase. Not on a device with a
 * burner (reported or stored).
 * @param {import('./types').FeatureReader} read
 * @param {import('./types').DeviceContext} context
 * @returns {boolean}
 */
function heatPumpHeatsHotWater(read, context) {
  if (!hasFeature(context, COMPRESSOR) || hasFeature(context, BURNER)) return false;
  if (hasFeature(context, PATHS.VALVE_POSITION)) return read(PATHS.VALVE_POSITION, 'value.value') === VALVE_HOT_WATER;
  return heatsOnlyHotWater(context.features);
}

/**
 * Whether the device heats hot water now (while it heats): the cylinder is being charged, or, on
 * a device that does not report charging at all (not in this response, not stored), its valve or
 * its lack of heating circuits says so (heatPumpHeatsHotWater), or a one-time charge runs while
 * the burner does and no compressor.
 * @param {import('./types').FeatureReader} read
 * @param {import('./types').DeviceContext} context
 * @returns {boolean}
 */
function heatingHotWater(read, context) {
  if (read(HOT_WATER_CHARGING, 'active.value') === true) return true;
  if (hasFeature(context, HOT_WATER_CHARGING)) return false;
  if (heatPumpHeatsHotWater(read, context)) return true;
  // A running one-time charge on a boiler that doesn't report charging
  const { compressor, burner } = runningStates(read);
  return burner === true && compressor !== true && read(THERMOSTAT_PATHS.HOT_WATER_CHARGE, 'active.value') === true;
}

/**
 * Defrost and cooling from the compressor's phase, hot water while heating it (heatingHotWater;
 * otherwise heating), else standby. A part of a heat pump says only what it knows, else null: the
 * outdoor unit not what it heats, the system controller not whether it defrosts or cools (standby
 * is certain there with a valve that says heating or hot water, or while it uses no power).
 * @param {import('./types').FeatureReader} read
 * @param {import('./types').DeviceContext} [context]
 * @returns {string | null | undefined}
 */
function operatingState(read, context = {}) {
  const heating = heatingNow(read, context);
  if (heating === undefined || heating === null) return heating;
  const other = defrostOrCooling(runningStates(read));
  if (other) return other;
  const controller = controllerState(read, context);
  if (!heating) return controller?.use === null && read(POWER_CONSUMPTION, 'value.value') !== 0 ? null : 'standby';
  if (controller) return controller.use;
  if (isOutdoorUnit(context.features)) return null;
  return heatingHotWater(read, context) ? 'hotWater' : 'heating';
}

/**
 * E.g. "Heating · compressor 55 % · hot water 47.5 °C", from this response's readings.
 * @param {import('./types').FeatureReader} read
 * @param {import('./types').DeviceContext} context
 * @returns {string | null | undefined}
 */
function statusText(read, context) {
  const { language } = context;
  /** @param {string} name */
  const reading = (name) => context.readings?.get(name)?.value;
  const parts = [];
  const state = operatingState(read, context);
  if (state) parts.push(translate(STATES[state], language));
  const {
    compressor, burner, heatingRod, fuelCell,
  } = runningStates(read, context);
  const compressorLoad = reading('measure_compressor_number.compressorModulation');
  const burnerModulation = reading('measure_burner_number.burnerModulation');
  if (compressor && typeof compressorLoad === 'number') {
    parts.push(`${translate(STATUS_WORDS.compressor, language)} ${formatNumber(compressorLoad, language)} %`);
  } else if (burner && typeof burnerModulation === 'number') {
    parts.push(`${translate(STATUS_WORDS.burner, language)} ${formatNumber(burnerModulation, language)} %`);
  }
  if (heatingRod) parts.push(translate(STATUS_WORDS.heatingRod, language));
  if (fuelCell) parts.push(translate(STATUS_WORDS.fuelCell, language));
  const hotWater = read(TEMPERATURE_PATHS.HOT_WATER_TEMP, 'value.value');
  if (typeof hotWater === 'number') {
    // While heating hot water, the state already says so
    const label = state === 'hotWater' ? '' : `${translate(STATUS_WORDS.hotWater, language)} `;
    parts.push(`${label}${formatNumber(hotWater, language)} °C`);
  }
  if (reading('measure_holiday_active') === true) parts.push(translate(STATUS_WORDS.holiday, language));
  if (parts.length === 0) return state === null ? null : undefined;
  return parts.join(' · ');
}

/** @type {import('./types').ConfigModule['FEATURES']} */
const FEATURES = {
  [PATHS.VALVE_POSITION]: { capabilities: [] },
};

const HEATING_ROD_CAPABILITY = createActiveCapability('heatingrod', {
  en: 'Heating rod running',
  de: 'Heizstab in Betrieb',
  nl: 'Elektrisch element actief',
  fr: 'Résistance électrique en marche',
  sv: 'Elpatron igång',
  pl: 'Grzałka elektryczna pracuje',
}, RUNNING_STATE_TEXTS.heatingRod);

/** @type {import('./types').DerivedCapabilityConfig[]} */
const DERIVED = [
  {
    capabilityName: HEATING_ROD_CAPABILITY.capabilityName,
    sources: [HEATING_ROD_STATUS, HEATING_ROD_RUNTIME, HEATING_ROD],
    derive: heatingRodActive,
    capabilityOptions: HEATING_ROD_CAPABILITY.capabilityOptions,
  },
  {
    capabilityName: 'measure_heating_active',
    sources: [COMPRESSOR, BURNER, HEATING_ROD, HEATING_ROD_STATUS, FUEL_CELL_PHASE],
    derive: heatingNow,
    capabilityOptions: {
      title: {
        en: 'Heating now', de: 'Heizt gerade', nl: 'Verwarmt nu', fr: 'Chauffe en ce moment', sv: 'Värmer nu', pl: 'Teraz grzeje',
      },
      ...YES_NO,
      insightsTitleTrue: {
        en: 'Heating started', de: 'Heizen gestartet', nl: 'Verwarmen gestart', fr: 'Chauffage démarré', sv: 'Uppvärmningen startade', pl: 'Grzanie rozpoczęte',
      },
      insightsTitleFalse: {
        en: 'Heating stopped', de: 'Heizen gestoppt', nl: 'Verwarmen gestopt', fr: 'Chauffage arrêté', sv: 'Uppvärmningen stannade', pl: 'Grzanie zakończone',
      },
      preventInsights: false,
      preventTag: false,
    },
  },
  {
    capabilityName: 'measure_operating_state',
    sources: [COMPRESSOR, BURNER, HEATING_ROD, HEATING_ROD_STATUS, FUEL_CELL_PHASE],
    derive: operatingState,
    capabilityOptions: {
      title: {
        en: 'Operating state', de: 'Betriebszustand', nl: 'Bedrijfstoestand', fr: 'État de fonctionnement', sv: 'Driftstatus', pl: 'Stan pracy',
      },
      preventInsights: true,
    },
  },
  {
    capabilityName: 'measure_status_text',
    sources: [COMPRESSOR, BURNER, HEATING_ROD, HEATING_ROD_STATUS, FUEL_CELL_PHASE],
    derive: statusText,
    capabilityOptions: {
      title: {
        en: 'Status', de: 'Status', nl: 'Status', fr: 'État', sv: 'Status', pl: 'Status',
      },
      preventInsights: true,
    },
  },
];

module.exports = {
  PATHS, FEATURES, DERIVED, STATES, HOT_WATER_CHARGING, heatingRodActive, heatingNow, operatingState, statusText, formatNumber, HEAT_OUTPUT_VALID,
};
