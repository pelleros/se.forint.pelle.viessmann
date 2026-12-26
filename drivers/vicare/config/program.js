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

// Heating programs and hot water settings: the program picker (normal, reduced, comfort, eco, and
// the program running while it is another one), the set points of the reduced and comfort
// programs, the holiday program, the hot water mode and the hot water hysteresis. The normal
// program's set point is in thermostat.js.

const { createThermostatCapability } = require('./templates');
const { PATHS: THERMOSTAT_PATHS } = require('./thermostat');
const { MODE_TITLES } = require('./modes');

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

const PICKER = 'thermostat_mode.heatingProgram';
const OPERATING_MODE = 'thermostat_mode.heating';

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

// The programs the heating system runs that the picker does not offer: it has the one running as
// an extra entry, only while it runs (programOptions). `other` stands for every program without
// an entry of its own (fixed, external, summerEco, ...). `refusal`: the user's text for why normal
// and reduced cannot run meanwhile. The ids are in Flow tokens and saved Flows: they never change
const RUNNING_ONLY = [
  {
    id: 'holiday',
    title: {
      en: 'Holiday', de: 'Urlaub', nl: 'Vakantie', fr: 'Vacances', sv: 'Semester', pl: 'Wakacje',
    },
    active: ['holiday'],
    refusal: 'program_holiday_running',
  },
  {
    id: 'holidayAtHome',
    title: {
      en: 'Holiday at home', de: 'Urlaub zu Hause', nl: 'Vakantie thuis', fr: 'Vacances à la maison', sv: 'Semester hemma', pl: 'Wakacje w domu',
    },
    active: ['holidayAtHome'],
    refusal: 'program_holiday_running',
  },
  {
    id: 'standby',
    title: MODE_TITLES.standby,
    active: ['standby'],
    refusal: 'program_standby_running',
  },
  {
    id: 'other',
    title: {
      en: 'Other program', de: 'Anderes Programm', nl: 'Ander programma', fr: 'Autre programme', sv: 'Annat program', pl: 'Inny program',
    },
    active: [],
    refusal: 'program_other_running',
  },
];

// Operating modes that hold one program whatever the time program says
const FORCED_MODES = ['forcedNormal', 'forcedReduced'];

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
 * Whether the picker offers a program on the device: one the device has, and for comfort and eco
 * one the app can switch on (lacksSwitchOn).
 * @param {string} id
 * @param {import('./types').DeviceContext} context
 */
const offers = (id, context) => programPath(id, context.features) !== undefined && !lacksSwitchOn(id, context);

/**
 * Whether the device's last commands let the app switch a program on or off now. Unknown commands
 * count as yes.
 * @param {string} id
 * @param {'activate' | 'deactivate'} command
 * @param {import('./types').DeviceContext} context
 */
function canRun(id, command, context) {
  const commands = programCommands(id, context);
  if (!commands) return true;
  return Boolean(commands[command]) && commands[command].isExecutable !== false;
}

/**
 * Whether the app can switch a program now: the picker offers it, and the device's last commands
 * do not report both switching it on and off as impossible (in a forced operating mode, or for a
 * comfort program that follows the time program on some devices).
 * @param {string} id
 * @param {import('./types').DeviceContext} context
 */
const isSwitchable = (id, context) => offers(id, context) && (canRun(id, 'activate', context) || canRun(id, 'deactivate', context));

/**
 * The program that only shows while it runs (RUNNING_ONLY) with this id, or undefined.
 * @param {unknown} id
 */
const runningOnly = (id) => RUNNING_ONLY.find((program) => program.id === id);

/**
 * The picker's options on a device: the programs it has, without those the app cannot switch on,
 * and the program the picker shows or is about to show (`currentValue`, `nextValue`) where that is
 * another one: holiday, standby, ... (RUNNING_ONLY), or a comfort or eco program the app cannot
 * switch on. `setable`: whether it offers them to choose, while the app can switch comfort or eco;
 * otherwise it only shows the program running. Both follow each poll and each value shown
 * (`followsCommands`).
 * @param {import('./types').DeviceContext} context
 * @returns {{ values: { id: string, title: Record<string, string> }[], setable: boolean }}
 */
function programOptions(context) {
  const shown = [context.currentValue?.(PICKER), context.nextValue];
  return {
    values: [...PROGRAMS, ...RUNNING_ONLY].filter(({ id }) => offers(id, context) || shown.includes(id)).map(asValue),
    setable: SWITCHED.some((id) => isSwitchable(id, context)),
  };
}

/**
 * Whether the device's last commands are older than the program shown: comfort or eco shows as on,
 * and its commands are those of a program that is off (it can be switched on, not off). So it is
 * from a switch from Homey until the next poll; what the commands say about ending it, or about
 * the other one that may just have ended, then holds no longer.
 * @param {import('./types').DeviceContext} context
 */
function commandsBehind(context) {
  const shown = context.currentValue?.(PICKER);
  return SWITCHED.includes(shown) && canRun(shown, 'activate', context)
    && programCommands(shown, context)?.deactivate?.isExecutable === false;
}

/**
 * Whether comfort or eco is on and cannot be ended now. Every switch to another program ends it
 * first (switchProgram), so none can be chosen meanwhile.
 * @param {import('./types').DeviceContext} context
 */
function cannotBeEnded(context) {
  const shown = context.currentValue?.(PICKER);
  return SWITCHED.includes(shown) && !canRun(shown, 'deactivate', context) && !commandsBehind(context);
}

/**
 * The programs a Flow can switch the device to now. Comfort and eco: while the app can switch them
 * on, or off while they are on (or it is not known whether they are, or the commands are older than
 * the program shown: commandsBehind). Normal and reduced, which end comfort or eco: where one of
 * those can be chosen (a Flow made now can end it later), but not while a program runs that they
 * cannot end (RUNNING_ONLY). No program but the one shown while that is comfort or eco and cannot
 * be ended. None where the program only follows the time program.
 * @param {import('./types').DeviceContext} context
 * @returns {string[]}
 */
function choosablePrograms(context) {
  const shown = context.currentValue?.(PICKER) ?? undefined;
  const mayBeOn = (/** @type {string} */ id) => id === shown || shown === undefined || commandsBehind(context);
  const switchable = SWITCHED.filter((id) => offers(id, context)
    && (canRun(id, 'activate', context) || (mayBeOn(id) && canRun(id, 'deactivate', context))));
  if (switchable.length === 0) return [];
  if (cannotBeEnded(context)) return switchable.filter((id) => id === shown);
  return programsFor(context.features).map((program) => program.id)
    .filter((id) => (SWITCHED.includes(id) ? switchable.includes(id) : !runningOnly(shown)));
}

/**
 * The user's text (`flow.<key>`) for why the time program does not run normal or reduced now: the
 * program running instead, or a forced operating mode. Undefined when the time program decides.
 * @param {import('./types').DeviceContext} context
 * @returns {string | undefined}
 */
function heldBy(context) {
  const forced = FORCED_MODES.includes(context.currentValue?.(OPERATING_MODE));
  return runningOnly(context.currentValue?.(PICKER))?.refusal ?? (forced ? 'command_not_executable' : undefined);
}

/**
 * The user's text (`flow.<key>`) for why a Flow can choose no program now (choosablePrograms): the
 * program running or a forced operating mode (heldBy), comfort or eco that is on and cannot be
 * ended although the other one could be switched on, else that the device's program only follows
 * the time program.
 * @param {import('./types').DeviceContext} context
 * @returns {string}
 */
function noChoice(context) {
  const held = heldBy(context);
  if (held) return held;
  const stuck = cannotBeEnded(context) && SWITCHED.some((id) => offers(id, context) && canRun(id, 'activate', context));
  return stuck ? 'command_not_executable' : 'no_program_to_choose';
}

/**
 * The program the picker shows: eco or comfort while its own feature reports it on (and the app
 * can switch it on), since the active program can name another one meanwhile (reduced while eco
 * is on), and choosing normal or reduced must then still end it; otherwise the active program,
 * also one the picker does not offer (programOptions gives it an entry while it runs), and `other`
 * for one without an entry of its own. Undefined (the last value stays) while neither can be read.
 * @param {import('./types').FeatureReader} read
 * @param {import('./types').DeviceContext} context
 * @returns {string | undefined}
 */
function shownProgram(read, context) {
  for (const id of ['eco', 'comfort']) {
    const on = PROGRAMS.find((program) => program.id === id)?.paths.some((path) => read(path, 'active.value') === true);
    if (on && !lacksSwitchOn(id, context)) return id;
  }
  const active = read(PATHS.HEATING_CIRCUIT_0_PROGRAM, 'value.value');
  if (typeof active !== 'string') return undefined;
  return [...PROGRAMS, ...RUNNING_ONLY].find((program) => program.active.includes(active))?.id ?? 'other';
}

/**
 * The commands that switch the picker to a program. Comfort and eco are switched on and off;
 * switching one on first switches the other off. Normal and reduced follow the device's time
 * program: choosing one ends comfort or eco, which hands control back to the time program; the
 * one the device shows needs nothing while that is current (not `context.shownMayBeBehind`), and
 * otherwise is refused, since which program to end cannot be told; the refusal says which program
 * or operating mode holds them back (heldBy), else that they follow the time program. An entry the
 * picker only has because it runs (programOptions) needs nothing. A program without the command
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
  const current = context.currentValue?.(PICKER);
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
  if (value === current && !offers(value, context)) return { commands, values: {} };
  if (runningOnly(value)) {
    throw Object.assign(new Error(`The app cannot switch on the program ${value}`), { code: 'program_not_switchable' });
  }
  if (value === 'comfort' || value === 'eco') {
    if (programPath(value, features) && lacksSwitchOn(value, context)) {
      throw Object.assign(new Error(`This device does not let the app switch on its ${value} program`), { code: 'program_not_switchable' });
    }
    const other = value === 'comfort' ? 'eco' : 'comfort';
    if (current === other) add(other, 'deactivate');
    add(value, 'activate');
    return { commands, values: { [PICKER]: value } };
  }
  if (value === 'normal' || value === 'reduced') {
    if (value === current && !context.shownMayBeBehind) return { commands, values: {} };
    if (current !== 'comfort' && current !== 'eco') {
      throw Object.assign(new Error(`The ${value} program follows the device's time program and cannot be chosen directly`), {
        code: heldBy(context) ?? 'program_follows_schedule',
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
    capabilityName: PICKER,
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
    followsCommands: ['setable', 'values'],
    choices: choosablePrograms,
    noChoice,
    write: switchProgram,
  },
];

module.exports = {
  PATHS,
  FEATURES,
  DERIVED,
  PROGRAMS,
  RUNNING_ONLY,
  ECO_PROGRAM,
  programsFor,
  programPath,
  programOptions,
  isSwitchable,
  runningOnly,
  choosablePrograms,
};
