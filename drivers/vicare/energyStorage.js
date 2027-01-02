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

// A home battery system (Vitocharge) as two Homey devices: the home battery (level, charging
// state, power, charged and discharged energy) and the solar panels connected to it (power and
// produced energy). Two devices, as Homey Energy knows a battery and solar panels by the class
// of their device. Read-only.
// Pure: the features behind each value, units (Homey shows power in W and energy in kWh), the
// direction of the battery's power and the two profiles extraProfiles.js hands out. Nothing here
// knows how the features were fetched.

/** @typedef {import('./extraProfiles').ExtraCapability} ExtraCapability */
/** @typedef {(path: string) => any} FeatureOf the feature at a path while it is enabled and connected */

// Not in config/ PATHS: the ViCare device neither shows nor asks for them
const ENERGY_PATHS = Object.freeze({
  BATTERY_LEVEL: 'ess.stateOfCharge',
  BATTERY_STATE: 'ess.operationState',
  BATTERY_POWER: 'ess.power',
  BATTERY_CHARGED: 'ess.transfer.charge.cumulated',
  BATTERY_DISCHARGED: 'ess.transfer.discharge.cumulated',
  SOLAR_POWER: 'photovoltaic.production.current',
  SOLAR_ENERGY: 'photovoltaic.production.cumulated',
  // Read, not shown: the power from or to the grid hardly ever stands still, so it tells a quiet
  // battery at night from a system that stopped sending values (extraProfiles.js → lifeSigns)
  GRID_POWER: 'pcc.transfer.power.exchange',
});

const CHARGE = 'charge';
const DISCHARGE = 'discharge';
// The battery's states; in all but the first two the power says what it does
const KNOWN_STATES = Object.freeze([
  CHARGE, DISCHARGE, 'standby', 'ready', 'precharge', 'initialization', 'safetycheck', 'shutdown', 'off',
]);

// What a value in a unit is multiplied by to get W or kWh
const TO_WATT = Object.freeze({ watt: 1, kilowatt: 1000 });
const TO_KILOWATT_HOUR = Object.freeze({ wattHour: 0.001, kilowattHour: 1 });

const TITLES = {
  charged: {
    en: 'Charged energy', de: 'Geladene Energie', nl: 'Geladen energie', fr: 'Énergie chargée', sv: 'Laddad energi', pl: 'Energia ładowania',
  },
  discharged: {
    en: 'Discharged energy', de: 'Entladene Energie', nl: 'Ontladen energie', fr: 'Énergie déchargée', sv: 'Urladdad energi', pl: 'Energia rozładowania',
  },
};

/**
 * A number of a feature in the unit Homey shows; null without a number or in a unit the app does
 * not know: no value is better than a wrong one.
 * @param {any} feature
 * @param {string} property e.g. 'value' or 'lifeCycle'
 * @param {Readonly<Record<string, number>>} units
 * @returns {number | null}
 */
function inUnits(feature, property, units) {
  const { value, unit } = feature?.properties?.[property] || {};
  const factor = units[unit];
  if (!Number.isFinite(value) || typeof factor !== 'number') return null;
  return Math.round(value * factor * 1000) / 1000;
}

/** @type {(feature: any) => number | null} */
const powerOf = (feature) => inUnits(feature, 'value', TO_WATT);
// The energy since the system was installed, which only grows
/** @type {(feature: any) => number | null} */
const energyOf = (feature) => inUnits(feature, 'lifeCycle', TO_KILOWATT_HOUR);

/**
 * The battery's level in percent, 0 included; null for anything that is no percentage.
 * @param {any} feature
 * @returns {number | null}
 */
function levelOf(feature) {
  const level = feature?.properties?.value?.value;
  return Number.isFinite(level) && level >= 0 && level <= 100 ? level : null;
}

/**
 * The battery's state by its name, or undefined.
 * @param {any} feature
 * @returns {string | undefined}
 */
function stateOf(feature) {
  const state = feature?.properties?.value?.value;
  return typeof state === 'string' && state !== '' ? state : undefined;
}

/**
 * The battery's power as Homey shows a home battery's: positive while it charges, negative while
 * it discharges. A reading below zero is charging; one above zero is discharging, unless the
 * state says that the battery charges.
 * @param {number | null} reading
 * @param {string | undefined} state
 * @returns {number | null}
 */
function batteryPower(reading, state) {
  if (reading === null) return null;
  if (reading <= 0) return Math.abs(reading);
  return state === CHARGE ? reading : -reading;
}

/**
 * Homey's battery_charging_state: by the state where it says charging or discharging, else by the
 * direction of the power. Null when neither says anything.
 * @param {string | undefined} state
 * @param {number | null} power the power shown (batteryPower)
 * @returns {'charging' | 'discharging' | 'idle' | null}
 */
function chargingState(state, power) {
  if (state === CHARGE) return 'charging';
  if (state === DISCHARGE) return 'discharging';
  if (power === null) return state !== undefined && KNOWN_STATES.includes(state) ? 'idle' : null;
  if (power === 0) return 'idle';
  return power > 0 ? 'charging' : 'discharging';
}

/** @type {(feature: FeatureOf) => number | null} */
const shownBatteryPower = (feature) => batteryPower(powerOf(feature(ENERGY_PATHS.BATTERY_POWER)), stateOf(feature(ENERGY_PATHS.BATTERY_STATE)));

/** @type {() => Record<string, any>} */
const homeyOptions = () => ({});

/** @type {ExtraCapability[]} */
const BATTERY = [
  {
    name: 'measure_battery',
    paths: [ENERGY_PATHS.BATTERY_LEVEL],
    decode: (feature) => levelOf(feature(ENERGY_PATHS.BATTERY_LEVEL)),
    emptiedWhen: ['frozen'],
    options: homeyOptions,
  },
  {
    name: 'battery_charging_state',
    paths: [ENERGY_PATHS.BATTERY_STATE],
    decode: (feature) => chargingState(stateOf(feature(ENERGY_PATHS.BATTERY_STATE)), shownBatteryPower(feature)),
    unknownName: (feature) => {
      const state = stateOf(feature(ENERGY_PATHS.BATTERY_STATE));
      return state !== undefined && !KNOWN_STATES.includes(state) ? state : undefined;
    },
    emptiedWhen: ['frozen', 'unavailable'],
    options: homeyOptions,
  },
  {
    name: 'measure_power',
    paths: [ENERGY_PATHS.BATTERY_POWER],
    decode: shownBatteryPower,
    emptiedWhen: ['frozen', 'unavailable'],
    options: homeyOptions,
  },
  {
    name: 'meter_power.charged',
    paths: [ENERGY_PATHS.BATTERY_CHARGED],
    decode: (feature) => energyOf(feature(ENERGY_PATHS.BATTERY_CHARGED)),
    options: () => ({ title: TITLES.charged }),
  },
  {
    name: 'meter_power.discharged',
    paths: [ENERGY_PATHS.BATTERY_DISCHARGED],
    decode: (feature) => energyOf(feature(ENERGY_PATHS.BATTERY_DISCHARGED)),
    options: () => ({ title: TITLES.discharged }),
  },
];

/** @type {ExtraCapability[]} */
const SOLAR_PANELS = [
  {
    name: 'measure_power',
    paths: [ENERGY_PATHS.SOLAR_POWER],
    decode: (feature) => powerOf(feature(ENERGY_PATHS.SOLAR_POWER)),
    emptiedWhen: ['frozen', 'unavailable'],
    options: homeyOptions,
  },
  {
    name: 'meter_power',
    paths: [ENERGY_PATHS.SOLAR_ENERGY],
    decode: (feature) => energyOf(feature(ENERGY_PATHS.SOLAR_ENERGY)),
    options: homeyOptions,
  },
];

module.exports = {
  ENERGY_PATHS, KNOWN_STATES, BATTERY, SOLAR_PANELS, inUnits, batteryPower, chargingState,
};
