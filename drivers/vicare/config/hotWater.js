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

// What the hot water side is doing right now: whether the cylinder is being heated, and whether
// the hygiene function (heating the hot water to its hygiene temperature) runs. The hot water
// temperatures are in temperatures.js, its set points and the one-time charge in thermostat.js;
// running the hygiene function from a Flow in hygiene.js.

const { YES_NO } = require('./pumps');

/** @type {import('./types').ConfigModule['PATHS']} */
const PATHS = {
  HOT_WATER_CHARGING: 'heating.dhw.charging',
  HOT_WATER_HYGIENE: 'heating.dhw.hygiene',
};

/** @type {import('./types').ConfigModule['FEATURES']} */
const FEATURES = {
  [PATHS.HOT_WATER_CHARGING]: {
    capabilities: [{
      capabilityName: 'measure_dhw_active.charging',
      propertyPath: 'active.value',
      capabilityOptions: {
        title: {
          en: 'Hot water charging',
          de: 'Warmwasser-Ladung',
          nl: 'Boiler laden',
          fr: 'Charge eau chaude',
          sv: 'Varmvattenladdning',
          pl: 'Podgrzew cwu',
        },
        preventInsights: false,
        preventTag: false,
        ...YES_NO,
        insightsTitleTrue: {
          en: 'Hot water charging started',
          de: 'Warmwasser-Ladung gestartet',
          nl: 'Boiler laden gestart',
          fr: 'Charge eau chaude démarrée',
          sv: 'Varmvattenladdning startade',
          pl: 'Podgrzew cwu rozpoczęty',
        },
        insightsTitleFalse: {
          en: 'Hot water charging stopped',
          de: 'Warmwasser-Ladung gestoppt',
          nl: 'Boiler laden gestopt',
          fr: 'Charge eau chaude arrêtée',
          sv: 'Varmvattenladdning stannade',
          pl: 'Podgrzew cwu zakończony',
        },
      },
    }],
  },
  // Read by the hygiene function's running state below (and by hygiene.js)
  [PATHS.HOT_WATER_HYGIENE]: {
    capabilities: [],
  },
};

/** @type {import('./types').DerivedCapabilityConfig[]} */
const DERIVED = [
  {
    // Whether the hygiene function runs now. The device reports `active` only while the function
    // is switched on; while it is off (`enabled` false) it cannot run, so it is not running
    capabilityName: 'measure_dhw_active.hygiene',
    sources: [PATHS.HOT_WATER_HYGIENE],
    derive: (read) => {
      const active = read(PATHS.HOT_WATER_HYGIENE, 'active.value');
      if (typeof active === 'boolean') return active;
      return read(PATHS.HOT_WATER_HYGIENE, 'enabled.value') === false ? false : undefined;
    },
    capabilityOptions: {
      title: {
        en: 'Hot water hygiene',
        de: 'Warmwasser-Hygiene',
        nl: 'Hygiëne warm water',
        fr: 'Hygiène eau chaude',
        sv: 'Varmvattenhygien',
        pl: 'Higiena cwu',
      },
      preventInsights: false,
      preventTag: false,
      ...YES_NO,
      insightsTitleTrue: {
        en: 'Hot water hygiene started',
        de: 'Warmwasser-Hygiene gestartet',
        nl: 'Hygiëne warm water gestart',
        fr: 'Hygiène eau chaude démarrée',
        sv: 'Varmvattenhygien startade',
        pl: 'Higiena cwu rozpoczęta',
      },
      insightsTitleFalse: {
        en: 'Hot water hygiene stopped',
        de: 'Warmwasser-Hygiene gestoppt',
        nl: 'Hygiëne warm water gestopt',
        fr: 'Hygiène eau chaude arrêtée',
        sv: 'Varmvattenhygien stannade',
        pl: 'Higiena cwu zakończona',
      },
    },
  },
];

module.exports = { PATHS, FEATURES, DERIVED };
