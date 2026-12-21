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

// Heating programs and hot water settings: the program picker (normal, reduced, comfort, eco),
// the set points of the reduced and comfort programs, the holiday program, the hot water mode
// and the hot water hysteresis. The normal program's set point is in thermostat.js.

const { createThermostatCapability } = require('./templates');
const { PATHS: THERMOSTAT_PATHS } = require('./thermostat');

/** @type {import('./types').ConfigModule['PATHS']} */
const PATHS = {
  HEATING_CIRCUIT_0_PROGRAM: 'heating.circuits.0.operating.programs.active',
  HEATING_CIRCUIT_0_REDUCED: 'heating.circuits.0.operating.programs.reduced',
  HEATING_CIRCUIT_0_COMFORT: 'heating.circuits.0.operating.programs.comfort',
  // Newer (E3) devices name the reduced and comfort programs this way
  HEATING_CIRCUIT_0_REDUCED_E3: 'heating.circuits.0.operating.programs.reducedHeating',
  HEATING_CIRCUIT_0_COMFORT_E3: 'heating.circuits.0.operating.programs.comfortHeating',
  // Only switched on and off (activate/deactivate); polled for whether it is on
  HEATING_CIRCUIT_0_ECO: 'heating.circuits.0.operating.programs.eco',
  HOLIDAY: 'heating.operating.programs.holiday',
  HOT_WATER_MODE: 'heating.dhw.operating.modes.active',
  HOT_WATER_HYSTERESIS: 'heating.dhw.temperature.hysteresis',
};

const ECO_PROGRAM = PATHS.HEATING_CIRCUIT_0_ECO;

/**
 * A program's set point: `target_temperature.<name>` from the program's temperature.
 * @param {string} name
 * @param {Record<string, string>} title
 */
const programTarget = (name, title) => createThermostatCapability(name, title, {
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

// Titled like the normal program's room set point (target_temperature in config/thermostat.js)
const REDUCED_TARGET = programTarget('heatingReduced', {
  en: 'Room – Reduced', de: 'Raum – Reduziert', nl: 'Kamer – Verlaagd', fr: 'Ambiance – Réduit', sv: 'Rum – Sänkt', pl: 'Pomieszczenie – Zredukowana',
});
const COMFORT_TARGET = programTarget('heatingComfort', {
  en: 'Room – Comfort', de: 'Raum – Komfort', nl: 'Kamer – Comfort', fr: 'Ambiance – Confort', sv: 'Rum – Komfort', pl: 'Pomieszczenie – Komfortowa',
});

// The programs the picker offers, each with the feature paths that stand for it on a device
// (older and newer naming) and the program ids the device reports as active for it
const PROGRAMS = [
  {
    id: 'normal',
    title: {
      en: 'Normal', de: 'Normal', nl: 'Normaal', fr: 'Normal', sv: 'Normal', pl: 'Normalny',
    },
    paths: [THERMOSTAT_PATHS.HEATING_CIRCUIT_0_TARGET, THERMOSTAT_PATHS.HEATING_CIRCUIT_0_TARGET_E3],
    active: ['normal', 'normalHeating'],
  },
  {
    id: 'reduced',
    title: {
      en: 'Reduced', de: 'Reduziert', nl: 'Verlaagd', fr: 'Réduit', sv: 'Sänkt', pl: 'Zredukowany',
    },
    paths: [PATHS.HEATING_CIRCUIT_0_REDUCED, PATHS.HEATING_CIRCUIT_0_REDUCED_E3],
    active: ['reduced', 'reducedHeating'],
  },
  {
    id: 'comfort',
    title: {
      en: 'Comfort', de: 'Komfort', nl: 'Comfort', fr: 'Confort', sv: 'Komfortdrift', pl: 'Komfortowy',
    },
    paths: [PATHS.HEATING_CIRCUIT_0_COMFORT, PATHS.HEATING_CIRCUIT_0_COMFORT_E3],
    active: ['comfort', 'comfortHeating'],
  },
  {
    id: 'eco',
    title: {
      en: 'Eco', de: 'Eco', nl: 'Eco', fr: 'Éco', sv: 'Spardrift', pl: 'Eko',
    },
    paths: [ECO_PROGRAM],
    active: ['eco'],
  },
];

/**
 * The programs a device with these stored features has.
 * @param {string[] | undefined} features
 */
const programsFor = (features) => PROGRAMS.filter((program) => program.paths.some((path) => (features || []).includes(path)));

/**
 * The stored path of a program on the device, or undefined.
 * @param {string} id
 * @param {string[] | undefined} features
 */
const programPath = (id, features) => PROGRAMS.find((program) => program.id === id)?.paths
  .find((path) => (features || []).includes(path));

/** @param {{ id: string, title: Record<string, string> }} program */
const asValue = ({ id, title }) => ({ id, title });

// The programs the app switches on and off by command; normal and reduced follow the time program
const SWITCHED = ['comfort', 'eco'];

/**
 * The commands of a program's feature on the device, or undefined when they are not known.
 * @param {string} id
 * @param {import('./types').DeviceContext} context
 * @returns {Record<string, any> | undefined}
 */
function programCommands(id, context) {
  const path = programPath(id, context.features);
  return path ? context.commandMetadata?.[path] : undefined;
}

/**
 * Whether the device has a switched program (comfort, eco) without the command that switches it
 * on: the picker neither offers nor shows it. Unknown commands count as having it.
 * @param {string} id
 * @param {import('./types').DeviceContext} context
 */
function lacksSwitchOn(id, context) {
  const commands = programCommands(id, context);
  return SWITCHED.includes(id) && commands !== undefined && !commands.activate;
}

/**
 * Whether the app can switch a program now: it has `activate`, and the device's last commands do
 * not report both switching it on and off as impossible (in a forced operating mode, or for a
 * comfort program that follows the time program on some devices).
 * @param {string} id
 * @param {import('./types').DeviceContext} context
 */
function isSwitchable(id, context) {
  if (!programPath(id, context.features) || lacksSwitchOn(id, context)) return false;
  const commands = programCommands(id, context);
  if (!commands) return true;
  const offBlocked = !commands.deactivate || commands.deactivate.isExecutable === false;
  return !(commands.activate.isExecutable === false && offBlocked);
}

/**
 * The picker's options on a device: the programs it has, without those it cannot switch on, and
 * whether it offers them to choose (`setable`: while the app can switch comfort or eco; otherwise
 * it only shows the program running). `setable` follows the commands of each poll
 * (`followsCommands`).
 * @param {import('./types').DeviceContext} context
 * @returns {{ values: { id: string, title: Record<string, string> }[], setable: boolean }}
 */
function programOptions(context) {
  return {
    values: programsFor(context.features).filter((program) => !lacksSwitchOn(program.id, context)).map(asValue),
    setable: SWITCHED.some((id) => isSwitchable(id, context)),
  };
}

/**
 * The programs a Flow can switch the device to now: comfort and eco where the app can switch them
 * (isSwitchable), and normal and reduced (which end comfort or eco) where it can switch one of
 * them; none where the program only follows the time program.
 * @param {import('./types').DeviceContext} context
 * @returns {string[]}
 */
function choosablePrograms(context) {
  const switchable = SWITCHED.filter((id) => isSwitchable(id, context));
  if (switchable.length === 0) return [];
  return programsFor(context.features).map((program) => program.id)
    .filter((id) => !SWITCHED.includes(id) || switchable.includes(id));
}

/**
 * The program the picker shows: eco or comfort while its own feature reports it on (and the app
 * can switch it on), since the active program can name another one meanwhile (reduced while eco
 * is on), and choosing normal or reduced must then still end it; otherwise the active program.
 * Another active program (standby, holiday, fixed, ...), or one the picker does not have
 * (programOptions), shows as no program; undefined (the last value stays) while neither can be
 * read.
 * @param {import('./types').FeatureReader} read
 * @param {import('./types').DeviceContext} context
 * @returns {string | null | undefined}
 */
function shownProgram(read, context) {
  for (const id of ['eco', 'comfort']) {
    const on = PROGRAMS.find((program) => program.id === id)?.paths.some((path) => read(path, 'active.value') === true);
    if (on && !lacksSwitchOn(id, context)) return id;
  }
  const active = read(PATHS.HEATING_CIRCUIT_0_PROGRAM, 'value.value');
  if (typeof active !== 'string') return undefined;
  const id = PROGRAMS.find((program) => program.active.includes(active))?.id ?? null;
  return id !== null && lacksSwitchOn(id, context) ? null : id;
}

/**
 * The commands that switch the picker to a program. Comfort and eco are switched on and off;
 * switching one on first switches the other off. Normal and reduced follow the device's time
 * program: choosing one ends comfort or eco, which hands control back to the time program; the
 * one the device shows needs nothing while that is current (not `context.shownMayBeBehind`), and
 * otherwise is refused, since which program to end cannot be told. A program without the command
 * that switches it on is refused with the user's text; whether the command can run now is checked
 * when it is sent (commands.js). Each command says that it switches its program's feature on or
 * off (`active`), so that the device shows that program on or off until the next poll, also when
 * another write derives the program again before it (shownProgram).
 * @param {string} value
 * @param {import('./types').DeviceContext} context
 * @returns {import('./types').DerivedWrite}
 */
function switchProgram(value, context) {
  const features = context.features || [];
  const current = context.currentValue?.('thermostat_mode.heatingProgram');
  /** @type {import('./types').DerivedWrite['commands']} */
  const commands = [];
  /** @param {string} id @param {'activate' | 'deactivate'} command */
  const add = (id, command) => {
    const path = programPath(id, features);
    if (!path) throw Object.assign(new Error(`This device has no ${id} program`), { code: 'program_not_available' });
    commands.push({
      path, command, parameters: {}, properties: { 'active.value': command === 'activate' },
    });
  };
  if (value === 'comfort' || value === 'eco') {
    if (programPath(value, features) && lacksSwitchOn(value, context)) {
      throw Object.assign(new Error(`This device does not let the app switch on its ${value} program`), { code: 'program_not_switchable' });
    }
    const other = value === 'comfort' ? 'eco' : 'comfort';
    if (current === other) add(other, 'deactivate');
    add(value, 'activate');
    return { commands, values: { 'thermostat_mode.heatingProgram': value } };
  }
  if (value === 'normal' || value === 'reduced') {
    if (value === current && !context.shownMayBeBehind) return { commands, values: {} };
    if (current !== 'comfort' && current !== 'eco') {
      throw Object.assign(new Error(`The ${value} program follows the device's time program and cannot be chosen directly`), {
        code: 'program_follows_schedule',
      });
    }
    add(current, 'deactivate');
    // The time program decides what comes next: until the next poll shows it, the active program
    // as last polled (on some devices it names the time program's level while comfort or eco is
    // on, on others that program itself)
    return { commands, values: {} };
  }
  throw new Error(`Unknown program: ${value}`);
}

/** @type {import('./types').ConfigModule['FEATURES']} */
const FEATURES = {
  // Read by the program picker below
  [PATHS.HEATING_CIRCUIT_0_PROGRAM]: {
    capabilities: [],
  },
  [PATHS.HEATING_CIRCUIT_0_REDUCED]: {
    capabilities: [REDUCED_TARGET],
  },
  [PATHS.HEATING_CIRCUIT_0_COMFORT]: {
    capabilities: [COMFORT_TARGET],
  },
  [PATHS.HEATING_CIRCUIT_0_REDUCED_E3]: {
    fallbackFor: PATHS.HEATING_CIRCUIT_0_REDUCED,
    capabilities: [REDUCED_TARGET],
  },
  [PATHS.HEATING_CIRCUIT_0_COMFORT_E3]: {
    fallbackFor: PATHS.HEATING_CIRCUIT_0_COMFORT,
    capabilities: [COMFORT_TARGET],
  },
  // Read by the program picker below
  [PATHS.HEATING_CIRCUIT_0_ECO]: {
    capabilities: [],
  },
  [PATHS.HOLIDAY]: {
    capabilities: [{
      capabilityName: 'measure_holiday_active',
      propertyPath: 'active.value',
      capabilityOptions: {
        title: {
          en: 'Holiday program', de: 'Urlaubsprogramm', nl: 'Vakantieprogramma', fr: 'Programme vacances', sv: 'Semesterprogram', pl: 'Program wakacyjny',
        },
        titleTrue: {
          en: 'Active', de: 'Aktiv', nl: 'Actief', fr: 'Actif', sv: 'Aktivt', pl: 'Aktywny',
        },
        titleFalse: {
          en: 'Off', de: 'Aus', nl: 'Uit', fr: 'Arrêt', sv: 'Av', pl: 'Wył',
        },
        insightsTitleTrue: {
          en: 'Holiday program started',
          de: 'Urlaubsprogramm gestartet',
          nl: 'Vakantieprogramma gestart',
          fr: 'Programme vacances démarré',
          sv: 'Semesterprogrammet startade',
          pl: 'Program wakacyjny rozpoczęty',
        },
        insightsTitleFalse: {
          en: 'Holiday program ended',
          de: 'Urlaubsprogramm beendet',
          nl: 'Vakantieprogramma beëindigd',
          fr: 'Programme vacances terminé',
          sv: 'Semesterprogrammet slutade',
          pl: 'Program wakacyjny zakończony',
        },
        preventInsights: false,
        preventTag: false,
      },
    }],
  },
  [PATHS.HOT_WATER_MODE]: {
    capabilities: [{
      capabilityName: 'thermostat_mode.hotWater',
      propertyPath: 'value.value',
      command: {
        name: 'setMode',
        parameterMapping: {
          value: 'mode',
        },
      },
      // Narrowed to the modes the device's command accepts
      enumParameter: 'mode',
      capabilityOptions: {
        title: {
          en: 'Hot water mode', de: 'Warmwassermodus', nl: 'Warmwatermodus', fr: 'Mode eau chaude', sv: 'Varmvattenläge', pl: 'Tryb cwu',
        },
        // Heat pumps offer efficient and efficientWithMinComfort where other devices offer eco
        // and comfort, and the ViCare app names them the same; no device offers both of a pair
        // (capabilityMatrix.test.js checks that no device shows a title twice)
        values: [
          {
            id: 'eco',
            title: {
              en: 'Eco', de: 'Eco', nl: 'Eco', fr: 'Éco', sv: 'Spardrift', pl: 'Eko',
            },
          },
          {
            id: 'efficient',
            title: {
              en: 'Eco', de: 'Eco', nl: 'Eco', fr: 'Éco', sv: 'Spardrift', pl: 'Eko',
            },
          },
          {
            id: 'efficientWithMinComfort',
            title: {
              en: 'Comfort', de: 'Komfort', nl: 'Comfort', fr: 'Confort', sv: 'Komfortdrift', pl: 'Komfortowy',
            },
          },
          {
            id: 'balanced',
            title: {
              en: 'Balanced', de: 'Ausgewogen', nl: 'Gebalanceerd', fr: 'Équilibré', sv: 'Balanserad', pl: 'Zrównoważony',
            },
          },
          {
            id: 'comfort',
            title: {
              en: 'Comfort', de: 'Komfort', nl: 'Comfort', fr: 'Confort', sv: 'Komfortdrift', pl: 'Komfortowy',
            },
          },
          {
            id: 'off',
            title: {
              en: 'Off', de: 'Aus', nl: 'Uit', fr: 'Arrêt', sv: 'Av', pl: 'Wył',
            },
          },
        ],
        preventInsights: true,
      },
    }],
  },
  [PATHS.HOT_WATER_HYSTERESIS]: {
    capabilities: [{
      capabilityName: 'target_hysteresis.hotWater',
      propertyPath: 'value.value',
      command: {
        name: 'setHysteresis',
        parameterMapping: {
          value: 'hysteresis',
        },
      },
      capabilityOptions: {
        title: {
          en: 'Hot water hysteresis', de: 'Warmwasser-Hysterese', nl: 'Warmwaterhysterese', fr: 'Hystérésis eau chaude', sv: 'Varmvattenhysteres', pl: 'Histereza cwu',
        },
        units: 'K',
        decimals: 1,
        min: 1,
        max: 10,
        step: 0.5,
        preventInsights: true,
      },
    }],
  },
};

/** @type {import('./types').DerivedCapabilityConfig[]} */
const DERIVED = [
  {
    capabilityName: 'thermostat_mode.heatingProgram',
    // Added with the active program; the comfort and eco programs' own features are read too
    sources: [PATHS.HEATING_CIRCUIT_0_PROGRAM],
    available: (features) => programsFor(features).length > 0,
    derive: shownProgram,
    capabilityOptions: {
      title: {
        en: 'Program', de: 'Programm', nl: 'Programma', fr: 'Programme', sv: 'Program', pl: 'Program',
      },
      values: PROGRAMS.map(asValue),
      preventInsights: true,
    },
    options: programOptions,
    followsCommands: ['setable'],
    choices: choosablePrograms,
    write: switchProgram,
  },
];

module.exports = {
  PATHS, FEATURES, DERIVED, PROGRAMS, ECO_PROGRAM, programsFor, programPath, programOptions, isSwitchable, choosablePrograms,
};
