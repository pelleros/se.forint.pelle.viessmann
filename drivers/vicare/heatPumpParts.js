// @ts-check

'use strict';

// A heat pump can be several Viessmann devices, each paired as a ViCare device: its system
// controller has the heating circuits, the hot water and the energy figures, its outdoor unit
// the compressor. Which part a device is, and whether a heat pump heats nothing but hot water, from
// its stored features: a poll reads only some of them.

const COMPRESSOR = /^heating\.compressors\.\d+$/;
const HEATING_CIRCUIT = /^heating\.circuits(\.|$)/;
const HOT_WATER = /^heating\.dhw(\.|$)/;

/**
 * Whether a feature list has a path of each of `present` and none of `absent`; false without one.
 * @param {string[] | undefined} features
 * @param {{ present: RegExp[], absent: RegExp[] }} paths
 * @returns {boolean}
 */
function matches(features, { present, absent }) {
  if (!Array.isArray(features)) return false;
  const has = (/** @type {RegExp} */ pattern) => features.some((path) => pattern.test(path));
  return present.every(has) && !absent.some(has);
}

/**
 * True for the outdoor unit: a compressor, but no heating circuit and no hot water.
 * @param {string[] | undefined} features the stored features
 * @returns {boolean}
 */
function isOutdoorUnit(features) {
  return matches(features, { present: [COMPRESSOR], absent: [HEATING_CIRCUIT, HOT_WATER] });
}

/**
 * True for a heat pump that heats nothing but hot water: a compressor and hot water, but no
 * heating circuit. Any path of any circuit counts as one, so a list that says too much, as some
 * old pairings have, never makes a heat pump one of these.
 * @param {string[] | undefined} features the stored features
 * @returns {boolean}
 */
function heatsOnlyHotWater(features) {
  return matches(features, { present: [COMPRESSOR, HOT_WATER], absent: [HEATING_CIRCUIT] });
}

module.exports = { isOutdoorUnit, heatsOnlyHotWater };
