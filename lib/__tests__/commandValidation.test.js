/* eslint-env jest */

'use strict';

const validate = require('../commandValidation');

const metadata = {
  feature: {
    setTemperature: { isExecutable: true, params: { temperature: { type: 'number', required: true, constraints: { min: 10, max: 60, stepping: 0.5 } } } },
    activate: { isExecutable: false },
    setMode: { isExecutable: true, params: { mode: { type: 'string', required: true, constraints: { enum: ['dhw', 'standby'] } } } },
  },
};

test.each([{}, { temperature: 9 }, { temperature: 61 }, { temperature: 20.2 }, { temperature: '20' }, { temperature: NaN }])('rejects invalid temperature parameters: %p', (body) => {
  expect(() => validate(metadata, 'feature', 'setTemperature', body)).toThrow();
});

test('accepts supported values and rejects unavailable, missing and unsupported commands', () => {
  expect(() => validate(metadata, 'feature', 'setTemperature', { temperature: 20.5 })).not.toThrow();
  expect(() => validate(metadata, 'feature', 'activate', {})).toThrow('currently unavailable');
  expect(() => validate(metadata, 'feature', 'unknown', {})).toThrow('not supported');
  expect(() => validate(metadata, 'feature', 'setMode', { mode: 'heating' })).toThrow('Unsupported');
});

test('names the user\'s text of a command the device does not have or cannot run now', () => {
  expect(() => validate(metadata, 'feature', 'activate', {})).toThrow(expect.objectContaining({ code: 'command_not_executable' }));
  expect(() => validate(metadata, 'feature', 'unknown', {})).toThrow(expect.objectContaining({ code: 'command_not_supported' }));
});

test('names the user\'s text of a parameter the command does not take, with the parameter', () => {
  const withText = { feature: { setName: { params: { name: { type: 'string', constraints: { minLength: 1, maxLength: 3 } } } } } };
  const refusal = (body, feature = 'feature', command = 'setTemperature', meta = metadata) => {
    try {
      validate(meta, feature, command, body);
    } catch (error) {
      return { code: error.code, tags: error.tags };
    }
    return undefined;
  };
  expect(refusal({})).toEqual({ code: 'parameter_missing', tags: { parameter: 'temperature' } });
  expect(refusal({ temperature: '20' })).toEqual({ code: 'parameter_wrong_type', tags: { parameter: 'temperature' } });
  expect(refusal({ mode: 'heating' }, 'feature', 'setMode')).toEqual({ code: 'parameter_value_not_supported', tags: { parameter: 'mode', value: 'heating' } });
  expect(refusal({ temperature: 61 })).toEqual({ code: 'parameter_out_of_range', tags: { parameter: 'temperature' } });
  expect(refusal({ temperature: 20.2 })).toEqual({ code: 'parameter_step', tags: { parameter: 'temperature', step: 0.5 } });
  expect(refusal({ name: 'four' }, 'feature', 'setName', withText)).toEqual({ code: 'parameter_length', tags: { parameter: 'name' } });
  // The message keeps the technical detail for the log
  expect(() => validate(metadata, 'feature', 'setTemperature', { temperature: 20.2 })).toThrow('temperature must use steps of 0.5');
});

test('can leave out isExecutable when the metadata may be out of date, and only that', () => {
  expect(() => validate(metadata, 'feature', 'activate', {}, { checkExecutable: false })).not.toThrow();
  expect(() => validate(metadata, 'feature', 'unknown', {}, { checkExecutable: false })).toThrow('not supported');
  expect(() => validate(metadata, 'feature', 'setTemperature', { temperature: 9 }, { checkExecutable: false })).toThrow('outside');
});
