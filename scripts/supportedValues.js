'use strict';

/*
 * Writes docs/SUPPORTED-VALUES.md, the public list of what the app shows for each model in the
 * test fixtures, from the capability matrices (drivers/vicare/__tests__/capabilityMatrix.json and
 * extraDevicesMatrix.json):
 *
 *   npm run values
 *
 * `npm run matrix` runs it too, and test/supportedValues.test.js fails when the page is out of
 * date. The page uses the names users see (English titles), never capability ids or Viessmann
 * feature names.
 */

const fs = require('fs');
const path = require('path');

const { RUNNING_ONLY } = require('../drivers/vicare/config/program');

const ROOT = path.join(__dirname, '..');
const OUTPUT = path.join(ROOT, 'docs/SUPPORTED-VALUES.md');
const MATRIX_DIR = path.join(ROOT, 'drivers/vicare/__tests__');
const REPOSITORY = 'https://github.com/pelleros/se.forint.pelle.viessmann';

// The maintenance actions in the device's settings, not values
const NOT_VALUES = new Set(['button.refreshFeatures', 'button.sortCapabilities']);
// Values every device gets that say nothing about the model
const ALWAYS = new Set(['alarm_problem']);

// Programs a model shows only while they run (standby, holiday, ...): whether one ran when its
// fixture was read says nothing about the model
const ONLY_WHILE_RUNNING = { 'thermostat_mode.heatingProgram': RUNNING_ONLY.map(({ id }) => id) };

const MODEL_NAMES = {
  vitocal_222: 'Vitocal 222',
  vitocal_222_2024: 'Vitocal 222',
  vitodens_200_2016: 'Vitodens 200 (2016)',
  vitodens_200_dh: 'Vitodens 200 (E3)',
  vitodens_200_e3: 'Vitodens 200 (E3)',
  vitovalor_pt2: 'Vitovalor PT2',
  'pyvicare/Vitodens_100_BHC_0421': 'Vitodens 100 (BHC)',
  'pyvicare/Ecotronic': 'Biomass boiler (Ecotronic)',
  'pyvicare/Solar': 'Boiler with solar thermal',
};
const VARIANTS = {
  TwoCircuits: 'two heating circuits',
  NoiseReduction: 'noise reduction',
  OutdoorUnit: 'outdoor unit',
  SystemController: 'system controller',
};
// Homey's own titles of the values that have no title of the app's
/** @type {Record<string, string>} */
const HOMEY_TITLES = {
  measure_battery: 'Battery', battery_charging_state: 'Battery charging state', measure_power: 'Power', meter_power: 'Energy',
};
const ORDINALS = ['second', 'third', 'fourth', 'fifth'];

const TYPES = [
  ['heatPump', 'Heat pumps'],
  ['hybrid', 'Hybrid systems (heat pump and boiler)'],
  ['boiler', 'Gas and oil boilers'],
  ['fuelCell', 'Fuel cells'],
  ['other', 'Other heating systems'],
];

/**
 * "Vitocal250A" → "Vitocal 250-A", "VitolaUniferral" → "Vitola Uniferral".
 * @param {string} base
 */
function productName(base) {
  const numbered = /^(Vito[a-z]+)(\d{3})(?:-?([A-Z]{1,2}))?$/.exec(base);
  if (numbered) return `${numbered[1]} ${numbered[2]}${numbered[3] ? `-${numbered[3]}` : ''}`;
  return base.replace(/([a-z])([A-Z])/g, '$1 $2');
}

/**
 * The model a fixture stands for, e.g. 'pyvicare/Vitocal250A_TwoCircuits' → 'Vitocal 250-A (two
 * heating circuits)'.
 * @param {string} key
 */
function modelName(key) {
  if (MODEL_NAMES[key]) return MODEL_NAMES[key];
  const name = key.replace(/^pyvicare\//, '');
  const [, base, withPart] = /^(.*?)(?:-with-(.*))?$/.exec(name);
  const [product, ...variant] = base.split('_');
  const variantText = variant.filter((part) => !/^\d+$/.test(part)).map((part) => VARIANTS[part] || part).join(' ');
  return [
    productName(product),
    withPart ? ` with ${productName(withPart)}` : '',
    variantText ? ` (${variantText})` : '',
  ].join('');
}

/**
 * @param {string} key
 * @param {string[]} capabilities
 */
function deviceType(key, capabilities) {
  // The part of a heat pump that does not report the compressor
  if (key.endsWith('_SystemController')) return 'heatPump';
  const has = (prefix) => capabilities.some((capability) => capability.startsWith(prefix));
  if (has('measure_fuelcell_')) return 'fuelCell';
  if (has('measure_compressor_') && has('measure_burner_')) return 'hybrid';
  if (has('measure_compressor_')) return 'heatPump';
  if (has('measure_burner_')) return 'boiler';
  return 'other';
}

/** GitHub's anchor for a heading. */
const anchor = (text) => text.toLowerCase().replace(/[^a-z0-9 -]/g, '').replace(/ /g, '-');

/**
 * A value's name as users see it, with its choices for a value that has them.
 * @param {string} capability
 * @param {Record<string, any>} deviceOptions
 * @param {Record<string, any>} configured
 */
function valueText(capability, deviceOptions, configured) {
  const options = { ...configured[capability], ...deviceOptions[capability] };
  if (!options.title?.en) throw new Error(`No title for ${capability}`);
  const choices = (options.values || []).filter((value) => !ONLY_WHILE_RUNNING[capability]?.includes(value.id))
    .map((value) => value.title?.en || value.id);
  const hidden = options.uiComponent === null ? ' ¹' : '';
  return `${options.title.en}${choices.length > 0 ? `: ${choices.join(', ')}` : ''}${hidden}`;
}

/** e.g. "2 heating circuits, hot water" */
function extraDevicesText(extra) {
  const parts = [];
  const circuits = extra?.circuit?.length || 0;
  if (circuits > 0) parts.push(circuits === 1 ? '1 heating circuit' : `${circuits} heating circuits`);
  if (extra?.hotWater?.length) parts.push('hot water');
  return parts.join(', ');
}

/**
 * The page.
 * @param {{ configuredOptions: Record<string, any>, devices: Record<string, any> }} matrix
 * @param {{ devices: Record<string, any> }} extraMatrix
 * @returns {string}
 */
function render(matrix, extraMatrix) {
  const used = new Map();
  const models = Object.entries(matrix.devices)
    // Devices the app does not add as a heating device (rooms, gateways, ventilation, batteries)
    .filter(([, device]) => device.capabilities.some((capability) => !NOT_VALUES.has(capability) && !ALWAYS.has(capability)))
    .map(([key, device]) => ({
      key, device, base: modelName(key), type: deviceType(key, device.capabilities), extra: extraMatrix.devices[key],
    }))
    .sort((a, b) => a.base.localeCompare(b.base, 'en', { numeric: true }) || a.key.localeCompare(b.key))
    .map((model) => {
      const count = used.get(model.base) || 0;
      used.set(model.base, count + 1);
      if (count === 0) return { ...model, name: model.base };
      const second = `${ORDINALS[count - 1]} system`;
      return { ...model, name: model.base.endsWith(')') ? `${model.base.slice(0, -1)}, ${second})` : `${model.base} (${second})` };
    });

  const lines = [
    '# Supported values per model',
    '',
    '<!-- GENERATED by `npm run values` (scripts/supportedValues.js) from the capability matrices; do not edit by hand. -->',
    '',
    'What the Viessmann ViCare app for Homey shows for the heating systems it is tested with: heat pumps, hybrid systems, '
      + 'gas and oil boilers and fuel cells. Your own system can show more or fewer values, depending on its model, its '
      + 'settings and the sensors connected to it. Values your system starts to report later are added automatically, '
      + 'and none are ever removed.',
    '',
    'Is your model missing, or does it lack values that the ViCare app shows? '
      + `[Tell us](${REPOSITORY}/issues/new?template=missing-values.yml): the report for the developer from the app's `
      + 'settings page helps a lot, sent privately.',
    '',
    '¹ Not shown on the device: used by Flows, voice assistants and Insights. The device shows the same setting once.',
    '',
    'The COP values are long-term averages the heat pump works out itself and change slowly: use them to follow its '
      + 'efficiency over months, not to control anything.',
    '',
    '## Overview',
    '',
    '| Model | Values | Flow cards | Optional extra devices |',
    '| --- | ---: | ---: | --- |',
    ...TYPES.flatMap(([type]) => models.filter((model) => model.type === type).map((model) => {
      const values = model.device.capabilities.filter((capability) => !NOT_VALUES.has(capability)).length;
      return `| [${model.name}](#${anchor(model.name)}) | ${values} | ${model.device.flowCards.length} | ${extraDevicesText(model.extra) || '–'} |`;
    })),
  ];

  for (const [type, heading] of TYPES) {
    const ofType = models.filter((model) => model.type === type);
    if (ofType.length === 0) continue;
    lines.push('', `## ${heading}`);
    for (const { name, device, extra } of ofType) {
      lines.push('', `### ${name}`, '');
      for (const capability of device.capabilities) {
        if (!NOT_VALUES.has(capability)) lines.push(`- ${valueText(capability, device.options || {}, matrix.configuredOptions)}`);
      }
      const diagnostic = device.groups?.diagnostic || [];
      if (diagnostic.length > 0) {
        lines.push('', `With the device setting *Diagnostic values*: ${diagnostic
          .map((capability) => valueText(capability, {}, matrix.configuredOptions)).join(', ')}.`);
      }
      const extraText = extraDevicesText(extra);
      if (extraText) lines.push('', `Optional extra devices: ${extraText}.`);
    }
  }

  const roomValues = [...new Set(Object.values(extraMatrix.devices)
    .flatMap((devices) => devices.room || [])
    .flatMap((room) => room.capabilities.map((capability) => room.options?.[capability]?.title?.en || capability)))];
  if (roomValues.length > 0) {
    lines.push('', '## ViCare Smart Climate rooms', '',
      `Each room is an optional extra device with what the room reports: ${roomValues.join(', ')}.`);
  }

  // Of a home battery's and its solar panels' values, those with Homey's own title have no options
  const reported = (/** @type {string} */ kind) => [...new Set(Object.values(extraMatrix.devices)
    .flatMap((devices) => devices[kind] || [])
    .flatMap((device) => device.capabilities.map((capability) => device.options?.[capability]?.title?.en || HOMEY_TITLES[capability] || capability)))];
  if (reported('battery').length > 0) {
    lines.push('', '## Home battery and solar panels', '',
      `A Viessmann home battery (Vitocharge) is a device of its own with what it reports: ${reported('battery').join(', ')}. `
      + `The solar panels connected to it are another: ${reported('solarPanels').join(', ')}. Homey Energy uses both.`);
  }
  return `${lines.join('\n')}\n`;
}

function main() {
  const read = (file) => JSON.parse(fs.readFileSync(path.join(MATRIX_DIR, file), 'utf8'));
  fs.writeFileSync(OUTPUT, render(read('capabilityMatrix.json'), read('extraDevicesMatrix.json')));
  process.stdout.write(`Wrote ${path.relative(ROOT, OUTPUT)}\n`);
}

module.exports = {
  render, modelName, main, OUTPUT,
};

if (require.main === module) main();
