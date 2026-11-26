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

// Set points and modes the user can change: hot water and heating targets, the heating
// circuit's operating mode, the one-time hot water charge and the fuel cell's mode. Also
// Homey's standard thermostat (`target_temperature`, `measure_temperature`, `thermostat_mode`
// without a suffix), which Homey's own Flow cards, the Climate view, voice assistants and the
// Matter bridge use: the heating set point, the room temperature and heating on/off.

const { createThermostatCapability } = require('./templates');
const { PATHS: CIRCUIT_PATHS } = require('./circuits');
const {
  MODE_TITLES, standardModeOf, standardModesFor, standardModeWrite,
} = require('./modes');

/** @type {import('./types').ConfigModule['PATHS']} */
const PATHS = {
  HOT_WATER_TARGET: 'heating.dhw.temperature.main',
  HOT_WATER_TARGET_2: 'heating.dhw.temperature.temp2',
  HEATING_CIRCUIT_0_TARGET: 'heating.circuits.0.operating.programs.normal',
  HOT_WATER_CHARGE: 'heating.dhw.oneTimeCharge',
  HEATING_CIRCUIT_0_MODE: 'heating.circuits.0.operating.modes.active',
  FUEL_CELL_MODE: 'fuelCell.operating.modes.active',
  // Newer (E3) devices name the normal program this way
  HEATING_CIRCUIT_0_TARGET_E3: 'heating.circuits.0.operating.programs.normalHeating',
};

// The heating set point: the temperature of the normal program, as `target_temperature.heating`
// and as the standard thermostat's `target_temperature`
const HEATING_TARGET = createThermostatCapability('heating', {
  en: 'Heating thermostat', de: 'Heizungsthermostat', nl: 'Thermostaat verwarming', fr: 'Thermostat chauffage', sv: 'Värmetermostat', pl: 'Termostat ogrzewania',
}, {
  propertyPath: 'temperature.value',
  command: {
    name: 'setTemperature',
    parameterMapping: {
      value: 'targetTemperature',
    },
  },
  min: 10,
  max: 30,
});
const HEATING_TARGETS = [
  {
    ...HEATING_TARGET,
    capabilityOptions: {
      ...HEATING_TARGET.capabilityOptions,
      // Not shown on the device: the standard thermostat below is its control there. It stays
      // for Flows and the existing Flow cards
      uiComponent: null,
    },
  },
  {
    ...HEATING_TARGET,
    capabilityName: 'target_temperature',
    capabilityOptions: {
      ...HEATING_TARGET.capabilityOptions,
      title: {
        en: 'Room target temperature',
        de: 'Raum-Solltemperatur',
        nl: 'Gewenste kamertemperatuur',
        fr: 'Température ambiante souhaitée',
        sv: 'Önskad rumstemperatur',
        pl: 'Zadana temperatura pomieszczenia',
      },
    },
  },
];

/** @type {import('./types').ConfigModule['FEATURES']} */
const FEATURES = {
  [PATHS.HOT_WATER_TARGET]: {
    capabilities: [createThermostatCapability('hotWater', {
      en: 'Hot water set point', de: 'Warmwasser-Solltemperatur', nl: 'Gewenste warmwatertemperatuur', fr: 'Consigne eau chaude', sv: 'Börvärde varmvatten', pl: 'Temperatura zadana ciepłej wody',
    })],
  },
  [PATHS.HOT_WATER_TARGET_2]: {
    capabilities: [createThermostatCapability('hotWater2', {
      en: 'Hot water set point 2',
      de: 'Warmwasser-Solltemperatur 2',
      nl: 'Gewenste warmwatertemperatuur 2',
      fr: 'Consigne eau chaude 2',
      sv: 'Börvärde varmvatten 2',
      pl: 'Temperatura zadana ciepłej wody 2',
    })],
  },
  [PATHS.HEATING_CIRCUIT_0_TARGET]: {
    capabilities: HEATING_TARGETS,
  },
  [PATHS.HEATING_CIRCUIT_0_TARGET_E3]: {
    fallbackFor: PATHS.HEATING_CIRCUIT_0_TARGET,
    capabilities: HEATING_TARGETS,
  },
  [PATHS.HEATING_CIRCUIT_0_MODE]: {
    capabilities: [{
      capabilityName: 'thermostat_mode.heating',
      propertyPath: 'value.value',
      command: {
        name: 'setMode',
        parameterMapping: {
          value: 'mode',
        },
      },
      capabilityOptions: {
        title: {
          en: 'Operating mode', de: 'Betriebsart', nl: 'Bedrijfsmodus', fr: 'Mode de fonctionnement', sv: 'Driftläge', pl: 'Tryb pracy',
        },
        // initializeOperatingModes (capabilitySetup.js) narrows these to the device's own modes
        // and adds the device's other modes, with the titles of MODE_TITLES where known
        values: ['dhw', 'dhwAndHeating', 'heating', 'standby'].map((id) => ({ id, title: MODE_TITLES[id] })),
        preventInsights: true,
      },
    }],
  },
  [PATHS.HOT_WATER_CHARGE]: {
    capabilities: [{
      capabilityName: 'thermostat_mode.hotWaterOneTimeCharge',
      propertyPath: 'active.value',
      command: {
        useValueAsCommand: true,
      },
      valueMapping: {
        true: 'activate',
        false: 'deactivate',
      },
      capabilityOptions: {
        title: {
          en: 'Hot water one time charge',
          de: 'Einmalige Warmwasserbereitung',
          nl: 'Eenmalig warm water opwarmen',
          fr: "Charge unique d'eau chaude",
          sv: 'Engångsladdning varmvatten',
          pl: 'Jednorazowe podgrzanie ciepłej wody',
        },
        values: [{
          id: 'activate',
          title: {
            en: 'Active', de: 'Aktiv', nl: 'Actief', fr: 'Activée', sv: 'Aktiv', pl: 'Aktywne',
          },
        }, {
          id: 'deactivate',
          title: {
            en: 'Inactive', de: 'Inaktiv', nl: 'Inactief', fr: 'Désactivée', sv: 'Inaktiv', pl: 'Nieaktywne',
          },
        }],
        preventInsights: true,
      },
    }],
  },
  [PATHS.FUEL_CELL_MODE]: {
    capabilities: [{
      capabilityName: 'thermostat_mode.fuelCell',
      propertyPath: 'value.value',
      command: {
        name: 'setMode',
        parameterMapping: {
          value: 'mode',
        },
      },
      capabilityOptions: {
        title: {
          en: 'Fuel cell mode', de: 'Brennstoffzellen-Modus', nl: 'Modus brandstofcel', fr: 'Mode pile à combustible', sv: 'Bränslecellens läge', pl: 'Tryb ogniwa paliwowego',
        },
        values: [
          {
            id: 'standby',
            title: {
              en: 'Standby', de: 'Standby', nl: 'Stand-by', fr: 'Veille', sv: 'Standby', pl: 'Czuwanie',
            },
          },
          {
            id: 'maintenance',
            title: {
              en: 'Maintenance', de: 'Wartung', nl: 'Onderhoud', fr: 'Maintenance', sv: 'Underhåll', pl: 'Konserwacja',
            },
          },
          {
            id: 'heatControlled',
            title: {
              en: 'Heat controlled', de: 'Wärmegeführt', nl: 'Warmtegestuurd', fr: 'Piloté par la chaleur', sv: 'Värmestyrd', pl: 'Sterowanie według ciepła',
            },
          },
          {
            id: 'economical',
            title: {
              en: 'Economical', de: 'Wirtschaftlich', nl: 'Economisch', fr: 'Économique', sv: 'Ekonomisk', pl: 'Ekonomiczny',
            },
          },
          {
            id: 'ecological',
            title: {
              en: 'Ecological', de: 'Ökologisch', nl: 'Ecologisch', fr: 'Écologique', sv: 'Ekologisk', pl: 'Ekologiczny',
            },
          },
        ],
        preventInsights: true,
      },
    }],
  },
};

/** @type {import('./types').DerivedCapabilityConfig[]} */
const DERIVED = [
  {
    // The room temperature only: never a supply or outside temperature, since Homey uses it as
    // the temperature of the zone. Its history is in measure_temperature.circuit0_room
    capabilityName: 'measure_temperature',
    sources: [CIRCUIT_PATHS.HEATING_CIRCUIT_0_ROOM_TEMPERATURE],
    derive: (read) => read(CIRCUIT_PATHS.HEATING_CIRCUIT_0_ROOM_TEMPERATURE, 'value.value'),
    capabilityOptions: {
      title: {
        en: 'Room temperature', de: 'Raumtemperatur', nl: 'Kamertemperatuur', fr: 'Température ambiante', sv: 'Rumstemperatur', pl: 'Temperatura pomieszczenia',
      },
      units: '°C',
      decimals: 1,
      preventInsights: true,
      preventTag: true,
    },
  },
  {
    capabilityName: 'thermostat_mode',
    sources: [PATHS.HEATING_CIRCUIT_0_MODE],
    derive: (read) => {
      const mode = read(PATHS.HEATING_CIRCUIT_0_MODE, 'value.value');
      return typeof mode === 'string' ? standardModeOf(mode) : undefined;
    },
    capabilityOptions: {
      title: {
        en: 'Thermostat mode', de: 'Thermostatmodus', nl: 'Thermostaatmodus', fr: 'Mode du thermostat', sv: 'Termostatläge', pl: 'Tryb termostatu',
      },
      values: standardModesFor(undefined).map(({ id, title }) => ({ id, title })),
      // Not shown on the device: "Operating mode" already offers every mode of the device
      uiComponent: null,
      preventInsights: true,
    },
    options: (context) => ({ values: standardModesFor(context.operatingModes).map(({ id, title }) => ({ id, title })) }),
    write: (value, context) => standardModeWrite(value, context, PATHS.HEATING_CIRCUIT_0_MODE),
  },
];

module.exports = { PATHS, FEATURES, DERIVED };
