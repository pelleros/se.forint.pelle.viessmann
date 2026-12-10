// @ts-check

'use strict';

// Checks a command against the API's command metadata before it is sent. A command the device
// does not have, that it says cannot run now, or whose parameters it does not take, throws an
// error whose `code` names the user's text (`flow.<code>` in locales/*.json) and whose `tags` fill
// it in (the parameter's name as the API has it); the message keeps the technical detail for the
// log.

/**
 * @param {string} message the technical detail, for the log
 * @param {string} code
 * @param {Record<string, unknown>} tags
 * @returns {Error & { code: string, tags: Record<string, unknown> }}
 */
const refused = (message, code, tags) => Object.assign(new Error(message), { code, tags });

/**
 * @param {Record<string, any> | undefined} metadata the command metadata per feature
 * @param {string} feature
 * @param {string} command
 * @param {Record<string, any>} body
 * @param {{ checkExecutable?: boolean }} [options] `checkExecutable: false` when the metadata may
 *   be older than the device's state (it took a write since), so `isExecutable` is not trusted
 */
function validateCommand(metadata, feature, command, body, { checkExecutable = true } = {}) {
  if (!metadata) return; // Compatibility while older devices refresh their metadata.
  const descriptor = metadata[feature]?.[command];
  if (!descriptor) {
    throw Object.assign(new Error(`Command ${command} is not supported by ${feature}`), { code: 'command_not_supported' });
  }
  if (checkExecutable && descriptor.isExecutable === false) {
    throw Object.assign(new Error(`Command ${command} is currently unavailable for ${feature}`), { code: 'command_not_executable' });
  }
  for (const [name, parameter] of Object.entries(descriptor.params || {})) {
    const value = body[name];
    if (value === undefined) {
      if (parameter.required) throw refused(`Missing required parameter: ${name}`, 'parameter_missing', { parameter: name });
      continue;
    }
    const constraints = parameter.constraints || {};
    if ((parameter.type === 'number' && (typeof value !== 'number' || !Number.isFinite(value)))
      || (parameter.type === 'string' && typeof value !== 'string')
      || (parameter.type === 'boolean' && typeof value !== 'boolean')) {
      throw refused(`Invalid type for ${name}`, 'parameter_wrong_type', { parameter: name });
    }
    if (constraints.enum && !constraints.enum.includes(value)) {
      throw refused(`Unsupported value for ${name}: ${value}`, 'parameter_value_not_supported', { parameter: name, value });
    }
    if ((constraints.min !== undefined && value < constraints.min)
      || (constraints.max !== undefined && value > constraints.max)) {
      throw refused(`${name} is outside the supported range`, 'parameter_out_of_range', { parameter: name });
    }
    if (constraints.stepping && typeof value === 'number') {
      const steps = (value - (constraints.min || 0)) / constraints.stepping;
      if (Math.abs(steps - Math.round(steps)) > 1e-7) {
        throw refused(`${name} must use steps of ${constraints.stepping}`, 'parameter_step', { parameter: name, step: constraints.stepping });
      }
    }
    if ((constraints.minLength !== undefined && value.length < constraints.minLength)
      || (constraints.maxLength !== undefined && value.length > constraints.maxLength)) {
      throw refused(`Invalid length for ${name}`, 'parameter_length', { parameter: name });
    }
  }
}

module.exports = validateCommand;
