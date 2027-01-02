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

// What the extra devices show: optional Homey devices beside the ViCare device, each one part of
// a Viessmann device as a device of its own, for Google Home, voice assistants, the Matter bridge
// and zones of their own:
//   circuit   a heating circuit as a thermostat: its set point, its room temperature (only from
//             a real room sensor), Homey's standard mode (heat, off; cool and auto only where
//             the circuit can cool), and, as on the ViCare device, every operating mode the
//             circuit has (forced normal and reduced too) and its program
//   hotWater  hot water as a thermostat: its set point, the cylinder temperature, heat/off where
//             the hot water can be switched off, and where the device has them the second set
//             point and the one-time charge that heats to it
//   room      a room of ViCare Smart Climate, read-only: temperature, humidity and set point
//   battery   a home battery and
//   solarPanels  the solar panels connected to it, read-only, for Homey Energy (energyStorage.js)
// Pure: which capabilities an extra device gets, their options, the values of a poll response,
// what a write sends and the paths a poll needs. The circuit and hot water devices read the same
// datapoints as the ViCare device, through its configuration (config/, featureMapper.js); rooms
// and the home battery are Viessmann devices of their own (e.g. RoomControl-1) and are read here.
// What a kind does differently besides its values is in KINDS.

const { PATHS } = require('./config');
const { ROOM_SET_POINT_FEATURES, isRoomSetPoint } = require('./config/thermostat');
const { STANDARD_MODES, standardModesFor } = require('./config/modes');
const { PROGRAMS, programsFor } = require('./config/program');
const {
  featureMapper, readPropertyValue, isConnected, mergeOperatingModes,
} = require('./featureMapper');
const { withModeTitles } = require('./capabilitySetup');
const { resolveCircuitPath, normalizeCircuitFeatures, featureEntries } = require('./heatingCircuit');
const { ROOM_POLL_INTERVAL, ENERGY_POLL_INTERVAL } = require('./pollPlan');
const { ENERGY_PATHS, BATTERY, SOLAR_PANELS } = require('./energyStorage');

/** @typedef {'circuit' | 'hotWater' | 'room' | 'battery' | 'solarPanels'} ExtraKind */

/**
 * What a kind does differently besides its values.
 * @typedef {object} KindTraits
 * @property {boolean} [addOn] it adds to the ViCare device; the others stand on their own
 * @property {boolean} [ownSource] its values come from a Viessmann device of its own, which has no
 *   heating circuit and which no ViCare device shows: they are read here (`reads`, `decode`)
 * @property {'shared' | 'own'} [history] who keeps the history (Insights) of its temperatures: the
 *   ViCare device where it shows them too, or always this device; unset without temperatures
 * @property {number} [pollInterval] its own interval when its Viessmann device is polled for it
 *   alone, else the automatic one
 * @property {boolean} [gatewayRead] every followed device on its gateway is read with one request
 *   (gatewayReader.js), so that it is updated as often as the heat pump at no extra calls
 * @property {string} [lifeSign] a feature that changes all the time: when nothing new comes for
 *   hours although it is reported, the system has stopped sending values (lifeSigns)
 */

/** @type {Readonly<Record<ExtraKind, Readonly<KindTraits>>>} */
const KINDS = Object.freeze({
  circuit: { addOn: true, history: 'shared' },
  hotWater: { addOn: true, history: 'shared' },
  room: {
    addOn: true, ownSource: true, history: 'own', pollInterval: ROOM_POLL_INTERVAL,
  },
  battery: {
    ownSource: true, pollInterval: ENERGY_POLL_INTERVAL, gatewayRead: true, lifeSign: ENERGY_PATHS.GRID_POWER,
  },
  solarPanels: {
    ownSource: true, pollInterval: ENERGY_POLL_INTERVAL, gatewayRead: true, lifeSign: ENERGY_PATHS.GRID_POWER,
  },
});

/**
 * What an extra device knows about its part of the Viessmann device (its store).
 * @typedef {object} ExtraContext
 * @property {string} [heatingCircuitId] the heating circuit (circuit and hot water devices)
 * @property {string} [roomId] the room (room devices)
 * @property {string[]} [features] stored feature paths (circuit-normalized), only ever growing
 * @property {Record<string, Record<string, any>>} [constraints]
 * @property {Record<string, any>} [commandMetadata]
 * @property {{ id: string }[]} [operatingModes] the heating circuit's operating modes
 * @property {string} [language]
 * @property {(name: string) => any} [currentValue] the value the device shows on a capability
 * @property {any} [nextValue] the value a capability is about to show, which its options must
 *   have before it does (a program the picker only has while it runs)
 * @property {boolean} [ownHistory] the device keeps the history (Insights) of its temperatures
 *   itself: no ViCare device shows them (keepsOwnHistory)
 */

/**
 * A value of an extra device and where it comes from.
 * @typedef {object} ExtraCapability
 * @property {string} name the capability on the extra device
 * @property {string[]} paths the feature paths that feed it or that its writes go to
 *   (circuit-normalized; a room's with its index), each stored and polled: one of them stored or
 *   reported gives the device the capability, and every response keeps their commands current
 * @property {string} [source] the configured capability (config/) whose value it shows and
 *   through which it is written
 * @property {(value: any) => any} [fromSource] the value it shows for the source's value
 * @property {(value: any, state: WriteState) => any} [toSource] the source's value to write for
 *   its value; null when the source already has a fitting value (nothing to send)
 * @property {{ path: string, propertyPath: string }[]} [reads] read directly instead (rooms):
 *   the first path with a value
 * @property {(feature: (path: string) => any) => any} [decode] worked out instead (home battery,
 *   solar panels) from the features that are enabled and connected, each asked for by its path;
 *   null when they give nothing to show
 * @property {(feature: (path: string) => any) => string | undefined} [unknownName] a name in the
 *   response that `decode` does not know, for the log
 * @property {readonly ('frozen' | 'unavailable')[]} [emptiedWhen] a value that only says how it is
 *   now: shown as unknown once the system has stopped sending values (KindTraits `lifeSign`), or
 *   once failed polls make the device unavailable
 * @property {(context: ExtraContext) => boolean} [available] an extra condition for having it
 * @property {string[]} [conditionPaths] stored feature paths that `available` reads besides
 *   `paths`: stored when the device is added, never polled
 * @property {(context: ExtraContext) => Record<string, any>} options its capability options; empty
 *   for Homey's own
 * @property {boolean} [writable]
 */

/**
 * What a write needs to know besides the value.
 * @typedef {object} WriteState
 * @property {unknown} current the source's current value
 * @property {unknown} [lastOnMode] the hot water mode before it was switched off
 * @property {ExtraContext} context
 * @property {boolean} [shownMayBeBehind] the value asked for is the one shown, which may be behind
 *   the heating system (echoGuard.js): send the fitting value again
 */

const TEMPERATURE = { units: '°C', decimals: 1 };
// Values only an extra device shows (rooms): their history is here
const OWN_HISTORY = { preventInsights: false };

/**
 * Insights of a temperature a circuit or hot water device shows: the history is kept once, on the
 * ViCare device where it shows the value too, else on this device (keepsOwnHistory).
 * @param {ExtraContext} context
 */
const history = (context) => ({ preventInsights: !context.ownHistory });

/**
 * Whether an extra device keeps the history of its temperatures itself: when no ViCare device of
 * the same Viessmann device shows them, as there is none, or (for a heating circuit) it follows
 * another circuit. Rooms always do: no other device shows them. Only kinds with temperatures have
 * anything to decide (KINDS `history`). Pure.
 * @param {ExtraKind} kind
 * @param {string | undefined} heatingCircuitId the extra device's circuit
 * @param {{ heatingCircuitId?: unknown }[]} mains the ViCare devices of the same Viessmann device
 * @returns {boolean}
 */
function keepsOwnHistory(kind, heatingCircuitId, mains) {
  if (KINDS[kind].history !== 'shared') return true;
  if (kind === 'hotWater') return mains.length === 0;
  return !mains.some((main) => String(main.heatingCircuitId) === String(heatingCircuitId));
}

const TITLES = {
  roomTemperature: {
    en: 'Room temperature', de: 'Raumtemperatur', nl: 'Kamertemperatuur', fr: 'Température ambiante', sv: 'Rumstemperatur', pl: 'Temperatura pomieszczenia',
  },
  hotWaterTarget: {
    en: 'Hot water',
    de: 'Warmwasser',
    nl: 'Warm water',
    fr: 'Eau chaude',
    sv: 'Varmvatten',
    pl: 'Cwu',
  },
  oneTimeCharge: {
    en: 'One-time charge', de: 'Einmalige Warmwasserbereitung', nl: 'Eenmalig opwarmen', fr: 'Charge unique', sv: 'Engångsladdning', pl: 'Jednorazowy podgrzew',
  },
  hotWaterTemperature: {
    en: 'Hot water temperature', de: 'Warmwassertemperatur', nl: 'Warmwatertemperatuur', fr: 'Température eau chaude', sv: 'Varmvattentemperatur', pl: 'Temperatura cwu',
  },
  hotWaterMode: {
    en: 'Hot water on/off', de: 'Warmwasser an/aus', nl: 'Warm water aan/uit', fr: 'Eau chaude marche/arrêt', sv: 'Varmvatten på/av', pl: 'Cwu wł/wył',
  },
  thermostatMode: {
    en: 'Thermostat mode', de: 'Thermostatmodus', nl: 'Thermostaatmodus', fr: 'Mode du thermostat', sv: 'Termostatläge', pl: 'Tryb termostatu',
  },
  operatingMode: {
    en: 'Operating mode', de: 'Betriebsart', nl: 'Bedrijfsmodus', fr: 'Mode de fonctionnement', sv: 'Driftläge', pl: 'Tryb pracy',
  },
  humidity: {
    en: 'Humidity', de: 'Luftfeuchtigkeit', nl: 'Luchtvochtigheid', fr: 'Humidité', sv: 'Luftfuktighet', pl: 'Wilgotność',
  },
  roomSetPoint: {
    en: 'Set point', de: 'Sollwert', nl: 'Ingestelde temperatuur', fr: 'Consigne', sv: 'Börvärde', pl: 'Temperatura wymagana',
  },
};

// Hot water heats (any of its modes) or is off; only where its mode command has `off`
const HOT_WATER_OFF = 'off';
// The one-time charge's values: as polled (whether it runs) and as written (its command)
const CHARGE_ON = [true, 'activate'];
const CHARGE_OFF = [false, 'deactivate'];

/**
 * The one-time charge toggle's value for the charge's value as read or written.
 * @param {unknown} value
 * @returns {unknown}
 */
function chargeShown(value) {
  if (CHARGE_ON.includes(/** @type {any} */ (value))) return true;
  if (CHARGE_OFF.includes(/** @type {any} */ (value))) return false;
  return value;
}

/**
 * The one-time charge's command for the toggle's value.
 * @param {unknown} value
 * @returns {string}
 */
function chargeCommand(value) {
  if (typeof value !== 'boolean') throw new Error(`Unknown one-time charge value: ${value}`);
  return value ? 'activate' : 'deactivate';
}
const standardTitle = (/** @type {string} */ id) => STANDARD_MODES.find((mode) => mode.id === id)?.title;

/**
 * The modes the hot water mode command accepts (from the stored constraints), or [].
 * @param {ExtraContext} context
 * @returns {string[]}
 */
function hotWaterModes(context) {
  const accepted = context.constraints?.[PATHS.HOT_WATER_MODE]?.mode?.enum;
  return Array.isArray(accepted) ? accepted.filter((mode) => typeof mode === 'string') : [];
}

/**
 * The options of a configured capability for the path the device has (with the API's limits).
 * @param {string} source
 * @param {ExtraContext} context
 */
function sourceOptions(source, context) {
  const path = featureMapper.commandTarget(source, context.features)?.path || '';
  return featureMapper.optionsFor(source, path, context.constraints, {
    operatingModes: context.operatingModes,
    commandMetadata: context.commandMetadata,
    features: context.features,
    currentValue: context.currentValue,
    nextValue: context.nextValue,
  });
}

/**
 * Only the limits of a configured set point: min, max and step.
 * @param {string} source
 * @param {ExtraContext} context
 */
function limitsOf(source, context) {
  const { min, max, step } = sourceOptions(source, context);
  return { min, max, step };
}

/**
 * The operating modes the circuit's picker offers, as the ViCare device's: the configured modes
 * the circuit has, in their order, then its other modes (forced normal, forced reduced, ...),
 * titled where the app knows them. Without known modes, the configured ones.
 * @param {ExtraContext} context
 */
function operatingModeValues(context) {
  const configured = featureMapper.configuredOptions('thermostat_mode.heating').values;
  const circuitModes = withModeTitles(context.operatingModes);
  return circuitModes.length === 0 ? configured : mergeOperatingModes(configured, circuitModes);
}

/** @type {Record<'circuit' | 'hotWater', ExtraCapability[]>} */
const CONFIGURED = {
  circuit: [
    {
      // Only a room set point, as on the ViCare device (isRoomSetPoint)
      name: 'target_temperature',
      source: 'target_temperature',
      paths: [PATHS.HEATING_CIRCUIT_0_TARGET, PATHS.HEATING_CIRCUIT_0_TARGET_E3],
      conditionPaths: ROOM_SET_POINT_FEATURES,
      writable: true,
      available: (context) => isRoomSetPoint({ features: context.features || [], constraints: context.constraints }) === true,
      options: (context) => ({ ...sourceOptions('target_temperature', context), ...history(context) }),
    },
    {
      // Only a real room sensor: Homey uses it as the temperature of the device's zone
      name: 'measure_temperature',
      source: 'measure_temperature',
      paths: [PATHS.HEATING_CIRCUIT_0_ROOM_TEMPERATURE],
      options: (context) => ({ title: TITLES.roomTemperature, ...TEMPERATURE, ...history(context) }),
    },
    {
      name: 'thermostat_mode',
      source: 'thermostat_mode',
      paths: [PATHS.HEATING_CIRCUIT_0_MODE],
      writable: true,
      options: (context) => ({
        title: TITLES.thermostatMode,
        values: standardModesFor(context.operatingModes).map(({ id, title }) => ({ id, title })),
        // Not shown on the device, as on the ViCare device: the operating mode below offers every
        // mode of the circuit. Google Home, voice assistants, the Matter bridge and Flows use it
        uiComponent: null,
        preventInsights: true,
      }),
    },
    {
      // Every mode of the circuit, as the ViCare device's operating mode
      name: 'thermostat_mode.heating',
      source: 'thermostat_mode.heating',
      paths: [PATHS.HEATING_CIRCUIT_0_MODE],
      writable: true,
      options: (context) => ({
        ...featureMapper.configuredOptions('thermostat_mode.heating'), title: TITLES.operatingMode, values: operatingModeValues(context),
      }),
    },
    {
      // The ViCare device's program picker, with the circuit's own programs: the active program,
      // and each program's own feature, which a switch writes to and which shows whether comfort
      // or eco is on. They are polled with the rest (no extra call): which of a program's
      // commands can run depends on the program running. The picker has the same name as its
      // source, so its options read the program the device shows (config/program.js)
      name: 'thermostat_mode.heatingProgram',
      source: 'thermostat_mode.heatingProgram',
      paths: [PATHS.HEATING_CIRCUIT_0_PROGRAM, ...PROGRAMS.flatMap((program) => program.paths)],
      writable: true,
      available: (context) => (context.features || []).includes(PATHS.HEATING_CIRCUIT_0_PROGRAM) && programsFor(context.features).length > 0,
      options: (context) => sourceOptions('thermostat_mode.heatingProgram', context),
    },
  ],
  hotWater: [
    {
      name: 'target_temperature',
      source: 'target_temperature.hotWater',
      paths: [PATHS.HOT_WATER_TARGET],
      writable: true,
      options: (context) => ({
        title: TITLES.hotWaterTarget, units: '°C', ...limitsOf('target_temperature.hotWater', context), ...history(context),
      }),
    },
    {
      name: 'measure_temperature',
      source: 'measure_temperature.hotWater',
      paths: [PATHS.HOT_WATER_TEMP],
      options: (context) => ({ title: TITLES.hotWaterTemperature, ...TEMPERATURE, ...history(context) }),
    },
    {
      name: 'thermostat_mode',
      source: 'thermostat_mode.hotWater',
      fromSource: (mode) => {
        if (typeof mode !== 'string') return mode;
        return mode === HOT_WATER_OFF ? 'off' : 'heat';
      },
      // eslint-disable-next-line no-use-before-define
      toSource: (value, state) => hotWaterModeFor(value, state),
      paths: [PATHS.HOT_WATER_MODE],
      writable: true,
      // Heat and off: only where the hot water can be switched off and on again
      available: (context) => hotWaterModes(context).includes(HOT_WATER_OFF) && hotWaterModes(context).length > 1,
      options: () => ({
        title: TITLES.hotWaterMode,
        values: ['heat', 'off'].map((id) => ({ id, title: standardTitle(id) })),
        preventInsights: true,
      }),
    },
    {
      // The second set point: the temperature the one-time charge heats to, so the two follow
      // each other. A sub-capability: target_temperature stays the main set point for Google
      // Home and Homey's Climate view
      name: 'target_temperature.hotWater2',
      source: 'target_temperature.hotWater2',
      paths: [PATHS.HOT_WATER_TARGET_2],
      writable: true,
      options: (context) => ({
        title: featureMapper.configuredOptions('target_temperature.hotWater2').title,
        units: '°C',
        ...limitsOf('target_temperature.hotWater2', context),
        ...history(context),
      }),
    },
    {
      // The one-time charge as a toggle of its own, not onoff: Google Home and "turn everything
      // off" would take onoff for the device itself
      name: 'dhw_one_time_charge',
      source: 'thermostat_mode.hotWaterOneTimeCharge',
      fromSource: chargeShown,
      toSource: chargeCommand,
      paths: [PATHS.HOT_WATER_CHARGE],
      writable: true,
      options: () => ({ title: TITLES.oneTimeCharge }),
    },
  ],
};

/**
 * The values of a room (`rooms.<id>.*` of the ViCare Smart Climate device). The set point is the
 * room's heating set point in force now; a device that does not report it shows none (its
 * comfort, normal and reduced levels need not be the one in force).
 * @param {string} roomId
 * @returns {ExtraCapability[]}
 */
function roomCapabilities(roomId) {
  const room = `rooms.${roomId}`;
  /** @type {(path: string, propertyPath: string) => { path: string, propertyPath: string }} */
  const read = (path, propertyPath) => ({ path, propertyPath });
  return [
    {
      name: 'measure_temperature',
      paths: [`${room}.sensors.temperature`],
      reads: [read(`${room}.sensors.temperature`, 'value.value')],
      options: () => ({ title: TITLES.roomTemperature, ...TEMPERATURE, ...OWN_HISTORY }),
    },
    {
      name: 'measure_humidity',
      paths: [`${room}.sensors.humidity`],
      reads: [read(`${room}.sensors.humidity`, 'value.value')],
      options: () => ({
        title: TITLES.humidity, units: '%', decimals: 0, ...OWN_HISTORY,
      }),
    },
    {
      name: 'measure_temperature.setPoint',
      paths: [`${room}.temperature.levels.heating`],
      reads: [read(`${room}.temperature.levels.heating`, 'temperature.value')],
      options: () => ({ title: TITLES.roomSetPoint, ...TEMPERATURE, ...OWN_HISTORY }),
    },
  ];
}

/**
 * The values an extra device of this kind can have.
 * @param {ExtraKind} kind
 * @param {ExtraContext} context
 * @returns {ExtraCapability[]}
 */
function profileOf(kind, context) {
  if (kind === 'room') return roomCapabilities(String(context.roomId ?? '0'));
  if (kind === 'battery') return BATTERY;
  if (kind === 'solarPanels') return SOLAR_PANELS;
  const profile = CONFIGURED[kind];
  if (!profile) throw new Error(`Unknown kind of extra device: ${kind}`);
  return profile;
}

/**
 * The capabilities an extra device gets from its stored features, in the order it gets them.
 * @param {ExtraKind} kind
 * @param {ExtraContext} context
 * @returns {string[]}
 */
function capabilitiesFor(kind, context) {
  const stored = Array.isArray(context.features) ? context.features : [];
  return profileOf(kind, context)
    .filter((capability) => capability.paths.some((path) => stored.includes(path)))
    .filter((capability) => !capability.available || capability.available(context))
    .map((capability) => capability.name);
}

/**
 * The options of each capability an extra device gets; one with Homey's own options is left out.
 * @param {ExtraKind} kind
 * @param {ExtraContext} context
 * @returns {Record<string, Record<string, any>>}
 */
function optionsFor(kind, context) {
  const names = capabilitiesFor(kind, context);
  return Object.fromEntries(profileOf(kind, context)
    .filter((capability) => names.includes(capability.name))
    .map((capability) => /** @type {const} */ ([capability.name, capability.options(context)]))
    .filter(([, options]) => Object.keys(options).length > 0));
}

/**
 * The feature paths a poll needs for an extra device, as the API names them (on its circuit), with
 * its kind's sign of life.
 * @param {ExtraKind} kind
 * @param {ExtraContext} context
 * @returns {string[]}
 */
function pollPaths(kind, context) {
  const { lifeSign } = KINDS[kind];
  return [...new Set([...profileOf(kind, context)
    .flatMap((capability) => capability.paths)
    .map((path) => resolveCircuitPath(path, context.heatingCircuitId)), ...(lifeSign ? [lifeSign] : [])])];
}

/**
 * The part of a poll response an extra device reads: the features of its values, on its heating
 * circuit (circuit and hot water devices). Null when the response holds none of them (a poll
 * made before the device joined, or for another circuit): it says nothing about the device.
 * @param {ExtraKind} kind
 * @param {ExtraContext} context
 * @param {{ data?: unknown }} rawResponse
 * @returns {{ data: any[] } | null}
 */
function responseFor(kind, context, rawResponse) {
  const paths = new Set(profileOf(kind, context).flatMap((capability) => capability.paths));
  const data = featureEntries(rawResponse?.data);
  const own = KINDS[kind].ownSource ? data : normalizeCircuitFeatures({ data }, context.heatingCircuitId).data;
  const features = own.filter((feature) => paths.has(feature.feature));
  return features.length > 0 ? { data: features } : null;
}

/**
 * The feature paths of the device's values that a response reports as enabled and connected,
 * and that are not stored yet (a sensor connected later): they give the device more values.
 * @param {ExtraKind} kind
 * @param {ExtraContext} context
 * @param {{ data: any[] }} response from responseFor
 * @returns {string[]}
 */
function newPaths(kind, context, response) {
  const stored = Array.isArray(context.features) ? context.features : [];
  const paths = profileOf(kind, context).flatMap((capability) => capability.paths);
  return response.data
    .filter((feature) => paths.includes(feature.feature) && !stored.includes(feature.feature) && isConnected(feature))
    .map((feature) => feature.feature)
    .filter((path, index, all) => all.indexOf(path) === index);
}

/**
 * The features of a response by their path, only those enabled and connected.
 * @param {{ data: any[] }} response
 * @returns {(path: string) => any}
 */
function connectedFeatures(response) {
  const features = new Map(response.data.filter((feature) => isConnected(feature)).map((feature) => [feature.feature, feature]));
  return (path) => features.get(path);
}

/**
 * The features that tell whether an extra device's system still sends values (frozenValues.js):
 * everything its polls ask for, in a response that holds its kind's sign of life. Null when that
 * is missing or the kind has none: quiet values alone say nothing (a battery at rest).
 * @param {ExtraKind} kind
 * @param {ExtraContext} context
 * @param {{ data?: unknown }} rawResponse
 * @returns {{ data: any[] } | null}
 */
function lifeSigns(kind, context, rawResponse) {
  const { lifeSign } = KINDS[kind];
  if (!lifeSign) return null;
  const paths = pollPaths(kind, context);
  const data = featureEntries(rawResponse?.data).filter((feature) => paths.includes(feature.feature));
  return connectedFeatures({ data })(lifeSign) ? { data } : null;
}

/**
 * The names in a response from responseFor that the values they belong to do not know: capability
 * name → the name reported.
 * @param {ExtraKind} kind
 * @param {ExtraContext} context
 * @param {{ data: any[] }} response
 * @returns {Map<string, string>}
 */
function unknownNames(kind, context, response) {
  const feature = connectedFeatures(response);
  return new Map(profileOf(kind, context).flatMap((capability) => {
    const unknown = capability.unknownName?.(feature);
    return unknown === undefined ? [] : [/** @type {[string, string]} */([capability.name, unknown])];
  }));
}

/**
 * The capabilities of an extra device that say nothing any more in a situation (`emptiedWhen`).
 * @param {ExtraKind} kind
 * @param {ExtraContext} context
 * @param {'frozen' | 'unavailable'} situation
 * @returns {string[]}
 */
function emptiedWhen(kind, context, situation) {
  return profileOf(kind, context).filter((capability) => capability.emptiedWhen?.includes(situation)).map((capability) => capability.name);
}

/**
 * Every value of an extra device in a response from responseFor: capability name → { value,
 * gone }. `value` undefined keeps the last value; `gone` means none of its paths is reported as
 * enabled and connected any more, so the value is cleared. `readings` are the configured
 * capabilities' readings (featureMapper.readValues) for circuit and hot water devices. While the
 * values are `frozen`, those that only say how it is now are cleared (`emptiedWhen`).
 * @param {ExtraKind} kind
 * @param {ExtraContext} context
 * @param {{ data: any[] }} response
 * @param {Map<string, { value: any, gone: boolean }>} [readings]
 * @param {{ frozen?: boolean }} [options]
 * @returns {Map<string, { value: any, gone: boolean }>}
 */
function valuesFor(kind, context, response, readings = new Map(), { frozen = false } = {}) {
  const reported = new Map(response.data.map((feature) => [feature.feature, feature]));
  const featureOf = connectedFeatures(response);
  /** @type {Map<string, { value: any, gone: boolean }>} */
  const values = new Map();
  for (const capability of profileOf(kind, context)) {
    if (frozen && capability.emptiedWhen?.includes('frozen')) {
      values.set(capability.name, { value: undefined, gone: true });
    } else if (capability.decode) {
      const gone = !capability.paths.some((path) => featureOf(path));
      values.set(capability.name, { value: gone ? undefined : capability.decode(featureOf), gone });
    } else if (capability.reads) {
      const connected = capability.reads.filter(({ path }) => isConnected(reported.get(path)));
      const value = connected.map(({ path, propertyPath }) => readPropertyValue(reported.get(path)?.properties, propertyPath))
        .find((candidate) => candidate !== undefined && candidate !== null);
      values.set(capability.name, { value: connected.length > 0 ? value : undefined, gone: connected.length === 0 });
    } else if (capability.source) {
      const reading = readings.get(capability.source) || { value: undefined, gone: false };
      const value = capability.fromSource ? capability.fromSource(reading.value) : reading.value;
      values.set(capability.name, { value, gone: reading.gone });
    }
  }
  return values;
}

/**
 * The configured capability an extra device's capability is written through, or undefined for
 * a value that cannot be changed.
 * @param {ExtraKind} kind
 * @param {ExtraContext} context
 * @param {string} name
 * @returns {ExtraCapability | undefined}
 */
function writableCapability(kind, context, name) {
  return profileOf(kind, context).find((capability) => capability.name === name && capability.writable && capability.source);
}

/**
 * The extra device's capabilities that show a configured capability's value (after a write),
 * with the value each shows.
 * @param {ExtraKind} kind
 * @param {ExtraContext} context
 * @param {string} source a configured capability
 * @param {any} value its value
 * @returns {{ name: string, value: any }[]}
 */
function shownFrom(kind, context, source, value) {
  return profileOf(kind, context)
    .filter((capability) => capability.source === source)
    .map((capability) => ({ name: capability.name, value: capability.fromSource ? capability.fromSource(value) : value }));
}

/**
 * The hot water mode that `heat` or `off` stands for: off, or (for heat) the mode it had before
 * it was switched off, else the first mode the device offers besides off. Null when the mode the
 * hot water has already fits (nothing to send); that mode again when the mode shown may be behind
 * the heating system (`shownMayBeBehind`).
 * @param {'heat' | 'off' | string} value
 * @param {WriteState} state
 * @returns {string | null}
 */
function hotWaterModeFor(value, {
  current, lastOnMode, context, shownMayBeBehind = false,
}) {
  if (value !== 'heat' && value !== 'off') throw Object.assign(new Error(`Unknown thermostat mode: ${value}`), { code: 'mode_not_available' });
  const modes = hotWaterModes(context);
  if (value === 'off') return current === HOT_WATER_OFF && !shownMayBeBehind ? null : HOT_WATER_OFF;
  if (typeof current === 'string' && current !== HOT_WATER_OFF) return shownMayBeBehind ? current : null;
  if (typeof lastOnMode === 'string' && lastOnMode !== HOT_WATER_OFF && (modes.length === 0 || modes.includes(lastOnMode))) return lastOnMode;
  const first = modes.find((mode) => mode !== HOT_WATER_OFF);
  if (!first) throw Object.assign(new Error('This hot water has no mode to switch it on'), { code: 'mode_not_available' });
  return first;
}

module.exports = {
  KINDS,
  profileOf,
  capabilitiesFor,
  optionsFor,
  pollPaths,
  responseFor,
  newPaths,
  valuesFor,
  lifeSigns,
  unknownNames,
  emptiedWhen,
  writableCapability,
  shownFrom,
  hotWaterModes,
  hotWaterModeFor,
  keepsOwnHistory,
  HOT_WATER_OFF,
};
