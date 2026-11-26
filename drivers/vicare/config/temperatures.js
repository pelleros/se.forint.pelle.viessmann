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

// Temperature sensors that do not belong to one heating circuit: hot water cylinder (also its
// middle and bottom sensors), outside, buffer cylinder, return, primary/secondary circuit, boiler
// and fuel cell, and in the diagnostic group the cylinder's top sensor and the compressor's
// sensors.

const { createTemperatureCapability } = require('./templates');

/** @type {import('./types').ConfigModule['PATHS']} */
const PATHS = {
  HOT_WATER_TEMP: 'heating.dhw.sensors.temperature.dhwCylinder',
  OUTSIDE_TEMP: 'heating.sensors.temperature.outside',
  BUFFER_TEMP: 'heating.bufferCylinder.sensors.temperature.main',
  BUFFER_TEMP_TOP: 'heating.bufferCylinder.sensors.temperature.top',
  RETURN_TEMP: 'heating.sensors.temperature.return',
  PRIMARY_CIRCUIT_SUPPLY_TEMP: 'heating.primaryCircuit.sensors.temperature.supply',
  PRIMARY_CIRCUIT_RETURN_TEMP: 'heating.primaryCircuit.sensors.temperature.return',
  SECONDARY_CIRCUIT_SUPPLY_TEMP: 'heating.secondaryCircuit.sensors.temperature.supply',
  BOILER_TEMPERATURE_MAIN: 'heating.boiler.sensors.temperature.main',
  BOILER_COMMON_SUPPLY_TEMP: 'heating.boiler.sensors.temperature.commonSupply',
  FUEL_CELL_RETURN_TEMP: 'fuelCell.sensors.temperature.return',
  FUEL_CELL_SUPPLY_TEMP: 'fuelCell.sensors.temperature.supply',
  HOT_WATER_BOTTOM_TEMP: 'heating.dhw.sensors.temperature.dhwCylinder.bottom',
  HOT_WATER_MIDDLE_TEMP: 'heating.dhw.sensors.temperature.dhwCylinder.middle',
  // Some devices name the cylinder's sensors this way
  HOT_WATER_MIDDLE_TEMP_STORAGE: 'heating.dhw.sensors.temperature.hotWaterStorage.middle',
  HOT_WATER_TOP_TEMP: 'heating.dhw.sensors.temperature.dhwCylinder.top',
  COMPRESSOR_INLET_TEMP: 'heating.compressors.0.sensors.temperature.inlet',
  COMPRESSOR_OUTLET_TEMP: 'heating.compressors.0.sensors.temperature.outlet',
  COMPRESSOR_AMBIENT_TEMP: 'heating.compressors.0.sensors.temperature.ambient',
};

const HOT_WATER_MIDDLE = createTemperatureCapability('hotWaterMiddle', {
  en: 'Hot water middle temperature',
  de: 'Warmwassertemperatur Mitte',
  nl: 'Warmwatertemperatuur midden',
  fr: 'Température eau chaude au milieu',
  sv: 'Varmvattentemperatur mitten',
  pl: 'Temperatura ciepłej wody pośrodku',
}, {
  preventTag: true,
});

/** @type {import('./types').ConfigModule['FEATURES']} */
const FEATURES = {
  [PATHS.HOT_WATER_TEMP]: {
    capabilities: [createTemperatureCapability('hotWater', {
      en: 'Hot water temperature', de: 'Warmwassertemperatur', nl: 'Warmwatertemperatuur', fr: 'Température eau chaude', sv: 'Varmvattentemperatur', pl: 'Temperatura ciepłej wody',
    })],
  },
  [PATHS.OUTSIDE_TEMP]: {
    capabilities: [createTemperatureCapability('outside', {
      en: 'Outside temperature', de: 'Außentemperatur', nl: 'Buitentemperatuur', fr: 'Température extérieure', sv: 'Utetemperatur', pl: 'Temperatura zewnętrzna',
    })],
  },
  [PATHS.BUFFER_TEMP]: {
    capabilities: [createTemperatureCapability('buffer', {
      en: 'Buffer cylinder temperature',
      de: 'Pufferspeichertemperatur',
      nl: 'Temperatuur buffervat',
      fr: 'Température ballon tampon',
      sv: 'Bufferttanktemperatur',
      pl: 'Temperatura zasobnika buforowego',
    })],
  },
  // Read only when the main sensor reports no value
  [PATHS.BUFFER_TEMP_TOP]: {
    fallbackFor: PATHS.BUFFER_TEMP,
    capabilities: [createTemperatureCapability('buffer', {
      en: 'Buffer cylinder temperature',
      de: 'Pufferspeichertemperatur',
      nl: 'Temperatuur buffervat',
      fr: 'Température ballon tampon',
      sv: 'Bufferttanktemperatur',
      pl: 'Temperatura zasobnika buforowego',
    })],
  },
  [PATHS.RETURN_TEMP]: {
    capabilities: [createTemperatureCapability('return', {
      en: 'Heating return temperature',
      de: 'Rücklauftemperatur Heizung',
      nl: 'Retourtemperatuur verwarming',
      fr: 'Température de retour chauffage',
      sv: 'Returtemperatur värme',
      pl: 'Temperatura powrotu ogrzewania',
    })],
  },
  [PATHS.PRIMARY_CIRCUIT_SUPPLY_TEMP]: {
    capabilities: [createTemperatureCapability('supply', {
      en: 'Primary supply temperature',
      de: 'Vorlauftemperatur Primärkreis',
      nl: 'Aanvoertemperatuur primair circuit',
      fr: 'Température de départ circuit primaire',
      sv: 'Framledningstemperatur primärkrets',
      pl: 'Temperatura zasilania obiegu pierwotnego',
    }, {
      preventTag: true,
    })],
  },
  [PATHS.PRIMARY_CIRCUIT_RETURN_TEMP]: {
    capabilities: [createTemperatureCapability('primaryReturn', {
      en: 'Primary return temperature',
      de: 'Rücklauftemperatur Primärkreis',
      nl: 'Retourtemperatuur primair circuit',
      fr: 'Température de retour circuit primaire',
      sv: 'Returtemperatur primärkrets',
      pl: 'Temperatura powrotu obiegu pierwotnego',
    }, {
      preventTag: true,
    })],
  },
  [PATHS.SECONDARY_CIRCUIT_SUPPLY_TEMP]: {
    capabilities: [createTemperatureCapability('secondarySupply', {
      en: 'Secondary supply temperature',
      de: 'Vorlauftemperatur Sekundärkreis',
      nl: 'Aanvoertemperatuur secundair circuit',
      fr: 'Température de départ circuit secondaire',
      sv: 'Framledningstemperatur sekundärkrets',
      pl: 'Temperatura zasilania obiegu wtórnego',
    }, {
      preventTag: true,
    })],
  },
  [PATHS.BOILER_COMMON_SUPPLY_TEMP]: {
    requireRole: 'type:boiler',
    capabilities: [createTemperatureCapability('boilerCommonSupply', {
      en: 'Boiler Exit Temperature',
      de: 'Kessel-Austrittstemperatur',
      nl: 'Uitlaattemperatuur ketel',
      fr: 'Température de sortie chaudière',
      sv: 'Pannans utgående temperatur',
      pl: 'Temperatura na wyjściu z kotła',
    }, {
      preventTag: true,
    })],
  },
  [PATHS.BOILER_TEMPERATURE_MAIN]: {
    requireRole: 'type:boiler',
    capabilities: [createTemperatureCapability('boiler_main', {
      en: 'Boiler Main Temperature', de: 'Kesseltemperatur', nl: 'Keteltemperatuur', fr: 'Température chaudière', sv: 'Panntemperatur', pl: 'Temperatura kotła',
    })],
  },
  [PATHS.FUEL_CELL_RETURN_TEMP]: {
    capabilities: [createTemperatureCapability('fuelCellReturn', {
      en: 'Fuel Cell Return Temperature',
      de: 'Rücklauftemperatur Brennstoffzelle',
      nl: 'Retourtemperatuur brandstofcel',
      fr: 'Température de retour pile à combustible',
      sv: 'Returtemperatur bränslecell',
      pl: 'Temperatura powrotu ogniwa paliwowego',
    }, {
      preventTag: true,
    })],
  },
  [PATHS.FUEL_CELL_SUPPLY_TEMP]: {
    capabilities: [createTemperatureCapability('fuelCellSupply', {
      en: 'Fuel Cell Supply Temperature',
      de: 'Vorlauftemperatur Brennstoffzelle',
      nl: 'Aanvoertemperatuur brandstofcel',
      fr: 'Température de départ pile à combustible',
      sv: 'Framledningstemperatur bränslecell',
      pl: 'Temperatura zasilania ogniwa paliwowego',
    }, {
      preventTag: true,
    })],
  },
  [PATHS.HOT_WATER_BOTTOM_TEMP]: {
    capabilities: [createTemperatureCapability('hotWaterBottom', {
      en: 'Hot water bottom temperature',
      de: 'Warmwassertemperatur unten',
      nl: 'Warmwatertemperatuur onder',
      fr: 'Température eau chaude en bas',
      sv: 'Varmvattentemperatur nedre',
      pl: 'Temperatura ciepłej wody na dole',
    }, {
      preventTag: true,
    })],
  },
  [PATHS.HOT_WATER_MIDDLE_TEMP]: {
    capabilities: [HOT_WATER_MIDDLE],
  },
  [PATHS.HOT_WATER_MIDDLE_TEMP_STORAGE]: {
    fallbackFor: PATHS.HOT_WATER_MIDDLE_TEMP,
    capabilities: [HOT_WATER_MIDDLE],
  },
  // Usually the same value as the main cylinder sensor, so only with the diagnostic values
  [PATHS.HOT_WATER_TOP_TEMP]: {
    group: 'diagnostic',
    capabilities: [createTemperatureCapability('hotWaterTop', {
      en: 'Hot water top temperature',
      de: 'Warmwassertemperatur oben',
      nl: 'Warmwatertemperatuur boven',
      fr: 'Température eau chaude en haut',
      sv: 'Varmvattentemperatur övre',
      pl: 'Temperatura ciepłej wody na górze',
    }, {
      preventTag: true,
    })],
  },
  [PATHS.COMPRESSOR_INLET_TEMP]: {
    requireRole: 'type:heatpump',
    group: 'diagnostic',
    capabilities: [createTemperatureCapability('compressorInlet', {
      en: 'Compressor inlet temperature',
      de: 'Verdichter Eintrittstemperatur',
      nl: 'Compressor inlaattemperatuur',
      fr: 'Température entrée compresseur',
      sv: 'Kompressor inloppstemperatur',
      pl: 'Temperatura na wlocie sprężarki',
    }, {
      preventTag: true,
    })],
  },
  [PATHS.COMPRESSOR_OUTLET_TEMP]: {
    requireRole: 'type:heatpump',
    group: 'diagnostic',
    capabilities: [createTemperatureCapability('compressorOutlet', {
      en: 'Compressor outlet temperature',
      de: 'Verdichter Austrittstemperatur',
      nl: 'Compressor uitlaattemperatuur',
      fr: 'Température sortie compresseur',
      sv: 'Kompressor utloppstemperatur',
      pl: 'Temperatura na wylocie sprężarki',
    }, {
      preventTag: true,
    })],
  },
  [PATHS.COMPRESSOR_AMBIENT_TEMP]: {
    requireRole: 'type:heatpump',
    group: 'diagnostic',
    capabilities: [createTemperatureCapability('compressorAmbient', {
      en: 'Compressor ambient temperature',
      de: 'Verdichter Umgebungstemperatur',
      nl: 'Compressor omgevingstemperatuur',
      fr: 'Température ambiante compresseur',
      sv: 'Kompressor omgivningstemperatur',
      pl: 'Temperatura otoczenia sprężarki',
    }, {
      preventTag: true,
    })],
  },
};

module.exports = { PATHS, FEATURES };
