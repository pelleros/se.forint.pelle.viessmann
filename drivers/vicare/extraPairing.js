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

// Adding extra devices (extraProfiles.js): which Viessmann devices of the account can have them
// (heating devices and system controllers for heating circuits and hot water, the ViCare Smart
// Climate device for rooms, the battery system for the home battery and its solar panels), and the
// entries of the device list: one per enabled heating circuit, one for hot water, one per room with
// a temperature sensor, one for the battery and one for the solar panels, each with a short name
// and what the device stores. Pure; extraDriver.js reads the installations and each Viessmann device's
// features once.

const {
  modelName, deviceName, SYSTEM_CONTROLLER, BATTERY_SYSTEM,
} = require('./pairSession');
const { readDeviceMetadata } = require('./deviceMetadata');
const { enabledCircuits, featureEntries, circuitNumber } = require('./heatingCircuit');
const { isConnected } = require('./featureMapper');
const { pollingKey } = require('./pollPlan');
const {
  KINDS, profileOf, capabilitiesFor, optionsFor,
} = require('./extraProfiles');

/** @typedef {import('./extraProfiles').ExtraKind} ExtraKind */
/** @typedef {import('./extraProfiles').ExtraContext} ExtraContext */
/** @typedef {(key: string, tags?: Record<string, unknown>) => string} Translate */
/** @typedef {{ t: Translate, version: string, withModel?: boolean }} EntryOptions */

// The driver of each kind (frozen once released: devices belong to their driver)
const EXTRA_DRIVERS = {
  circuit: 'heating-circuit', hotWater: 'hot-water', room: 'room', battery: 'home-battery', solarPanels: 'solar-panels',
};
// The Viessmann device types each kind is listed for
/** @type {Record<ExtraKind, readonly string[]>} */
const SOURCE_TYPES = {
  circuit: ['heating', SYSTEM_CONTROLLER],
  hotWater: ['heating', SYSTEM_CONTROLLER],
  room: ['roomControl'],
  battery: [BATTERY_SYSTEM],
  solarPanels: [BATTERY_SYSTEM],
};

// A circuit name that only says which circuit it is (a default name, in any app language)
const DEFAULT_CIRCUIT_NAME = /^(heating circuit|heizkreis|hk|verwarmingscircuit|circuit de chauffage|circuit|värmekrets|krets)\s*\d+$/i;

/**
 * The `data.id` of an extra device. Frozen once released (CONTRIBUTING.md, ground rule 1): the
 * Viessmann device's id (as the ViCare device's), the kind and the circuit or room.
 * @param {ExtraKind} kind
 * @param {{ installationId: unknown, gatewaySerial: unknown, deviceId: unknown }} ids
 * @param {string} [part] the heating circuit or the room
 * @returns {string}
 */
function extraDataId(kind, ids, part) {
  const key = pollingKey(ids);
  if (kind === 'circuit') return `${key}-circuit-${part}`;
  if (kind === 'hotWater') return `${key}-hotwater`;
  if (kind === 'battery') return `${key}-battery`;
  if (kind === 'solarPanels') return `${key}-solar`;
  return `${key}-room-${part}`;
}

/**
 * The Viessmann devices of the account that can have extra devices of this kind, with their
 * gateway, in the order of the installations response.
 * @param {ExtraKind} kind
 * @param {any} installations the installations response
 * @returns {{ gateway: any, device: any }[]}
 */
function sourceDevices(kind, installations) {
  const list = Array.isArray(installations?.data) ? installations.data : [];
  return list.flatMap((installation) => (installation?.gateways || [])
    .flatMap((gateway) => (gateway?.devices || [])
      .filter((device) => SOURCE_TYPES[kind].includes(device?.deviceType))
      .map((device) => ({ gateway, device }))));
}

/**
 * Only what the extra device needs of the Viessmann device's metadata: its features, limits and
 * commands on the paths of its values and of their writes (each program of the circuit), and the
 * features its values' conditions read.
 * @param {ExtraKind} kind
 * @param {ExtraContext} context
 * @returns {ExtraContext}
 */
function trimmed(kind, context) {
  const profile = profileOf(kind, context);
  const paths = new Set(profile.flatMap((capability) => capability.paths));
  const read = new Set([...paths, ...profile.flatMap((capability) => capability.conditionPaths || [])]);
  /** @param {Record<string, any> | undefined} perPath */
  const only = (perPath) => Object.fromEntries(Object.entries(perPath || {}).filter(([path]) => paths.has(path)));
  return {
    ...context,
    features: (context.features || []).filter((path) => read.has(path)),
    constraints: only(context.constraints),
    commandMetadata: only(context.commandMetadata),
  };
}

/**
 * The name of the heating device in an extra device's name: its model, or what it is.
 * @param {any} device the device in the installations response
 * @param {Translate} t
 * @returns {string}
 */
function heatingDeviceName(device, t) {
  return modelName(device?.modelId) || deviceName(device, [], t);
}

/**
 * The name a heating circuit has in the Viessmann app, when it is more than "Heating circuit N".
 * @param {any[]} data the features
 * @param {string} circuitId
 * @returns {string | undefined}
 */
function circuitName(data, circuitId) {
  const name = [`heating.circuits.${circuitId}`, `heating.circuits.${circuitId}.name`]
    .map((path) => data.find((feature) => feature.feature === path)?.properties?.name?.value)
    .find((value) => typeof value === 'string' && value.trim() !== '');
  return name && !DEFAULT_CIRCUIT_NAME.test(name.trim()) ? name.trim() : undefined;
}

/**
 * A device list entry.
 * @param {ExtraKind} kind
 * @param {{ gateway: any, device: any }} source
 * @param {ExtraContext} context
 * @param {{ name: string, part?: string, version: string }} entry
 */
function entryOf(kind, { gateway, device }, context, { name, part, version }) {
  const ids = { installationId: gateway.installationId, gatewaySerial: gateway.serial, deviceId: device.id };
  const {
    features, constraints, commandMetadata, operatingModes, heatingCircuitId, roomId,
  } = context;
  return {
    name,
    data: { id: extraDataId(kind, ids, part) },
    capabilities: capabilitiesFor(kind, context),
    capabilitiesOptions: optionsFor(kind, context),
    store: {
      ...ids,
      roles: Array.isArray(device.roles) ? device.roles : [],
      ...(KINDS[kind].ownSource ? {} : { heatingCircuitId }),
      ...(kind === 'room' ? { roomId } : {}),
      features,
      constraints,
      commandMetadata,
      ...(kind === 'circuit' ? { operatingModes } : {}),
      version,
    },
  };
}

/**
 * The heating circuits of a heating device that can be a thermostat: every enabled circuit with
 * a set point or an operating mode. Named "Heating circuit N", or the circuit's own name; with
 * `withModel` (the account lists them for more than one heating device) the model comes first.
 * @param {{ gateway: any, device: any }} source
 * @param {{ data: any[] }} rawResponse the device's (unfiltered) features
 * @param {EntryOptions} options
 */
function circuitEntries(source, rawResponse, { t, version, withModel }) {
  const data = featureEntries(rawResponse?.data);
  return enabledCircuits(data).flatMap((circuitId) => {
    const context = trimmed('circuit', readDeviceMetadata({ data }, circuitId));
    const capabilities = capabilitiesFor('circuit', context);
    if (!capabilities.includes('target_temperature') && !capabilities.includes('thermostat_mode')) return [];
    const ownName = circuitName(data, circuitId);
    const model = withModel ? heatingDeviceName(source.device, t) : undefined;
    // Counted from 1, as in the ViCare app and the ViCare device's circuit setting
    const numbered = { model, circuit: circuitNumber(circuitId) };
    let name;
    if (ownName) name = model ? `${model} ${ownName}` : ownName;
    else name = t(model ? 'pair.extra.circuit_name_model' : 'pair.extra.circuit_name', numbered);
    return [entryOf('circuit', source, context, { name, part: circuitId, version })];
  });
}

/**
 * The hot water of a heating device, when it has a hot water set point. Named "Hot water"; with
 * `withModel` the model comes first.
 * @param {{ gateway: any, device: any }} source
 * @param {{ data: any[] }} rawResponse
 * @param {EntryOptions} options
 */
function hotWaterEntries(source, rawResponse, { t, version, withModel }) {
  const data = featureEntries(rawResponse?.data);
  const context = trimmed('hotWater', readDeviceMetadata({ data }, 'auto'));
  if (!capabilitiesFor('hotWater', context).includes('target_temperature')) return [];
  const name = withModel
    ? t('pair.extra.hot_water_name_model', { model: heatingDeviceName(source.device, t) })
    : t('pair.extra.hot_water_name');
  return [entryOf('hotWater', source, context, { name, version })];
}

/**
 * The rooms of a ViCare Smart Climate device that report a temperature, named "Room N".
 * @param {{ gateway: any, device: any }} source
 * @param {{ data: any[] }} rawResponse
 * @param {EntryOptions} options
 */
function roomEntries(source, rawResponse, { t, version }) {
  const data = featureEntries(rawResponse?.data);
  const connected = data.filter((feature) => isConnected(feature)).map((feature) => feature.feature);
  const rooms = connected.map((path) => path.match(/^rooms\.(\d+)\.sensors\.temperature$/)?.[1])
    .filter((/** @type {string | undefined} */ roomId) => roomId !== undefined);
  return rooms.map((roomId) => {
    const context = trimmed('room', { roomId: String(roomId), features: connected });
    // Rooms are numbered from 1, as people count them; the id stays the API's
    const name = t('pair.extra.room_name', { room: Number(roomId) + 1 });
    return entryOf('room', source, context, { name, part: String(roomId), version });
  });
}

/**
 * The home battery or the solar panels of a battery system: one device, when the system reports
 * one of its `needed` values (a battery's level or power; any value of the solar panels).
 * @param {'battery' | 'solarPanels'} kind
 * @param {string[]} needed
 * @returns {(source: { gateway: any, device: any }, rawResponse: { data: any[] }, options: EntryOptions) => any[]}
 */
function batterySystemEntries(kind, needed) {
  return (source, rawResponse, { t, version }) => {
    const connected = featureEntries(rawResponse?.data).filter((feature) => isConnected(feature)).map((feature) => feature.feature);
    const context = trimmed(kind, { features: connected });
    if (!capabilitiesFor(kind, context).some((name) => needed.includes(name))) return [];
    return [entryOf(kind, source, context, { name: t(`pair.extra.${kind}.name`), version })];
  };
}

const ENTRIES = {
  circuit: circuitEntries,
  hotWater: hotWaterEntries,
  room: roomEntries,
  battery: batterySystemEntries('battery', ['measure_battery', 'measure_power']),
  solarPanels: batterySystemEntries('solarPanels', ['measure_power', 'meter_power']),
};

/**
 * The entries with unique names: a second one of the same name gets a number (two heating
 * devices of the same model in one account), as the ViCare device's names do.
 * @param {any[]} entries
 * @returns {any[]}
 */
function withUniqueNames(entries) {
  /** @type {string[]} */
  const taken = [];
  return entries.map((entry) => {
    let { name } = entry;
    for (let number = 2; taken.includes(name); number++) name = `${entry.name} ${number}`;
    taken.push(name);
    return name === entry.name ? entry : { ...entry, name };
  });
}

/**
 * The device list entries of one Viessmann device for a kind of extra device.
 * @param {ExtraKind} kind
 * @param {{ gateway: any, device: any }} source
 * @param {{ data: any[] }} rawResponse the Viessmann device's features
 * @param {EntryOptions} options
 * @returns {any[]}
 */
function extraEntries(kind, source, rawResponse, options) {
  return ENTRIES[kind](source, rawResponse, options);
}

/**
 * The device list of a kind of extra device: the entries of every Viessmann device read. The
 * names are short; the model is added only when entries come from more than one heating device
 * (never for rooms or a home battery, which are no heating device), and names that still clash get
 * a number.
 * @param {ExtraKind} kind
 * @param {{ source: { gateway: any, device: any }, rawResponse: { data: any[] } }[]} reads
 * @param {EntryOptions} options
 * @returns {any[]}
 */
function deviceList(kind, reads, options) {
  const listed = reads
    .map((read) => ({ ...read, entries: extraEntries(kind, read.source, read.rawResponse, { ...options, withModel: false }) }))
    .filter(({ entries }) => entries.length > 0);
  const entries = listed.length > 1 && !KINDS[kind].ownSource
    ? listed.flatMap(({ source, rawResponse }) => extraEntries(kind, source, rawResponse, { ...options, withModel: true }))
    : listed.flatMap((read) => read.entries);
  return withUniqueNames(entries);
}

module.exports = {
  extraDataId, sourceDevices, extraEntries, deviceList, withUniqueNames, circuitName, heatingDeviceName, EXTRA_DRIVERS, SOURCE_TYPES,
};
