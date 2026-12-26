'use strict';

/**
 * Records what a device of the Homey fake (fakeHomeyOAuth2App) does to an enum capability, in
 * order: the ids of the options set (a list) and the values shown. From then on the device refuses
 * a value its options do not have, as Homey does.
 * @param {any} device
 * @param {string} name
 * @returns {any[]} the steps so far; empty it to start again
 */
function pickerSteps(device, name) {
  /** @type {any[]} */
  const steps = [];
  const ids = (/** @type {{ values?: { id: string }[] }} */ options) => (options.values || []).map(({ id }) => id);
  const { setCapabilityOptions, setCapabilityValue } = device;
  device.setCapabilityOptions = async (/** @type {string} */ id, /** @type {any} */ options) => {
    if (id === name) steps.push(ids(options));
    return setCapabilityOptions.call(device, id, options);
  };
  device.setCapabilityValue = async (/** @type {string} */ id, /** @type {any} */ value) => {
    if (id === name) {
      if (value !== null && !ids(device.getCapabilityOptions(id)).includes(value)) throw new Error(`Invalid enum capability value: ${value}`);
      steps.push(value);
    }
    return setCapabilityValue.call(device, id, value);
  };
  return steps;
}

module.exports = { pickerSteps };
