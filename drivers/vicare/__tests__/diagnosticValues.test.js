/* eslint-env jest */

'use strict';

// Diagnostic values of a heat pump (the optional group "diagnostic"): the compressor's hours per
// load class as reported, the refrigerant pressures in bar (older datapoint names as a second
// source), the heating rod's runtime per stage in hours and the primary circuit speed in %. And
// the volumetric flow of the heating water in l/h, of any device with a flow sensor.

const fs = require('fs');
const path = require('path');
const { featureMapper } = require('../featureMapper');
const { FEATURES } = require('../config');
const { ComputedValues } = require('../computedValues');
const { findFixtureDevice } = require('../../../test/helpers/fixtureDevices');
const { APP_LANGUAGES } = require('../../../test/helpers/languages');

const clone = (value) => JSON.parse(JSON.stringify(value));
const HEAT_PUMP_ROLES = ['type:heating;integrated', 'type:dhw;integrated', 'type:heatpump'];
const LOAD = 'heating.compressors.0.statistics.load';
const OUTLET = 'heating.compressors.0.sensors.pressure.outlet';
const INLET = 'heating.compressors.0.sensors.pressure.inlet';
const HOT_GAS = 'heating.sensors.pressure.hotGas';
const SUCTION_GAS = 'heating.sensors.pressure.suctionGas';
const RUNTIME = 'heating.heatingRod.runtime';
const ROTATION = 'heating.primaryCircuit.sensors.rotation';
const SPEED = 'measure_speed_number.primaryCircuit';

const vitocal = () => clone(findFixtureDevice('vitocal_222').features);
const feature = (dump, name) => dump.data.find((entry) => entry.feature === name);
const values = (dump) => featureMapper.readValues(dump, HEAT_PUMP_ROLES);

test('the volumetric flow in l/h, also where the unit is given as liter, only with diagnostic values', () => {
  const FLOW = 'measure_flow_number.volumetricFlow';
  const PATH = 'heating.sensors.volumetricFlow.allengra';
  expect(values(clone(findFixtureDevice('pyvicare/Vitocal222S').features)).get(FLOW).value).toBe(1820);
  expect(values(clone(findFixtureDevice('pyvicare/Vitocal200S_E8NEV').features)).get(FLOW).value).toBe(1215);
  expect(FEATURES[PATH].group).toBe('diagnostic');
  expect(featureMapper.optionsFor(FLOW, PATH, undefined)).toMatchObject({
    units: 'l/h', decimals: 0, preventInsights: false, preventTag: true, title: expect.objectContaining({ en: 'Volumetric flow', sv: 'Volymflöde' }),
  });
});

test('the hours per load class are shown as reported, one capability each', () => {
  const dump = vitocal();
  const load = feature(dump, LOAD).properties;
  const readings = values(dump);
  ['One', 'Two', 'Three', 'Four', 'Five'].forEach((word, index) => {
    expect(readings.get(`measure_compressor_number.compressorHoursLoadClass${index + 1}`).value).toBe(load[`hoursLoadClass${word}`].value);
  });
});

test('the refrigerant pressures in bar: the compressor\'s sensors first, the older names where those give nothing', () => {
  const dump = vitocal();
  expect(feature(dump, OUTLET)).toBeUndefined();
  const readings = values(dump);
  expect(readings.get('measure_pressure.refrigerantHigh').value).toBe(feature(dump, HOT_GAS).properties.value.value);
  expect(readings.get('measure_pressure.refrigerantLow').value).toBe(feature(dump, INLET).properties.value.value);

  dump.data.push({ feature: OUTLET, isEnabled: true, properties: { value: { type: 'number', value: 23.4, unit: 'bar' }, status: { value: 'connected' } } });
  feature(dump, SUCTION_GAS).properties.value.value = 99;
  const withOutlet = values(dump);
  expect(withOutlet.get('measure_pressure.refrigerantHigh').value).toBe(23.4);
  expect(withOutlet.get('measure_pressure.refrigerantLow').value).toBe(feature(dump, INLET).properties.value.value);
  expect(featureMapper.optionsFor('measure_pressure.refrigerantHigh', OUTLET, undefined)).toMatchObject({ units: 'bar', decimals: 1 });
});

test('the heating rod\'s runtime per stage in hours, from a counter in seconds', () => {
  const dump = vitocal();
  const runtime = feature(dump, RUNTIME).properties;
  const read = (response) => new ComputedValues().read(response, HEAT_PUMP_ROLES, { now: Date.now() }).values;
  const stage = (response, number) => read(response).get(`measure_heatingrod_number.heatingRodHoursStage${number}`).value;
  expect(runtime.levelOne.unit).toBe('seconds');
  expect(stage(dump, 1)).toBe(Math.round((runtime.levelOne.value / 3600) * 10) / 10);
  expect(stage(dump, 2)).toBe(Math.round((runtime.levelTwo.value / 3600) * 10) / 10);
  // 876,715 s are about 244 h
  runtime.levelOne = { type: 'number', value: 876715, unit: 'seconds' };
  expect(stage(dump, 1)).toBe(243.5);
  // Already in hours: as it is; a unit the app does not know: empty
  runtime.levelOne = { type: 'number', value: 12.5, unit: 'hour' };
  expect(stage(dump, 1)).toBe(12.5);
  runtime.levelOne = { type: 'number', value: 12, unit: 'minutes' };
  expect(stage(dump, 1)).toBeNull();
});

test('the primary circuit speed in %, as reported; its own base logs Insights in % in every language', () => {
  const dump = vitocal();
  const rotation = feature(dump, ROTATION).properties.value;
  expect(rotation.unit).toBe('percent');
  expect(values(dump).get(SPEED).value).toBe(rotation.value);
  expect(featureMapper.optionsFor(SPEED, ROTATION, undefined)).toMatchObject({ units: '%', decimals: 0, preventInsights: false });
  const base = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../.homeycompose/capabilities/measure_speed_number.json'), 'utf8'));
  expect(base.insights).toBe(true);
  expect(Object.keys(base.units).sort()).toEqual([...APP_LANGUAGES].sort());
  expect(new Set(Object.values(base.units))).toEqual(new Set(['%']));
  // A heat pump's value only
  const stored = dump.data.filter((entry) => entry.isEnabled).map((entry) => entry.feature);
  const names = (roles) => featureMapper.capabilitiesFor(stored, roles, ['diagnostic']).map(({ capability }) => capability.capabilityName);
  expect(names(HEAT_PUMP_ROLES)).toContain(SPEED);
  expect(names(['type:boiler'])).not.toContain(SPEED);
});

test('they are diagnostic values, off unless the group is on', () => {
  const stored = vitocal().data.filter((entry) => entry.isEnabled).map((entry) => entry.feature);
  const names = (groups) => featureMapper.capabilitiesFor(stored, HEAT_PUMP_ROLES, groups).map(({ capability }) => capability.capabilityName);
  const diagnostic = ['measure_compressor_number.compressorHoursLoadClass1', 'measure_heatingrod_number.heatingRodHoursStage1', 'measure_pressure.refrigerantHigh', SPEED];
  for (const name of diagnostic) {
    expect(names([])).not.toContain(name);
    expect(names(['diagnostic'])).toContain(name);
  }
});
