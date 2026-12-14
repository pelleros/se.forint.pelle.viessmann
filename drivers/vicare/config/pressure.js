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

// Pressure and flow: the water pressure of the heating system (gas boilers and fuel cells report
// it) and, in the diagnostic group, a heat pump's refrigerant pressure on the high and the low
// side. Viessmann reports them in bar; they are shown in bar, as in the ViCare app, on Homey's
// measure_pressure (normally in mbar) with its unit set to bar. The app sets no limit of its
// own: users choose theirs in the Flow condition.
//
// In the diagnostic group, the volumetric flow of the heating water, in l/h, where the
// installation has a flow sensor (heat pumps, some gas boilers and fuel cells). On its own base, not Homey's water flow, so that
// Homey Energy does not count it as water used. Some devices give the unit as "liter"; the value
// is the same flow per hour.

/** @type {import('./types').ConfigModule['PATHS']} */
const PATHS = {
  SYSTEM_PRESSURE: 'heating.sensors.pressure.supply',
  REFRIGERANT_HIGH_PRESSURE: 'heating.compressors.0.sensors.pressure.outlet',
  REFRIGERANT_LOW_PRESSURE: 'heating.compressors.0.sensors.pressure.inlet',
  // Older names of the two, read only where the others give no value
  REFRIGERANT_HIGH_PRESSURE_OLD: 'heating.sensors.pressure.hotGas',
  REFRIGERANT_LOW_PRESSURE_OLD: 'heating.sensors.pressure.suctionGas',
  VOLUMETRIC_FLOW: 'heating.sensors.volumetricFlow.allengra',
};

/**
 * A refrigerant pressure in bar, one decimal.
 * @param {string} side `High` or `Low`
 * @param {import('./types').Translated} title
 * @returns {import('./types').CapabilityConfig}
 */
const refrigerantPressure = (side, title) => ({
  capabilityName: `measure_pressure.refrigerant${side}`,
  propertyPath: 'value.value',
  capabilityOptions: {
    title, units: 'bar', decimals: 1, preventInsights: false, preventTag: true,
  },
});
const HIGH_PRESSURE = refrigerantPressure('High', {
  en: 'Refrigerant high pressure',
  de: 'Kältemittel Hochdruck',
  nl: 'Koudemiddel hoge druk',
  fr: 'Fluide frigorigène haute pression',
  sv: 'Köldmedium högtryck',
  pl: 'Czynnik chłodniczy wysokie ciśnienie',
});
const LOW_PRESSURE = refrigerantPressure('Low', {
  en: 'Refrigerant low pressure',
  de: 'Kältemittel Niederdruck',
  nl: 'Koudemiddel lage druk',
  fr: 'Fluide frigorigène basse pression',
  sv: 'Köldmedium lågtryck',
  pl: 'Czynnik chłodniczy niskie ciśnienie',
});

/** @type {import('./types').ConfigModule['FEATURES']} */
const FEATURES = {
  [PATHS.SYSTEM_PRESSURE]: {
    capabilities: [{
      capabilityName: 'measure_pressure.system',
      propertyPath: 'value.value',
      capabilityOptions: {
        title: {
          en: 'System pressure',
          de: 'Anlagendruck',
          nl: 'Installatiedruk',
          fr: "Pression de l'installation",
          sv: 'Systemtryck',
          pl: 'Ciśnienie w instalacji',
        },
        units: 'bar',
        decimals: 1,
        preventInsights: false,
        preventTag: false,
      },
    }],
  },
  [PATHS.REFRIGERANT_HIGH_PRESSURE]: { requireRole: 'type:heatpump', group: 'diagnostic', capabilities: [HIGH_PRESSURE] },
  [PATHS.REFRIGERANT_HIGH_PRESSURE_OLD]: {
    requireRole: 'type:heatpump', group: 'diagnostic', fallbackFor: PATHS.REFRIGERANT_HIGH_PRESSURE, capabilities: [HIGH_PRESSURE],
  },
  [PATHS.REFRIGERANT_LOW_PRESSURE]: { requireRole: 'type:heatpump', group: 'diagnostic', capabilities: [LOW_PRESSURE] },
  [PATHS.REFRIGERANT_LOW_PRESSURE_OLD]: {
    requireRole: 'type:heatpump', group: 'diagnostic', fallbackFor: PATHS.REFRIGERANT_LOW_PRESSURE, capabilities: [LOW_PRESSURE],
  },
  [PATHS.VOLUMETRIC_FLOW]: {
    group: 'diagnostic',
    capabilities: [{
      capabilityName: 'measure_flow_number.volumetricFlow',
      propertyPath: 'value.value',
      capabilityOptions: {
        title: {
          en: 'Volumetric flow',
          de: 'Volumenstrom',
          nl: 'Volumestroom',
          fr: 'Débit volumique',
          sv: 'Volymflöde',
          pl: 'Przepływ objętościowy',
        },
        units: 'l/h',
        decimals: 0,
        preventInsights: false,
        preventTag: true,
      },
    }],
  },
};

module.exports = { PATHS, FEATURES };
