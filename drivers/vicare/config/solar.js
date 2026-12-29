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

// Solar thermal collectors, where the installation reports them: the collector temperature,
// the hot water temperature the solar controller measures, whether the solar pump runs and
// Viessmann's figures for the yield today so far and yesterday. The yield is heat, not
// electricity: its own capabilities, no power or meter, so that Homey Energy does not count it.

const { createTemperatureCapability } = require('./templates');
const { createOnOffCapability } = require('./pumps');
const { todayCapability, yesterdayCapability } = require('./energy');

/** @type {import('./types').ConfigModule['PATHS']} */
const PATHS = {
  SOLAR_COLLECTOR_TEMP: 'heating.solar.sensors.temperature.collector',
  SOLAR_HOT_WATER_TEMP: 'heating.solar.sensors.temperature.dhw',
  SOLAR_PUMP: 'heating.solar.pumps.circuit',
  SOLAR_YIELD: 'heating.solar.power.production',
};

/** @type {import('./types').ConfigModule['FEATURES']} */
const FEATURES = {
  [PATHS.SOLAR_COLLECTOR_TEMP]: {
    capabilities: [createTemperatureCapability('solarCollector', {
      en: 'Solar collector temperature',
      de: 'Kollektortemperatur',
      nl: 'Collectortemperatuur',
      fr: 'Température capteur solaire',
      sv: 'Solfångartemperatur',
      pl: 'Temperatura kolektora słonecznego',
    })],
  },
  [PATHS.SOLAR_HOT_WATER_TEMP]: {
    capabilities: [createTemperatureCapability('solarHotWater', {
      en: 'Hot water (solar)',
      de: 'Warmwasser (Solar)',
      nl: 'Warm water (zon)',
      fr: 'Eau chaude (solaire)',
      sv: 'Varmvatten (sol)',
      pl: 'Cwu (solarna)',
    })],
  },
  [PATHS.SOLAR_PUMP]: {
    capabilities: [createOnOffCapability('measure_pump_active.solarCircuit', {
      title: {
        en: 'Solar pump',
        de: 'Solarkreispumpe',
        nl: 'Zonnepomp',
        fr: 'Pompe solaire',
        sv: 'Solpump',
        pl: 'Pompa solarna',
      },
      insightsTitleTrue: {
        en: 'Solar pump started',
        de: 'Solarkreispumpe gestartet',
        nl: 'Zonnepomp gestart',
        fr: 'Pompe solaire démarrée',
        sv: 'Solpumpen startade',
        pl: 'Pompa solarna uruchomiona',
      },
      insightsTitleFalse: {
        en: 'Solar pump stopped',
        de: 'Solarkreispumpe gestoppt',
        nl: 'Zonnepomp gestopt',
        fr: 'Pompe solaire arrêtée',
        sv: 'Solpumpen stannade',
        pl: 'Pompa solarna zatrzymana',
      },
    })],
  },
  [PATHS.SOLAR_YIELD]: {
    capabilities: [
      yesterdayCapability('measure_solar_yesterday', {
        en: 'Solar thermal yield yesterday',
        de: 'Solarertrag gestern',
        nl: 'Opbrengst zonnewarmte gisteren',
        fr: 'Production solaire thermique hier',
        sv: 'Solvärme i går',
        pl: 'Uzysk solarny wczoraj',
      }, 'kWh'),
      todayCapability('measure_solar_today', {
        en: 'Solar thermal yield today',
        de: 'Solarertrag heute',
        nl: 'Opbrengst zonnewarmte vandaag',
        fr: 'Production solaire thermique aujourd\'hui',
        sv: 'Solvärme i dag',
        pl: 'Uzysk solarny dziś',
      }, 'kWh'),
    ],
  },
};

module.exports = { PATHS, FEATURES };
