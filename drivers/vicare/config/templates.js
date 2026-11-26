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

// Shared capability option templates and the factories the theme modules build their FEATURES
// entries with.

/** @typedef {import('./types').CapabilityConfig} CapabilityConfig */
/** @typedef {import('./types').Translated} Translated */

const CAPABILITY_TEMPLATES = Object.freeze({
  temperature: {
    units: '°C',
    decimals: 1,
    preventInsights: false,
    preventTag: false,
  },
  // Logged in Insights since 1.0.15. No Flow tag: once offered, a tag cannot be taken back
  // without breaking the Flows that use it
  counter: {
    preventInsights: false,
    preventTag: true,
  },
  thermostat: {
    units: '°C',
    preventInsights: true,
  },
  activeState: {
    preventInsights: false,
    preventTag: false,
  },
  modulation: {
    preventInsights: false,
    preventTag: true,
  },
});

// Texts of the boolean "running" capabilities in every app language. insightsTitleTrue/False
// label the state changes on the device's timeline and in Insights; titleTrue/False show the
// state on the device. The capability definitions in .homeycompose/capabilities/ carry the
// same texts (config.test.js checks that they match); the options here also reach devices that
// already have the capability, because capabilitySetup.js reapplies them on every start.
const YES_NO = {
  titleTrue: {
    en: 'Yes', de: 'Ja', nl: 'Ja', fr: 'Oui', sv: 'Ja', pl: 'Tak',
  },
  titleFalse: {
    en: 'No', de: 'Nein', nl: 'Nee', fr: 'Non', sv: 'Nej', pl: 'Nie',
  },
};

const RUNNING_STATE_TEXTS = {
  compressor: {
    ...YES_NO,
    insightsTitleTrue: {
      en: 'Compressor started', de: 'Verdichter gestartet', nl: 'Compressor gestart', fr: 'Compresseur démarré', sv: 'Kompressorn startade', pl: 'Sprężarka uruchomiona',
    },
    insightsTitleFalse: {
      en: 'Compressor stopped', de: 'Verdichter gestoppt', nl: 'Compressor gestopt', fr: 'Compresseur arrêté', sv: 'Kompressorn stannade', pl: 'Sprężarka zatrzymana',
    },
  },
  burner: {
    ...YES_NO,
    insightsTitleTrue: {
      en: 'Burner started', de: 'Brenner gestartet', nl: 'Brander gestart', fr: 'Brûleur démarré', sv: 'Brännaren startade', pl: 'Palnik uruchomiony',
    },
    insightsTitleFalse: {
      en: 'Burner stopped', de: 'Brenner gestoppt', nl: 'Brander gestopt', fr: 'Brûleur arrêté', sv: 'Brännaren stannade', pl: 'Palnik zatrzymany',
    },
  },
  heatingRod: {
    ...YES_NO,
    insightsTitleTrue: {
      en: 'Heating rod started',
      de: 'Heizstab gestartet',
      nl: 'Elektrisch element gestart',
      fr: 'Résistance électrique démarrée',
      sv: 'Elpatronen startade',
      pl: 'Grzałka elektryczna uruchomiona',
    },
    insightsTitleFalse: {
      en: 'Heating rod stopped',
      de: 'Heizstab gestoppt',
      nl: 'Elektrisch element gestopt',
      fr: 'Résistance électrique arrêtée',
      sv: 'Elpatronen stannade',
      pl: 'Grzałka elektryczna zatrzymana',
    },
  },
};

// Units of the statistics counters. Hours use the symbol, which is the same in every language;
// starts are a count
const HOURS_COUNTER = {
  units: 'h',
};
const STARTS_COUNTER = {
  units: {
    en: 'starts', de: 'Starts', nl: 'starts', fr: 'démarrages', sv: 'starter', pl: 'uruch.',
  },
  decimals: 0,
};

/**
 * A title in every app language, or an English-only one given as a string.
 * @param {string | Translated} title
 * @returns {Translated}
 */
const translated = (title) => (typeof title === 'string' ? { en: title } : title);

/**
 * A temperature sensor: `measure_temperature.<name>`.
 * @param {string} name
 * @param {string | Translated} title
 * @param {Record<string, any>} [options] capability options; `propertyPath` overrides `value.value`
 * @returns {CapabilityConfig}
 */
const createTemperatureCapability = (name, title, options = {}) => ({
  capabilityName: `measure_temperature.${name}`,
  propertyPath: options.propertyPath || 'value.value',
  capabilityOptions: {
    title: translated(title),
    ...CAPABILITY_TEMPLATES.temperature,
    ...options,
  },
});

/**
 * A modulation or load in percent: `measure_<name>_number.<name>Modulation`.
 * @param {string} name
 * @param {string | Translated} title
 * @param {Record<string, any>} [options]
 * @returns {CapabilityConfig}
 */
const createModulationCapability = (name, title, options = {}) => ({
  capabilityName: `measure_${name}_number.${name}Modulation`,
  propertyPath: 'value.value',
  capabilityOptions: {
    title: translated(title),
    units: '%',
    ...CAPABILITY_TEMPLATES.modulation,
    ...options,
  },
});

/**
 * A running state: `measure_<name>_active`.
 * @param {string} name
 * @param {string | Translated} title
 * @param {Record<string, any>} [options]
 * @returns {CapabilityConfig}
 */
const createActiveCapability = (name, title, options = {}) => ({
  capabilityName: `measure_${name}_active`,
  propertyPath: 'active.value',
  capabilityOptions: {
    title: translated(title),
    ...CAPABILITY_TEMPLATES.activeState,
    ...options,
  },
});

/**
 * A coefficient of performance (no unit): `measure_cop_number.<name>`.
 * @param {string} name
 * @param {string | Translated} title
 * @returns {CapabilityConfig}
 */
const createCopCapability = (name, title) => ({
  capabilityName: `measure_cop_number.${name}`,
  propertyPath: 'value.value',
  capabilityOptions: {
    title: translated(title),
    decimals: 1,
    preventInsights: false,
    preventTag: false,
  },
});

/**
 * The hours and starts counters of a compressor or burner.
 * @param {string} prefix
 * @param {{ runtime: Translated, starts: Translated }} titles
 * @returns {CapabilityConfig[]}
 */
const createStatisticsCapabilities = (prefix, titles) => ([
  {
    capabilityName: `measure_${prefix}_number.${prefix}Hours`,
    propertyPath: 'hours.value',
    capabilityOptions: {
      title: titles.runtime,
      ...HOURS_COUNTER,
      ...CAPABILITY_TEMPLATES.counter,
    },
  },
  {
    capabilityName: `measure_${prefix}_number.${prefix}Starts`,
    propertyPath: 'starts.value',
    capabilityOptions: {
      title: titles.starts,
      ...STARTS_COUNTER,
      ...CAPABILITY_TEMPLATES.counter,
    },
  },
]);

/**
 * A writable set point: `target_temperature.<name>`. Without `command`, it is written with
 * `setTargetTemperature(temperature)`.
 * @param {string} name
 * @param {string | Translated} title
 * @param {{ propertyPath?: string, command?: import('./types').CommandConfig, min?: number,
 *   max?: number, step?: number, capabilityOptions?: Record<string, any> }} [options]
 * @returns {CapabilityConfig}
 */
const createThermostatCapability = (name, title, options = {}) => ({
  capabilityName: `target_temperature.${name}`,
  propertyPath: options.propertyPath || 'value.value',
  command: options.command || {
    name: 'setTargetTemperature',
    parameterMapping: {
      value: 'temperature',
    },
  },
  capabilityOptions: {
    title: translated(title),
    ...CAPABILITY_TEMPLATES.thermostat,
    min: options.min || 10,
    max: options.max || 60,
    step: options.step || 1,
    ...options.capabilityOptions,
  },
});

/**
 * The operation hours, production hours and starts of a fuel cell.
 * @returns {CapabilityConfig[]}
 */
const createFuelCellStatisticsCapabilities = () => ([
  {
    capabilityName: 'measure_fuelcell_number.operationHours',
    propertyPath: 'operationHours.value',
    capabilityOptions: {
      title: {
        en: 'Fuel cell operation hours',
        de: 'Brennstoffzelle Betriebsstunden',
        nl: 'Bedrijfsuren brandstofcel',
        fr: 'Heures de fonctionnement pile à combustible',
        sv: 'Bränslecell drifttimmar',
        pl: 'Godziny pracy ogniwa paliwowego',
      },
      ...HOURS_COUNTER,
      ...CAPABILITY_TEMPLATES.counter,
    },
  },
  {
    capabilityName: 'measure_fuelcell_number.productionHours',
    propertyPath: 'productionHours.value',
    capabilityOptions: {
      title: {
        en: 'Fuel cell production hours',
        de: 'Brennstoffzelle Erzeugungsstunden',
        nl: 'Productie-uren brandstofcel',
        fr: 'Heures de production pile à combustible',
        sv: 'Bränslecell produktionstimmar',
        pl: 'Godziny produkcji ogniwa paliwowego',
      },
      ...HOURS_COUNTER,
      ...CAPABILITY_TEMPLATES.counter,
    },
  },
  {
    capabilityName: 'measure_fuelcell_number.productionStarts',
    propertyPath: 'productionStarts.value',
    capabilityOptions: {
      title: {
        en: 'Fuel cell starts',
        de: 'Brennstoffzelle Starts',
        nl: 'Starts brandstofcel',
        fr: 'Démarrages pile à combustible',
        sv: 'Bränslecell starter',
        pl: 'Uruchomienia ogniwa paliwowego',
      },
      ...STARTS_COUNTER,
      ...CAPABILITY_TEMPLATES.counter,
    },
  },
]);

module.exports = {
  CAPABILITY_TEMPLATES,
  RUNNING_STATE_TEXTS,
  HOURS_COUNTER,
  STARTS_COUNTER,
  createTemperatureCapability,
  createModulationCapability,
  createActiveCapability,
  createCopCapability,
  createStatisticsCapabilities,
  createThermostatCapability,
  createFuelCellStatisticsCapabilities,
};
