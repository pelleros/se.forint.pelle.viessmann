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

// Pressure: the water pressure of the heating system (gas boilers and fuel cells report it).
// Viessmann reports it in bar; it is shown in bar, as in the ViCare app, on Homey's
// measure_pressure (normally in mbar) with its unit set to bar. The app sets no limit of its
// own: users choose theirs in the Flow condition.

/** @type {import('./types').ConfigModule['PATHS']} */
const PATHS = {
  SYSTEM_PRESSURE: 'heating.sensors.pressure.supply',
};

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
};

module.exports = { PATHS, FEATURES };
