/* eslint-env jest */

'use strict';

// config/program.js: the program picker (reading the active program, the programs a device
// has, switching programs) and the program titles.

const { PATHS, DERIVED } = require('../config');
const {
  PROGRAMS, RUNNING_ONLY, ECO_PROGRAM, programsFor, programPath,
} = require('../config/program');
const en = require('../../../locales/en.json');
const { featureReader } = require('../../../test/helpers/featureReader');
const { APP_LANGUAGES } = require('../../../test/helpers/languages');

const picker = DERIVED.find((derived) => derived.capabilityName === 'thermostat_mode.heatingProgram');
const ALL = [PATHS.HEATING_CIRCUIT_0_TARGET, PATHS.HEATING_CIRCUIT_0_REDUCED, PATHS.HEATING_CIRCUIT_0_COMFORT, ECO_PROGRAM];
const switchTo = (value, current, features = ALL) => picker.write(value, { features, currentValue: () => current });

test('every program has a title in every app language', () => {
  for (const program of [...PROGRAMS, ...RUNNING_ONLY]) expect(Object.keys(program.title).sort()).toEqual(APP_LANGUAGES);
});

test('the ids never change: Flow tokens and saved Flows have them', () => {
  expect([...PROGRAMS, ...RUNNING_ONLY].map(({ id }) => id))
    .toEqual(['normal', 'reduced', 'comfort', 'eco', 'holiday', 'holidayAtHome', 'standby', 'other']);
});

test('the picker shows the active program, newer program names as the same program, one without an entry of its own as other', () => {
  const active = (value) => picker.derive(featureReader({ [PATHS.HEATING_CIRCUIT_0_PROGRAM]: { value: { value } } }), {});
  expect(['normal', 'normalHeating', 'reduced', 'reducedHeating', 'comfort', 'comfortHeating', 'eco'].map(active))
    .toEqual(['normal', 'normal', 'reduced', 'reduced', 'comfort', 'comfort', 'eco']);
  expect(['holiday', 'holidayAtHome', 'standby'].map(active)).toEqual(['holiday', 'holidayAtHome', 'standby']);
  expect(['fixed', 'external', 'summerEco', 'somethingNew'].map(active)).toEqual(['other', 'other', 'other', 'other']);
  expect(active(undefined)).toBeUndefined();
});

describe('comfort and eco show while their own feature says they are on', () => {
  const ACTIVE = PATHS.HEATING_CIRCUIT_0_PROGRAM;
  const shown = (features, context = { features: ALL }) => picker.derive(featureReader(features), context);
  const on = (value) => ({ active: { value } });
  const reduced = { value: { value: 'reduced' } };

  test('eco while it is on, also when the active program names the reduced level', () => {
    expect(shown({ [ACTIVE]: reduced, [ECO_PROGRAM]: on(true), [PATHS.HEATING_CIRCUIT_0_COMFORT]: on(false) })).toBe('eco');
    expect(shown({ [ACTIVE]: { value: { value: 'normal' } }, [ECO_PROGRAM]: on(true) })).toBe('eco');
    // Known from eco alone while the active program cannot be read
    expect(shown({ [ECO_PROGRAM]: on(true) })).toBe('eco');
  });

  test('comfort while it is on, under either name', () => {
    expect(shown({ [ACTIVE]: { value: { value: 'normal' } }, [PATHS.HEATING_CIRCUIT_0_COMFORT]: on(true), [ECO_PROGRAM]: on(false) })).toBe('comfort');
    const e3 = [PATHS.HEATING_CIRCUIT_0_TARGET_E3, PATHS.HEATING_CIRCUIT_0_COMFORT_E3];
    expect(shown({ [ACTIVE]: { value: { value: 'normalHeating' } }, [PATHS.HEATING_CIRCUIT_0_COMFORT_E3]: on(true) }, { features: e3 })).toBe('comfort');
  });

  test('neither on: the active program, as before', () => {
    const off = { [PATHS.HEATING_CIRCUIT_0_COMFORT]: on(false), [ECO_PROGRAM]: on(false) };
    expect(shown({ [ACTIVE]: reduced, ...off })).toBe('reduced');
    expect(shown({ [ACTIVE]: { value: { value: 'standby' } }, ...off })).toBe('standby');
    expect(shown({ ...off })).toBeUndefined();
  });

  test('a device without an eco feature shows the active program, as before', () => {
    const noEco = [PATHS.HEATING_CIRCUIT_0_TARGET, PATHS.HEATING_CIRCUIT_0_REDUCED, PATHS.HEATING_CIRCUIT_0_COMFORT];
    expect(shown({ [ACTIVE]: reduced, [PATHS.HEATING_CIRCUIT_0_COMFORT]: on(false) }, { features: noEco })).toBe('reduced');
    expect(shown({ [ACTIVE]: { value: { value: 'eco' } } }, { features: noEco })).toBe('eco');
  });

  test('comfort or eco on wins over the holiday program and standby', () => {
    for (const active of ['holiday', 'holidayAtHome', 'standby', 'fixed']) {
      expect(shown({ [ACTIVE]: { value: { value: active } }, [PATHS.HEATING_CIRCUIT_0_COMFORT]: on(true) })).toBe('comfort');
      expect(shown({ [ACTIVE]: { value: { value: active } }, [ECO_PROGRAM]: on(true) })).toBe('eco');
    }
  });

  test('one the app cannot switch on shows only while it is the active program', () => {
    const commandMetadata = { [ECO_PROGRAM]: {}, [PATHS.HEATING_CIRCUIT_0_COMFORT]: { setTemperature: { isExecutable: true } } };
    const context = { features: ALL, commandMetadata };
    expect(shown({ [ACTIVE]: reduced, [ECO_PROGRAM]: on(true) }, context)).toBe('reduced');
    expect(shown({ [ACTIVE]: { value: { value: 'comfort' } }, [PATHS.HEATING_CIRCUIT_0_COMFORT]: on(true) }, context)).toBe('comfort');
  });

  test('normal or reduced chosen while eco shows ends eco (#51)', () => {
    const current = shown({ [ACTIVE]: reduced, [ECO_PROGRAM]: on(true) });
    const eco = {
      path: ECO_PROGRAM, command: 'deactivate', parameters: {}, properties: { 'active.value': false },
    };
    expect(switchTo('normal', current)).toEqual({ commands: [eco], values: {} });
    expect(switchTo('reduced', current)).toEqual({ commands: [eco], values: {} });
    expect(switchTo('comfort', current).commands).toEqual([eco, {
      path: PATHS.HEATING_CIRCUIT_0_COMFORT, command: 'activate', parameters: {}, properties: { 'active.value': true },
    }]);
  });
});

test('the picker offers the programs the device has, and only to devices with one', () => {
  expect(programsFor([PATHS.HEATING_CIRCUIT_0_TARGET_E3, PATHS.HEATING_CIRCUIT_0_COMFORT_E3]).map((program) => program.id))
    .toEqual(['normal', 'comfort']);
  expect(picker.options({ features: ALL }).values.map((value) => value.id)).toEqual(['normal', 'reduced', 'comfort', 'eco']);
  expect(picker.available([])).toBe(false);
  expect(programPath('comfort', [PATHS.HEATING_CIRCUIT_0_COMFORT_E3])).toBe(PATHS.HEATING_CIRCUIT_0_COMFORT_E3);
  expect(programPath('eco', [])).toBeUndefined();
});

describe('switching programs', () => {
  // A program's command, with what it changes in the program's feature
  const command = (path, name) => ({
    path, command: name, parameters: {}, properties: { 'active.value': name === 'activate' },
  });

  test('comfort and eco are switched on; switching one on first switches the other off', () => {
    expect(switchTo('comfort', 'normal')).toEqual({
      commands: [command(PATHS.HEATING_CIRCUIT_0_COMFORT, 'activate')], values: { 'thermostat_mode.heatingProgram': 'comfort' },
    });
    expect(switchTo('eco', 'comfort').commands).toEqual([
      command(PATHS.HEATING_CIRCUIT_0_COMFORT, 'deactivate'), command(ECO_PROGRAM, 'activate'),
    ]);
  });

  test('normal and reduced end comfort or eco and leave the next program to the time program', () => {
    expect(switchTo('normal', 'eco')).toEqual({ commands: [command(ECO_PROGRAM, 'deactivate')], values: {} });
    expect(switchTo('reduced', 'comfort').commands).toEqual([command(PATHS.HEATING_CIRCUIT_0_COMFORT, 'deactivate')]);
    expect(() => switchTo('reduced', 'normal')).toThrow(expect.objectContaining({ code: 'program_follows_schedule' }));
  });

  test('each command says what it changes in its program\'s feature, for the device to show until the next poll', () => {
    const changes = (value, current, features) => switchTo(value, current, features).commands
      .map(({ path, command: name, properties }) => [path, name, properties]);
    // Switching on, after switching the other one off
    expect(changes('eco', 'comfort')).toEqual([
      [PATHS.HEATING_CIRCUIT_0_COMFORT, 'deactivate', { 'active.value': false }],
      [ECO_PROGRAM, 'activate', { 'active.value': true }],
    ]);
    // Ending one: the active program that follows is the time program's, which only a poll tells
    expect(changes('reduced', 'eco')).toEqual([[ECO_PROGRAM, 'deactivate', { 'active.value': false }]]);
    // Newer program names
    expect(changes('comfort', 'normal', [PATHS.HEATING_CIRCUIT_0_TARGET_E3, PATHS.HEATING_CIRCUIT_0_COMFORT_E3]))
      .toEqual([[PATHS.HEATING_CIRCUIT_0_COMFORT_E3, 'activate', { 'active.value': true }]]);
  });

  test('the program shown needs nothing while it is current; otherwise which one to end cannot be told', () => {
    expect(switchTo('normal', 'normal')).toEqual({ commands: [], values: {} });
    expect(() => picker.write('normal', { features: ALL, currentValue: () => 'normal', shownMayBeBehind: true }))
      .toThrow(expect.objectContaining({ code: 'program_follows_schedule' }));
  });

  test('a program the device does not have, or an unknown one, is refused', () => {
    expect(() => switchTo('eco', 'normal', [PATHS.HEATING_CIRCUIT_0_TARGET])).toThrow(expect.objectContaining({ code: 'program_not_available' }));
    expect(() => switchTo('nap', 'normal')).toThrow('Unknown program: nap');
  });
});

describe('what the picker offers', () => {
  const on = (isExecutable) => ({ isExecutable });
  const commands = (comfort, eco) => ({
    [PATHS.HEATING_CIRCUIT_0_COMFORT]: comfort,
    [ECO_PROGRAM]: eco,
  });
  const offered = (commandMetadata, features = ALL) => {
    const { values, setable } = picker.options({ features, commandMetadata });
    return { values: values.map((value) => value.id), setable };
  };

  test('every program to choose where comfort and eco can be switched, also while one cannot run now', () => {
    // As an older heat pump in normal heating
    expect(offered(commands({ activate: on(true), deactivate: on(false) }, { activate: on(true), deactivate: on(false) })))
      .toEqual({ values: ['normal', 'reduced', 'comfort', 'eco'], setable: true });
    // In standby eco can do neither for now, comfort can still be switched on
    expect(offered(commands({ activate: on(true), deactivate: on(false) }, { activate: on(false), deactivate: on(false) })))
      .toEqual({ values: ['normal', 'reduced', 'comfort', 'eco'], setable: true });
    // Comfort running: only ending it can run
    expect(offered(commands({ activate: on(false), deactivate: on(true) }, {})).setable).toBe(true);
  });

  test('only the program running where the app can switch none: comfort following the time program, eco without commands', () => {
    expect(offered(commands({ activate: on(false), deactivate: on(false) }, {})))
      .toEqual({ values: ['normal', 'reduced', 'comfort'], setable: false });
    const e3 = [PATHS.HEATING_CIRCUIT_0_TARGET_E3, PATHS.HEATING_CIRCUIT_0_REDUCED_E3, PATHS.HEATING_CIRCUIT_0_COMFORT_E3];
    expect(offered({ [PATHS.HEATING_CIRCUIT_0_COMFORT_E3]: { activate: on(false), deactivate: on(false), setTemperature: on(true) } }, e3))
      .toEqual({ values: ['normal', 'reduced', 'comfort'], setable: false });
    // Only normal: nothing to switch
    expect(offered({}, [PATHS.HEATING_CIRCUIT_0_TARGET])).toEqual({ values: ['normal'], setable: false });
  });

  test('everything as before while the commands are not known', () => {
    expect(offered(undefined)).toEqual({ values: ['normal', 'reduced', 'comfort', 'eco'], setable: true });
    expect(offered({ [PATHS.HEATING_CIRCUIT_0_TARGET]: {} })).toEqual({ values: ['normal', 'reduced', 'comfort', 'eco'], setable: true });
  });

  test('a program it does not offer shows as itself while it is the active program', () => {
    const metadata = commands({ activate: on(false), deactivate: on(false) }, {});
    const active = (value) => picker.derive(featureReader({ [PATHS.HEATING_CIRCUIT_0_PROGRAM]: { value: { value } } }), { features: ALL, commandMetadata: metadata });
    expect(['normal', 'comfort', 'eco'].map(active)).toEqual(['normal', 'comfort', 'eco']);
  });

  test('a program it does not offer has an entry only while the picker shows it, or is about to', () => {
    const ids = (context) => picker.options({ features: ALL, ...context }).values.map((value) => value.id);
    const four = ['normal', 'reduced', 'comfort', 'eco'];
    for (const { id, title } of RUNNING_ONLY) {
      expect(ids({ currentValue: () => id })).toEqual([...four, id]);
      expect(ids({ currentValue: () => 'normal', nextValue: id })).toEqual([...four, id]);
      expect(picker.options({ features: ALL, currentValue: () => id }).values.at(-1)).toEqual({ id, title });
    }
    expect(ids({ currentValue: () => 'holiday', nextValue: 'standby' })).toEqual([...four, 'holiday', 'standby']);
    expect(ids({ currentValue: () => null, nextValue: null })).toEqual(four);
    // Eco without the command that switches it on
    const commandMetadata = commands({ activate: on(true) }, {});
    expect(ids({ commandMetadata, currentValue: () => 'normal' })).toEqual(['normal', 'reduced', 'comfort']);
    expect(ids({ commandMetadata, currentValue: () => 'eco' })).toEqual(four);
  });

  test('a program without the command that switches it on is refused with the user\'s text, before anything is planned', () => {
    const write = (value, metadata) => () => picker.write(value, { features: ALL, commandMetadata: metadata, currentValue: () => 'normal' });
    expect(write('eco', commands({ activate: on(true) }, {}))).toThrow(expect.objectContaining({ code: 'program_not_switchable' }));
    // One that cannot run now is planned; the command check refuses it when it is sent (commands.js)
    expect(write('comfort', commands({ activate: on(false), deactivate: on(false) }, {}))().commands)
      .toEqual([{
        path: PATHS.HEATING_CIRCUIT_0_COMFORT, command: 'activate', parameters: {}, properties: { 'active.value': true },
      }]);
  });
});

describe('the programs a Flow can choose now, and why none', () => {
  const can = (activate, deactivate) => ({ activate: { isExecutable: activate }, deactivate: { isExecutable: deactivate } });
  // The device's last commands and the values it shows
  const context = ({
    comfort, eco, program = 'normal', mode = 'dhwAndHeating', features = ALL,
  }) => ({
    features,
    commandMetadata: comfort && eco && { [PATHS.HEATING_CIRCUIT_0_COMFORT]: comfort, [ECO_PROGRAM]: eco },
    currentValue: (name) => ({ 'thermostat_mode.heatingProgram': program, 'thermostat_mode.heating': mode })[name],
  });
  const choices = (state) => picker.choices(context(state));
  const refusal = (value, state) => {
    try {
      picker.write(value, context(state));
    } catch (error) {
      return error.code;
    }
    return undefined;
  };
  const READY = { comfort: can(true, false), eco: can(true, false) };
  // As a heat pump reports them while its holiday program runs
  const HOLIDAY = { comfort: can(true, true), eco: can(false, true), program: 'holiday' };

  test('all four while the time program runs and comfort and eco can be switched on', () => {
    expect(choices(READY)).toEqual(['normal', 'reduced', 'comfort', 'eco']);
    expect(choices({ ...READY, program: 'reduced' })).toEqual(['normal', 'reduced', 'comfort', 'eco']);
    // The program not known yet
    expect(choices({ ...READY, program: null })).toEqual(['normal', 'reduced', 'comfort', 'eco']);
    // The commands not known yet
    expect(choices({})).toEqual(['normal', 'reduced', 'comfort', 'eco']);
  });

  test('comfort and eco only while they can be switched on, or are on and can be ended', () => {
    expect(choices({ comfort: can(true, false), eco: can(false, true) })).toEqual(['normal', 'reduced', 'comfort']);
    expect(choices({ comfort: can(false, true), eco: can(true, false) })).toEqual(['normal', 'reduced', 'eco']);
    expect(choices({ comfort: can(false, true), eco: can(true, false), program: 'comfort' })).toEqual(['normal', 'reduced', 'comfort', 'eco']);
    expect(choices({ comfort: can(false, false), eco: {} })).toEqual([]);
  });

  test('no other program while comfort or eco is on and cannot be ended: every switch ends it first', () => {
    const stuck = [can(false, false), { activate: { isExecutable: false } }];
    for (const running of stuck) {
      for (const state of [{ comfort: running, eco: can(true, false), program: 'comfort' }, { comfort: can(true, false), eco: running, program: 'eco' }]) {
        expect(choices(state)).toEqual([]);
        // Not that the program only follows the time program: the other one could be switched on
        expect(picker.noChoice(context(state))).toBe('command_not_executable');
      }
    }
    // One that can be switched on but has no command to end it: only itself
    expect(choices({ comfort: { activate: { isExecutable: true } }, eco: can(true, false), program: 'comfort' })).toEqual(['comfort']);
    // Neither can be switched: the time program decides
    expect(picker.noChoice(context({ comfort: can(false, false), eco: {}, program: 'comfort' }))).toBe('no_program_to_choose');
  });

  test('normal and reduced not while another program runs, which they cannot end', () => {
    expect(choices(HOLIDAY)).toEqual(['comfort']);
    expect(choices({ ...HOLIDAY, comfort: can(false, true) })).toEqual([]);
    for (const { id } of RUNNING_ONLY) expect(choices({ ...READY, program: id })).toEqual(['comfort', 'eco']);
    // Comfort on during the holiday program: normal ends it
    expect(choices({ ...HOLIDAY, comfort: can(false, true), program: 'comfort' })).toEqual(['normal', 'reduced', 'comfort']);
    // ... and eco is a choice again where it can be switched on then
    expect(choices({ comfort: can(false, true), eco: can(true, false), program: 'comfort' })).toEqual(['normal', 'reduced', 'comfort', 'eco']);
  });

  test('all four right after a switch from Homey, while the commands are still those from before it', () => {
    // From the time program: the one switched on is still described as off
    expect(choices({ ...READY, program: 'comfort' })).toEqual(['normal', 'reduced', 'comfort', 'eco']);
    expect(choices({ ...READY, program: 'eco' })).toEqual(['normal', 'reduced', 'comfort', 'eco']);
    // From comfort to eco and back: the one that ended is still described as on, too
    expect(choices({ comfort: can(false, true), eco: can(true, false), program: 'eco' })).toEqual(['normal', 'reduced', 'comfort', 'eco']);
    expect(choices({ comfort: can(true, false), eco: can(false, true), program: 'comfort' })).toEqual(['normal', 'reduced', 'comfort', 'eco']);
    // Not one the device could switch neither on nor off
    expect(choices({ comfort: can(true, false), eco: can(false, false), program: 'comfort' })).toEqual(['normal', 'reduced', 'comfort']);
  });

  // Every combination of what the device lets the app do with comfort and eco, for each program that
  // can be shown. Two offers are for later and not judged here: the program shown itself, and
  // normal and reduced while the time program runs. A program shown as on whose commands are those
  // of one that is off was just switched on from Homey: the commands are older, so ending it is
  // possible, and so is switching on the other one, unless the device could do nothing with it
  test('it offers exactly the programs whose commands can all run', () => {
    const BOTH = [can(true, true), can(true, false), can(false, true), can(false, false)];
    const ONE = [{ activate: { isExecutable: true } }, { activate: { isExecutable: false } }, { deactivate: { isExecutable: true } }, {}];
    const all = ['normal', 'reduced', 'comfort', 'eco'];
    const runs = (value, state) => {
      const { commandMetadata } = context(state);
      if (refusal(value, state) !== undefined) return false;
      const executable = (path, command) => commandMetadata[path][command]?.isExecutable;
      const shownPath = ['comfort', 'eco'].includes(state.program) ? programPath(state.program, ALL) : undefined;
      const older = shownPath && executable(shownPath, 'activate') === true && executable(shownPath, 'deactivate') === false;
      return picker.write(value, context(state)).commands.every(({ path, command }) => {
        if (!older) return executable(path, command) === true;
        return path === shownPath || executable(path, 'activate') === true || executable(path, 'deactivate') === true;
      });
    };
    for (const program of [...all, ...RUNNING_ONLY.map(({ id }) => id)]) {
      const judged = all.filter((id) => id !== program && !(['normal', 'reduced'].includes(program) && ['normal', 'reduced'].includes(id)));
      for (const comfort of [...BOTH, ...ONE]) {
        for (const eco of [...BOTH, ...ONE]) {
          const state = { comfort, eco, program };
          const offered = choices(state).filter((id) => judged.includes(id));
          const possible = judged.filter((id) => runs(id, state));
          expect({ state, refused: offered.filter((id) => !possible.includes(id)) }).toEqual({ state, refused: [] });
          // Nothing that can run is missing either, where the device can switch both on
          if (comfort.activate && eco.activate) expect({ state, offered }).toEqual({ state, offered: possible });
        }
      }
    }
  });

  test('normal and reduced are refused with the reason that holds, which is also why there is nothing to choose', () => {
    const blocked = { comfort: can(false, false), eco: can(false, false) };
    const reasons = {
      holiday: 'program_holiday_running',
      holidayAtHome: 'program_holiday_running',
      standby: 'program_standby_running',
      other: 'program_other_running',
    };
    expect(Object.keys(reasons)).toEqual(RUNNING_ONLY.map(({ id }) => id));
    for (const [program, code] of Object.entries(reasons)) {
      expect(['normal', 'reduced'].map((value) => refusal(value, { ...READY, program }))).toEqual([code, code]);
      expect(picker.noChoice(context({ ...blocked, program }))).toBe(code);
      expect(en.flow[code]).toEqual(expect.any(String));
    }
    // A forced operating mode holds the program, whatever the time program says
    expect(refusal('reduced', { ...blocked, mode: 'forcedNormal' })).toBe('command_not_executable');
    expect(picker.noChoice(context({ ...blocked, mode: 'forcedReduced' }))).toBe('command_not_executable');
    // The time program decides
    expect(refusal('reduced', blocked)).toBe('program_follows_schedule');
    expect(picker.noChoice(context(blocked))).toBe('no_program_to_choose');
  });

  test('the entry of the program running, chosen while it shows, needs nothing; chosen otherwise, it is refused', () => {
    for (const { id } of RUNNING_ONLY) {
      expect(picker.write(id, context({ ...READY, program: id }))).toEqual({ commands: [], values: {} });
      expect(picker.write(id, { ...context({ ...READY, program: id }), shownMayBeBehind: true })).toEqual({ commands: [], values: {} });
      expect(refusal(id, READY)).toBe('program_not_switchable');
    }
    // Eco without the command that switches it on, while it runs
    const noEco = { comfort: can(true, false), eco: {} };
    expect(picker.write('eco', context({ ...noEco, program: 'eco' }))).toEqual({ commands: [], values: {} });
    expect(refusal('eco', noEco)).toBe('program_not_switchable');
  });
});
