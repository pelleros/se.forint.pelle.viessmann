// @ts-check

'use strict';

// A heat pump can be several Viessmann devices, each paired as a ViCare device: its system
// controller has the heating circuits, the hot water and the energy figures, its outdoor unit
// the compressor. Which part a device is, from its stored features.

const COMPRESSOR = /^heating\.compressors\.\d+$/;
const HEAT_USE = /^heating\.(circuits|dhw)(\.|$)/;

/**
 * True for the outdoor unit: a compressor, but no heating circuit and no hot water.
 * @param {string[] | undefined} features the stored features
 * @returns {boolean}
 */
function isOutdoorUnit(features) {
  if (!Array.isArray(features)) return false;
  return features.some((path) => COMPRESSOR.test(path)) && !features.some((path) => HEAT_USE.test(path));
}

module.exports = { isOutdoorUnit };
