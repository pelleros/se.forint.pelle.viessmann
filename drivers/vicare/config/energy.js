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

// Energy, efficiency and statistics: the device's own power reading, the heat it produces now,
// Viessmann's consumption figures for today so far and for yesterday, coefficients of
// performance and the seasonal efficiency figures, and the starts and hours counters of the
// compressor, the burner, the heating rod and the fuel cell, with the daily figures derived from
// the first two.
//
// Capabilities marked `computed` get their value from computedValues.js instead of straight from
// `propertyPath` (the property they are computed from): a unit conversion, a day the figure
// belongs to, or a difference of a counter since midnight. Without a sound basis the value is
// empty (null), never estimated.

/** @typedef {import('./types').CapabilityConfig} CapabilityConfig */
/** @typedef {import('./types').Translated} Translated */

const {
  createCopCapability, createStatisticsCapabilities, createFuelCellStatisticsCapabilities, STARTS_COUNTER, HOURS_COUNTER,
  CAPABILITY_TEMPLATES,
} = require('./templates');
const { isOutdoorUnit } = require('../heatPumpParts');

/** @type {import('./types').ConfigModule['PATHS']} */
const PATHS = {
  COMPRESSOR_STATS: 'heating.compressors.0.statistics',
  COP_TOTAL: 'heating.cop.total',
  COP_HEATING: 'heating.cop.heating',
  COP_DHW: 'heating.cop.dhw',
  BURNER_STATS: 'heating.burners.0.statistics',
  FUEL_CELL_STATS: 'fuelCell.statistics',
  POWER_CONSUMPTION: 'heating.power.consumption.current',
  INVERTER_POWER: 'heating.inverters.0.sensors.power.output',
  ELECTRICITY_TOTAL: 'heating.power.consumption.total',
  ELECTRICITY_HEATING: 'heating.power.consumption.heating',
  ELECTRICITY_DHW: 'heating.power.consumption.dhw',
  GAS_TOTAL: 'heating.gas.consumption.total',
  GAS_HEATING: 'heating.gas.consumption.heating',
  GAS_DHW: 'heating.gas.consumption.dhw',
  HEAT_OUTPUT: 'heating.heat.production.current',
  SPF_TOTAL: 'heating.spf.total',
  SPF_HEATING: 'heating.spf.heating',
  SPF_DHW: 'heating.spf.dhw',
  HEATING_ROD_STATS: 'heating.heatingRod.statistics',
  COMPRESSOR_LOAD_CLASSES: 'heating.compressors.0.statistics.load',
  HEATING_ROD_RUNTIME: 'heating.heatingRod.runtime',
};

// Values that new capabilities log in Insights and offer as Flow tags
const LOGGED = { preventInsights: false, preventTag: false };
const COUNTER = CAPABILITY_TEMPLATES.counter;

/**
 * The device's electrical power in W, from its own reading (kW or W in the response).
 * @param {Translated} title
 * @returns {CapabilityConfig}
 */
const powerCapability = (title) => ({
  capabilityName: 'measure_power',
  propertyPath: 'value.value',
  computed: 'power',
  capabilityOptions: {
    title,
    units: 'W',
    decimals: 0,
    ...LOGGED,
  },
});

/**
 * The heat the device produces now, in W (the response gives kW). Its own capability, not
 * measure_power: Homey Energy would count measure_power as electricity the device uses.
 * @type {CapabilityConfig}
 */
const HEAT_OUTPUT = {
  capabilityName: 'measure_heat_output',
  propertyPath: 'value.value',
  computed: 'power',
  capabilityOptions: {
    title: {
      en: 'Heat output', de: 'Wärmeleistung', nl: 'Warmteafgifte', fr: 'Puissance thermique', sv: 'Värmeeffekt', pl: 'Moc grzewcza',
    },
    units: 'W',
    decimals: 0,
    ...LOGGED,
  },
};

// Seasonal efficiency figures, averages over a season or year that change slowly. They are not a
// coefficient of performance now, so they have their own capabilities. A part that has not run
// yet (heating on a unit that has only made hot water) reports 0, which is shown as no value.
const NOT_RUN_YET = { 0: null };

/**
 * A seasonal performance factor: `measure_spf_number.<part>`. The app reads `heating.spf.*` only;
 * Viessmann's documentation lists `heating.scop.*` as deprecated and replaced by these.
 * @param {'total' | 'heating' | 'dhw'} part
 * @param {Translated} title
 * @returns {CapabilityConfig}
 */
const seasonalCapability = (part, title) => ({
  capabilityName: `measure_spf_number.${part}`,
  propertyPath: 'value.value',
  valueMapping: NOT_RUN_YET,
  capabilityOptions: {
    title,
    decimals: 1,
    ...LOGGED,
  },
});

const SEASONAL_TITLES = {
  spf: {
    total: {
      en: 'SPF total',
      de: 'JAZ gesamt',
      nl: 'SPF totaal',
      fr: 'SPF total',
      sv: 'SPF totalt',
      pl: 'SPF',
    },
    heating: {
      en: 'SPF heating',
      de: 'JAZ Heizen',
      nl: 'SPF verwarming',
      fr: 'SPF chauffage',
      sv: 'SPF värme',
      pl: 'SPF dla ogrzewania',
    },
    dhw: {
      en: 'SPF hot water',
      de: 'JAZ Warmwasser',
      nl: 'SPF warm water',
      fr: 'SPF eau chaude',
      sv: 'SPF varmvatten',
      pl: 'SPF dla cwu',
    },
  },
};

// The heating rod's counters, like the compressor's
const HEATING_ROD_STATISTICS = [
  {
    capabilityName: 'measure_heatingrod_number.heatingRodHours',
    propertyPath: 'hours.value',
    capabilityOptions: {
      title: {
        en: 'Heating rod runtime',
        de: 'Heizstab Laufzeit',
        nl: 'Looptijd elektrisch element',
        fr: 'Durée de marche résistance électrique',
        sv: 'Elpatron drifttid',
        pl: 'Godziny pracy grzałki elektrycznej',
      },
      ...HOURS_COUNTER,
      ...COUNTER,
    },
  },
  {
    capabilityName: 'measure_heatingrod_number.heatingRodStarts',
    propertyPath: 'starts.value',
    capabilityOptions: {
      title: {
        en: 'Heating rod starts',
        de: 'Heizstab Starts',
        nl: 'Starts elektrisch element',
        fr: 'Démarrages résistance électrique',
        sv: 'Elpatron starter',
        pl: 'Starty grzałki elektrycznej',
      },
      ...STARTS_COUNTER,
      ...COUNTER,
    },
  },
];

// The compressor's hours per load class, in the diagnostic group, as reported: never added up or
// compared with the compressor's runtime
const LOAD_CLASS_TITLES = {
  en: 'Compressor runtime load class',
  de: 'Verdichter Laufzeit Lastklasse',
  nl: 'Looptijd compressor belastingsklasse',
  fr: 'Durée de marche compresseur classe de charge',
  sv: 'Kompressor drifttid lastklass',
  pl: 'Godziny pracy sprężarki klasa obciążenia',
};
const LOAD_CLASSES = ['One', 'Two', 'Three', 'Four', 'Five'].map((word, index) => ({
  capabilityName: `measure_compressor_number.compressorHoursLoadClass${index + 1}`,
  propertyPath: `hoursLoadClass${word}.value`,
  capabilityOptions: {
    title: Object.fromEntries(Object.entries(LOAD_CLASS_TITLES).map(([language, title]) => [language, `${title} ${index + 1}`])),
    ...HOURS_COUNTER,
    ...COUNTER,
  },
}));

// The heating rod's runtime per stage, in the diagnostic group: reported in seconds, shown in hours
const HEATING_ROD_STAGE_TITLES = {
  en: 'Heating rod runtime stage',
  de: 'Heizstab Laufzeit Stufe',
  nl: 'Looptijd elektrisch element trap',
  fr: 'Durée de marche résistance électrique étage',
  sv: 'Elpatron drifttid steg',
  pl: 'Godziny pracy grzałki elektrycznej stopień',
};
const HEATING_ROD_STAGES = ['One', 'Two'].map((word, index) => ({
  capabilityName: `measure_heatingrod_number.heatingRodHoursStage${index + 1}`,
  propertyPath: `level${word}.value`,
  computed: 'hoursFromSeconds',
  capabilityOptions: {
    title: Object.fromEntries(Object.entries(HEATING_ROD_STAGE_TITLES).map(([language, title]) => [language, `${title} ${index + 1}`])),
    ...HOURS_COUNTER,
    decimals: 1,
    ...COUNTER,
  },
}));

/**
 * Viessmann's figure for today's consumption so far or for yesterday's, from the day values of a
 * consumption feature; also the solar yield's, from its production feature (solar.js). The unit is
 * the one the response gives (electricity and solar yield in kWh; gas in m³ or kWh).
 * @param {'consumptionToday' | 'consumptionYesterday'} computed
 * @returns {(capabilityName: string, title: Translated, units: string) => CapabilityConfig} with
 *   `units` the usual unit, which the response's unit replaces on the device
 */
const consumptionCapability = (computed) => (capabilityName, title, units) => ({
  capabilityName,
  propertyPath: 'day.value',
  computed,
  capabilityOptions: {
    title,
    units,
    decimals: 1,
    ...LOGGED,
  },
});
const todayCapability = consumptionCapability('consumptionToday');
const yesterdayCapability = consumptionCapability('consumptionYesterday');

// Titles of the daily figures of a compressor or burner, per language
const DAILY_TITLES = {
  compressor: {
    startsToday: {
      en: 'Starts today (compressor)',
      de: 'Starts heute (Verdichter)',
      nl: 'Starts vandaag (compressor)',
      fr: 'Démarrages aujourd\'hui (compresseur)',
      sv: 'Starter i dag (kompressor)',
      pl: 'Starty dziś (sprężarka)',
    },
    startsYesterday: {
      en: 'Starts yesterday (compressor)',
      de: 'Starts gestern (Verdichter)',
      nl: 'Starts gisteren (compressor)',
      fr: 'Démarrages hier (compresseur)',
      sv: 'Starter i går (kompressor)',
      pl: 'Starty wczoraj (sprężarka)',
    },
    startsLastHour: {
      en: 'Starts in the last hour (compressor)',
      de: 'Starts in der letzten Stunde (Verdichter)',
      nl: 'Starts in het afgelopen uur (compressor)',
      fr: 'Démarrages dans la dernière heure (compresseur)',
      sv: 'Starter senaste timmen (kompressor)',
      pl: 'Starty w ostatniej godzinie (sprężarka)',
    },
    runtimePerStartYesterday: {
      en: 'Run time per start yesterday (compressor)',
      de: 'Laufzeit pro Start gestern (Verdichter)',
      nl: 'Looptijd per start gisteren (compressor)',
      fr: 'Durée de marche par démarrage hier (compresseur)',
      sv: 'Gångtid per start i går (kompressor)',
      pl: 'Czas pracy na start wczoraj (sprężarka)',
    },
  },
  burner: {
    startsToday: {
      en: 'Starts today (burner)',
      de: 'Starts heute (Brenner)',
      nl: 'Starts vandaag (brander)',
      fr: 'Démarrages aujourd\'hui (brûleur)',
      sv: 'Starter i dag (brännare)',
      pl: 'Starty dziś (palnik)',
    },
    startsYesterday: {
      en: 'Starts yesterday (burner)',
      de: 'Starts gestern (Brenner)',
      nl: 'Starts gisteren (brander)',
      fr: 'Démarrages hier (brûleur)',
      sv: 'Starter i går (brännare)',
      pl: 'Starty wczoraj (palnik)',
    },
    startsLastHour: {
      en: 'Starts in the last hour (burner)',
      de: 'Starts in der letzten Stunde (Brenner)',
      nl: 'Starts in het afgelopen uur (brander)',
      fr: 'Démarrages dans la dernière heure (brûleur)',
      sv: 'Starter senaste timmen (brännare)',
      pl: 'Starty w ostatniej godzinie (palnik)',
    },
    runtimePerStartYesterday: {
      en: 'Run time per start yesterday (burner)',
      de: 'Laufzeit pro Start gestern (Brenner)',
      nl: 'Looptijd per start gisteren (brander)',
      fr: 'Durée de marche par démarrage hier (brûleur)',
      sv: 'Gångtid per start i går (brännare)',
      pl: 'Czas pracy na start wczoraj (palnik)',
    },
  },
};

/**
 * Starts today, yesterday and in the last hour, and the average run time per start yesterday,
 * of a compressor or burner: differences of its starts and hours counters (`computed` names the
 * figure, `propertyPath` the counter it comes from).
 * @param {'compressor' | 'burner'} prefix
 * @returns {CapabilityConfig[]}
 */
const createDailyStatisticsCapabilities = (prefix) => {
  const titles = DAILY_TITLES[prefix];
  const starts = (name, kind) => ({
    capabilityName: `measure_${prefix}_number.${prefix}${name}`,
    propertyPath: 'starts.value',
    computed: kind,
    capabilityOptions: {
      title: titles[kind], ...STARTS_COUNTER, ...LOGGED,
    },
  });
  return [
    starts('StartsToday', 'startsToday'),
    starts('StartsYesterday', 'startsYesterday'),
    starts('StartsLastHour', 'startsLastHour'),
    {
      capabilityName: `measure_${prefix}_number.${prefix}RuntimePerStartYesterday`,
      propertyPath: 'hours.value',
      computed: 'runtimePerStartYesterday',
      capabilityOptions: {
        title: titles.runtimePerStartYesterday, units: 'min', decimals: 0, ...LOGGED,
      },
    },
  ];
};

/** @type {import('./types').ConfigModule['FEATURES']} */
const FEATURES = {
  [PATHS.COMPRESSOR_STATS]: {
    requireRole: 'type:heatpump',
    capabilities: [
      ...createStatisticsCapabilities('compressor', {
        runtime: {
          en: 'Compressor runtime', de: 'Verdichter Laufzeit', nl: 'Looptijd compressor', fr: 'Durée de marche compresseur', sv: 'Kompressor drifttid', pl: 'Godziny pracy sprężarki',
        },
        starts: {
          en: 'Compressor starts', de: 'Verdichter Starts', nl: 'Starts compressor', fr: 'Démarrages compresseur', sv: 'Kompressor starter', pl: 'Starty sprężarki',
        },
      }),
      ...createDailyStatisticsCapabilities('compressor'),
    ],
  },
  // The heat pump's own long-term averages, which change slowly: the titles say so, so that they
  // are not read as the efficiency right now
  [PATHS.COP_TOTAL]: {
    capabilities: [createCopCapability('total', {
      en: 'COP total (average)', de: 'COP gesamt (Mittelwert)', nl: 'COP totaal (gemiddeld)', fr: 'COP total (moyenne)', sv: 'COP totalt (medel)', pl: 'COP systemu (średnia)',
    })],
  },
  [PATHS.COP_HEATING]: {
    capabilities: [createCopCapability('heating', {
      en: 'COP heating (average)', de: 'COP Heizen (Mittelwert)', nl: 'COP verwarming (gemiddeld)', fr: 'COP chauffage (moyenne)', sv: 'COP värme (medel)', pl: 'COP dla ogrzewania (średnia)',
    })],
  },
  [PATHS.COP_DHW]: {
    capabilities: [createCopCapability('dhw', {
      en: 'COP hot water (average)', de: 'COP Warmwasser (Mittelwert)', nl: 'COP warm water (gemiddeld)', fr: 'COP eau chaude (moyenne)', sv: 'COP varmvatten (medel)', pl: 'COP dla cwu (średnia)',
    })],
  },
  [PATHS.HEAT_OUTPUT]: {
    capabilities: [HEAT_OUTPUT],
  },
  [PATHS.SPF_TOTAL]: {
    capabilities: [seasonalCapability('total', SEASONAL_TITLES.spf.total)],
  },
  [PATHS.SPF_HEATING]: {
    capabilities: [seasonalCapability('heating', SEASONAL_TITLES.spf.heating)],
  },
  [PATHS.SPF_DHW]: {
    capabilities: [seasonalCapability('dhw', SEASONAL_TITLES.spf.dhw)],
  },
  [PATHS.HEATING_ROD_STATS]: {
    capabilities: HEATING_ROD_STATISTICS,
  },
  [PATHS.COMPRESSOR_LOAD_CLASSES]: {
    requireRole: 'type:heatpump',
    group: 'diagnostic',
    capabilities: LOAD_CLASSES,
  },
  [PATHS.HEATING_ROD_RUNTIME]: {
    group: 'diagnostic',
    capabilities: HEATING_ROD_STAGES,
  },
  [PATHS.BURNER_STATS]: {
    capabilities: [
      ...createStatisticsCapabilities('burner', {
        runtime: {
          en: 'Burner runtime', de: 'Brenner Laufzeit', nl: 'Looptijd brander', fr: 'Durée de marche brûleur', sv: 'Brännare drifttid', pl: 'Godziny pracy palnika',
        },
        starts: {
          en: 'Burner starts', de: 'Brenner Starts', nl: 'Starts brander', fr: 'Démarrages brûleur', sv: 'Brännare starter', pl: 'Starty palnika',
        },
      }),
      ...createDailyStatisticsCapabilities('burner'),
    ],
  },
  [PATHS.FUEL_CELL_STATS]: {
    capabilities: createFuelCellStatisticsCapabilities(),
  },
  // Homey Energy shows the device from its measure_power. The inverter's output is the second
  // choice, on devices that report no consumption of their own: the compressor's power only, which
  // its title says. An outdoor unit never gets it (undefined: not added, and not taken from a
  // device that has it): its system controller has the consumption of the whole heat pump, and
  // Homey Energy would count the compressor twice
  [PATHS.POWER_CONSUMPTION]: {
    capabilities: [powerCapability({
      en: 'Power consumption', de: 'Leistungsaufnahme', nl: 'Opgenomen vermogen', fr: 'Puissance consommée', sv: 'Effektförbrukning', pl: 'Pobór mocy',
    })],
  },
  [PATHS.INVERTER_POWER]: {
    fallbackFor: PATHS.POWER_CONSUMPTION,
    capabilities: [{
      ...powerCapability({
        en: 'Power consumption (compressor)',
        de: 'Leistungsaufnahme (Verdichter)',
        nl: 'Opgenomen vermogen (compressor)',
        fr: 'Puissance consommée (compresseur)',
        sv: 'Effektförbrukning (kompressor)',
        pl: 'Pobór mocy (sprężarka)',
      }),
      available: ({ features }) => (isOutdoorUnit(features) ? undefined : true),
    }],
  },
  [PATHS.ELECTRICITY_TOTAL]: {
    capabilities: [
      yesterdayCapability('measure_electricity_yesterday.total', {
        en: 'Electricity yesterday (Viessmann)',
        de: 'Strom gestern (Viessmann)',
        nl: 'Stroom gisteren (Viessmann)',
        fr: 'Électricité hier (Viessmann)',
        sv: 'El i går (Viessmann)',
        pl: 'Prąd wczoraj (Viessmann)',
      }, 'kWh'),
      todayCapability('measure_electricity_today.total', {
        en: 'Electricity today (Viessmann)',
        de: 'Strom heute (Viessmann)',
        nl: 'Stroom vandaag (Viessmann)',
        fr: 'Électricité aujourd\'hui (Viessmann)',
        sv: 'El i dag (Viessmann)',
        pl: 'Prąd dziś (Viessmann)',
      }, 'kWh'),
    ],
  },
  [PATHS.ELECTRICITY_HEATING]: {
    capabilities: [
      yesterdayCapability('measure_electricity_yesterday.heating', {
        en: 'Electricity yesterday, heating (Viessmann)',
        de: 'Strom gestern, Heizen (Viessmann)',
        nl: 'Stroom gisteren, verwarming (Viessmann)',
        fr: 'Électricité hier, chauffage (Viessmann)',
        sv: 'El i går, värme (Viessmann)',
        pl: 'Prąd wczoraj, ogrzewanie (Viessmann)',
      }, 'kWh'),
      todayCapability('measure_electricity_today.heating', {
        en: 'Electricity today, heating (Viessmann)',
        de: 'Strom heute, Heizen (Viessmann)',
        nl: 'Stroom vandaag, verwarming (Viessmann)',
        fr: 'Électricité aujourd\'hui, chauffage (Viessmann)',
        sv: 'El i dag, värme (Viessmann)',
        pl: 'Prąd dziś, ogrzewanie (Viessmann)',
      }, 'kWh'),
    ],
  },
  [PATHS.ELECTRICITY_DHW]: {
    capabilities: [
      yesterdayCapability('measure_electricity_yesterday.hotWater', {
        en: 'Electricity yesterday, hot water (Viessmann)',
        de: 'Strom gestern, Warmwasser (Viessmann)',
        nl: 'Stroom gisteren, warm water (Viessmann)',
        fr: 'Électricité hier, eau chaude (Viessmann)',
        sv: 'El i går, varmvatten (Viessmann)',
        pl: 'Prąd wczoraj, cwu (Viessmann)',
      }, 'kWh'),
      todayCapability('measure_electricity_today.hotWater', {
        en: 'Electricity today, hot water (Viessmann)',
        de: 'Strom heute, Warmwasser (Viessmann)',
        nl: 'Stroom vandaag, warm water (Viessmann)',
        fr: 'Électricité aujourd\'hui, eau chaude (Viessmann)',
        sv: 'El i dag, varmvatten (Viessmann)',
        pl: 'Prąd dziś, cwu (Viessmann)',
      }, 'kWh'),
    ],
  },
  [PATHS.GAS_TOTAL]: {
    capabilities: [
      yesterdayCapability('measure_gas_yesterday.total', {
        en: 'Gas yesterday (Viessmann)',
        de: 'Gas gestern (Viessmann)',
        nl: 'Gas gisteren (Viessmann)',
        fr: 'Gaz hier (Viessmann)',
        sv: 'Gas i går (Viessmann)',
        pl: 'Gaz wczoraj (Viessmann)',
      }, 'm³'),
      todayCapability('measure_gas_today.total', {
        en: 'Gas today (Viessmann)',
        de: 'Gas heute (Viessmann)',
        nl: 'Gas vandaag (Viessmann)',
        fr: 'Gaz aujourd\'hui (Viessmann)',
        sv: 'Gas i dag (Viessmann)',
        pl: 'Gaz dziś (Viessmann)',
      }, 'm³'),
    ],
  },
  [PATHS.GAS_HEATING]: {
    capabilities: [
      yesterdayCapability('measure_gas_yesterday.heating', {
        en: 'Gas yesterday, heating (Viessmann)',
        de: 'Gas gestern, Heizen (Viessmann)',
        nl: 'Gas gisteren, verwarming (Viessmann)',
        fr: 'Gaz hier, chauffage (Viessmann)',
        sv: 'Gas i går, värme (Viessmann)',
        pl: 'Gaz wczoraj, ogrzewanie (Viessmann)',
      }, 'm³'),
      todayCapability('measure_gas_today.heating', {
        en: 'Gas today, heating (Viessmann)',
        de: 'Gas heute, Heizen (Viessmann)',
        nl: 'Gas vandaag, verwarming (Viessmann)',
        fr: 'Gaz aujourd\'hui, chauffage (Viessmann)',
        sv: 'Gas i dag, värme (Viessmann)',
        pl: 'Gaz dziś, ogrzewanie (Viessmann)',
      }, 'm³'),
    ],
  },
  [PATHS.GAS_DHW]: {
    capabilities: [
      yesterdayCapability('measure_gas_yesterday.hotWater', {
        en: 'Gas yesterday, hot water (Viessmann)',
        de: 'Gas gestern, Warmwasser (Viessmann)',
        nl: 'Gas gisteren, warm water (Viessmann)',
        fr: 'Gaz hier, eau chaude (Viessmann)',
        sv: 'Gas i går, varmvatten (Viessmann)',
        pl: 'Gaz wczoraj, cwu (Viessmann)',
      }, 'm³'),
      todayCapability('measure_gas_today.hotWater', {
        en: 'Gas today, hot water (Viessmann)',
        de: 'Gas heute, Warmwasser (Viessmann)',
        nl: 'Gas vandaag, warm water (Viessmann)',
        fr: 'Gaz aujourd\'hui, eau chaude (Viessmann)',
        sv: 'Gas i dag, varmvatten (Viessmann)',
        pl: 'Gaz dziś, cwu (Viessmann)',
      }, 'm³'),
    ],
  },
};

module.exports = {
  PATHS, FEATURES, todayCapability, yesterdayCapability,
};
