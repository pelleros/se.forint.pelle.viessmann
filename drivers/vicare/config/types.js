// @ts-check

'use strict';

// JSDoc types of the feature configuration (no runtime code).

/**
 * Text per language, e.g. `{ en: 'Hot water', de: 'Warmwasser' }`.
 * @typedef {Record<string, string>} Translated
 */

/**
 * How a capability value is written back with `executeCommand`: a named command whose
 * parameters all get the value (`parameterMapping`: capability value key → API parameter), or
 * the value itself as the command name (`useValueAsCommand`, mapped through `valueMapping`).
 * @typedef {object} CommandConfig
 * @property {string} [name]
 * @property {Record<string, string>} [parameterMapping]
 * @property {boolean} [useValueAsCommand]
 */

/**
 * One Homey capability fed by a feature.
 * @typedef {object} CapabilityConfig
 * @property {string} capabilityName e.g. `measure_temperature.hotWater`
 * @property {string} propertyPath dot path inside the feature's `properties`, e.g. `value.value`
 * @property {CommandConfig} [command]
 * @property {Record<string, any>} [valueMapping] API value → capability value
 * @property {Record<string, any>} capabilityOptions passed to `setCapabilityOptions`
 * @property {string} [enumParameter] for an enum capability: the command parameter whose
 *   `enum` constraint lists the values this device accepts; `values` is narrowed to them
 * @property {string} [computed] the device computes the value itself from the feature (see
 *   computedValues.js and deviceMonitor.js), e.g. a unit conversion or a counter difference;
 *   `readValues` leaves such capabilities out
 * @property {string} [mirroredBy] a capability that shows the same value (a standard capability
 *   of 2.0.0): on a device that has it, this one is hidden from the device view
 *   (`uiComponent: null`) and stays for Flows, tags and Insights
 * @property {(metadata: StoredMetadata) => (boolean | undefined)} [available] an extra
 *   condition for having the capability, on what the device stores: true adds it, false leaves
 *   it out (and takes it from a device that has it), undefined (cannot tell yet, e.g. no limits
 *   are stored) adds it to no device and takes it from none
 */

/**
 * What a device stores about its Viessmann device that a capability's `available` reads.
 * @typedef {object} StoredMetadata
 * @property {string[]} features stored feature paths (circuit-normalized)
 * @property {Record<string, Record<string, any>>} [constraints] per feature: parameter → constraints
 */

/**
 * The capabilities of one feature path.
 * @typedef {object} FeatureConfig
 * @property {string} [requireRole] only for devices whose (effective) roles contain it
 * @property {string} [fallbackFor] another feature path this one stands in for when it has no value
 * @property {boolean} [alwaysAdd] every device gets the capabilities, also when it does not report
 *   the feature (the app feeds them from elsewhere too)
 * @property {string} [group] an optional group (see optionalGroups.js): its capabilities are added only
 *   while the device setting of the group is on
 * @property {CapabilityConfig[]} capabilities
 */

/**
 * Reads a property of a feature in the current response: undefined when the feature is not
 * reported as enabled and connected, or when the device's roles do not allow its path.
 * @typedef {(path: string, propertyPath: string) => (string | number | boolean | null | undefined)} FeatureReader
 */

/**
 * What a derived capability can know about the device: its stored features, operating modes
 * and command metadata, the readings of this response so far (capability name → value) and
 * Homey's language.
 * @typedef {object} DeviceContext
 * @property {string[]} [features]
 * @property {{ id: string }[]} [operatingModes]
 * @property {Record<string, any>} [commandMetadata] the commands per feature path, as last read
 * @property {string[]} [capabilities] the capabilities the device has
 * @property {Map<string, any>} [readings]
 * @property {boolean | null} [heatingRodRuns] whether the heating rod runs by its runtime
 *   (heatingRod.js): null when that cannot tell yet, undefined without a runtime
 * @property {string} [language]
 * @property {(capabilityName: string) => any} [currentValue] the device's current value
 * @property {any} [nextValue] for a capability's `options`: the value it is about to show, which
 *   its options must have before it does
 * @property {(path: string) => boolean} [reports] whether the response a derived value is
 *   computed from lists the feature at all (enabled or not)
 * @property {(path: string) => number | undefined} [reportedAt] when the feature was reported
 *   (epoch milliseconds), undefined without a timestamp
 * @property {number} [now] the time the values are read at (epoch milliseconds)
 * @property {boolean} [shownMayBeBehind] a write from Homey asks for the value the device shows,
 *   but that value may be behind the heating system (echoGuard.js): a write that would send
 *   nothing because the value is in effect sends it again
 */

/**
 * One command of a derived write. `properties`: what it changes in its feature (property path →
 * value, e.g. `active.value` → true), which the device keeps in the features it last heard of
 * once the command succeeded, so that what is derived from them follows it until the next poll.
 * @typedef {object} DerivedCommand
 * @property {string} path
 * @property {string} command
 * @property {Record<string, any>} parameters
 * @property {Record<string, any>} [properties]
 */

/**
 * The commands a write to a derived capability sends, in order, and the capability values to
 * show once all of them succeeded.
 * @typedef {object} DerivedWrite
 * @property {DerivedCommand[]} commands
 * @property {Record<string, any>} values
 */

/**
 * A capability computed from one or more features, possibly of other theme modules. It is
 * added when one of its `sources` is stored (and allowed by that path's `requireRole`), also a
 * source whose own capabilities are in an optional group that is off.
 * @typedef {object} DerivedCapabilityConfig
 * @property {string} capabilityName
 * @property {string[]} sources feature paths it reads; they must be in PATHS to be polled
 * @property {(read: FeatureReader, context: DeviceContext) => any} derive the value from a
 *   response: undefined when it cannot tell (the last value stays), null when unknown
 * @property {Record<string, any>} capabilityOptions
 * @property {(context: DeviceContext) => Record<string, any>} [options] options that depend
 *   on the device (e.g. enum `values`), merged over `capabilityOptions`
 * @property {(features: string[]) => boolean} [available] an extra condition on the stored
 *   features for adding the capability
 * @property {(value: any, context: DeviceContext) => DerivedWrite} [write] makes the
 *   capability writable; throws a user-facing error for a value the device cannot take
 * @property {string[]} [followsCommands] options that depend on the commands the device can run
 *   now or on the value shown: set again when a poll or a value shown changed them
 * @property {(context: DeviceContext) => string[]} [choices] the values a write can set now (a
 *   Flow action's autocomplete offers only these); without it, every value
 * @property {(context: DeviceContext) => string} [noChoice] with `choices`: the key of the user's
 *   text (`flow.<key>`) for why there are none now
 */

/**
 * What every theme module exports.
 * @typedef {object} ConfigModule
 * @property {Record<string, string>} PATHS constant name → feature path
 * @property {Record<string, FeatureConfig>} FEATURES feature path → its capabilities
 * @property {DerivedCapabilityConfig[]} [DERIVED] capabilities computed from several features
 */

module.exports = {};
