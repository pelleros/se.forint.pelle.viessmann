/* eslint-env jest */

'use strict';

// The released manifest's IDs, frozen (test/release-2.0.2/manifest-ids.json): the current
// app.json must keep every one unchanged. Unlike registry.json, which is edited along with the
// code, this copy is never edited, so a change that drops a released ID cannot also drop it here.
// Something may be added (a capability, a card, a dropdown value, a token, a setting), nothing
// removed or changed.

const { spawnSync } = require('child_process');
const path = require('path');
const app = require('../../../app.json');
const frozen = require('../../../test/release-2.0.2/manifest-ids.json');
const { manifestIds } = require('../../../test/helpers/manifestIds');

const REPO_ROOT = path.join(__dirname, '../../..');
const current = manifestIds(app);

// Released IDs dropped on purpose, each with its reason
const DROPPED = {
  'capability measure_scop_number': 'the definition of the SCOP capabilities, retired with them (registry.json retiredCapabilities); a device removes them at start',
};

/**
 * Whether a device argument's filter matches at least the devices the released one matched: the
 * same keys, each with at least the released alternatives (`a|b`).
 * @param {string | null} before
 * @param {string | null} now
 */
function filterKeeps(before, now) {
  const parse = (filter) => new Map((filter || '').split('&').filter(Boolean).map((part) => {
    const [key, value = ''] = part.split('=');
    return [key, value.split('|')];
  }));
  const was = parse(before);
  const is = parse(now);
  return [...is.keys()].every((key) => was.has(key))
    && [...was].every(([key, values]) => values.every((value) => is.get(key)?.includes(value)));
}

/**
 * Lists every difference that would break something released, with where it is.
 * @param {any} before
 * @param {any} now
 * @returns {string[]}
 */
function lost(before, now) {
  const problems = [];
  for (const [id, type] of Object.entries(before.capabilities)) {
    if (now.capabilities[id] !== type && !(`capability ${id}` in DROPPED)) problems.push(`capability ${id}: ${type} → ${now.capabilities[id] ?? 'missing'}`);
  }
  for (const [id, driver] of Object.entries(before.drivers)) {
    const after = now.drivers[id];
    if (!after) {
      problems.push(`driver ${id}: missing`);
      continue;
    }
    if (after.class !== driver.class) problems.push(`driver ${id}: class ${driver.class} → ${after.class}`);
    for (const capability of driver.capabilities) {
      if (!after.capabilities.includes(capability)) problems.push(`driver ${id}: pairing capability ${capability} missing`);
    }
    for (const [setting, { type, values }] of Object.entries(driver.settings)) {
      const now_ = after.settings[setting];
      if (!now_) problems.push(`driver ${id}: setting ${setting} missing`);
      else if (now_.type !== type) problems.push(`driver ${id}: setting ${setting} type ${type} → ${now_.type}`);
      else values.filter((value) => !now_.values.includes(value)).forEach((value) => problems.push(`driver ${id}: setting ${setting} value ${value} missing`));
    }
  }
  for (const [kind, cards] of Object.entries(before.flow)) {
    for (const [id, card] of Object.entries(cards)) {
      const after = now.flow[kind][id];
      if (!after) {
        problems.push(`${kind} ${id}: missing`);
        continue;
      }
      // The same arguments in the same order: an added one would leave saved Flows without it
      const names = (args) => args.map((arg) => `${arg.name}:${arg.type}`).join(', ');
      if (names(after.args) !== names(card.args)) problems.push(`${kind} ${id}: arguments ${names(card.args)} → ${names(after.args)}`);
      for (const arg of card.args) {
        const now_ = after.args.find((candidate) => candidate.name === arg.name);
        if (now_ && !filterKeeps(arg.filter, now_.filter)) problems.push(`${kind} ${id}: ${arg.name} filter ${arg.filter} → ${now_.filter}`);
        arg.values.filter((value) => !now_?.values.includes(value)).forEach((value) => problems.push(`${kind} ${id}: ${arg.name} value ${value} missing`));
      }
      for (const token of card.tokens) {
        if (!after.tokens.some((candidate) => candidate.name === token.name && candidate.type === token.type)) {
          problems.push(`${kind} ${id}: token ${token.name} (${token.type}) missing or changed`);
        }
      }
    }
  }
  return problems;
}

const hasRelease = spawnSync('git', ['cat-file', '-e', `${frozen.commit}^{commit}`], { cwd: REPO_ROOT }).status === 0;
// CI fetches the whole history (ci.yml): there a missing commit fails instead of skipping
(hasRelease || process.env.CI ? test : test.skip)('the frozen IDs are those of the released manifest', () => {
  const released = spawnSync('git', ['show', `${frozen.commit}:app.json`], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  expect(released.status).toBe(0);
  const { capabilities, drivers, flow } = frozen;
  expect({ capabilities, drivers, flow }).toEqual(manifestIds(JSON.parse(released.stdout)));
});

test('the frozen copy covers every kind of ID', () => {
  expect(Object.keys(frozen.capabilities).length).toBeGreaterThan(20);
  expect(Object.keys(frozen.drivers).sort()).toEqual(['heating-circuit', 'hot-water', 'room', 'vicare']);
  expect(Object.keys(frozen.drivers.vicare.settings).length).toBeGreaterThan(3);
  for (const kind of ['triggers', 'conditions', 'actions']) expect(Object.keys(frozen.flow[kind]).length).toBeGreaterThan(10);
});

test('the current manifest keeps every released ID unchanged', () => {
  expect(lost(frozen, current)).toEqual([]);
});

test('every dropped ID is a released one that is gone', () => {
  for (const key of Object.keys(DROPPED)) {
    const [, id] = key.split(' ');
    expect(frozen.capabilities[id]).toBeDefined();
    expect(current.capabilities[id]).toBeUndefined();
  }
});

test('a device filter may match more devices, never fewer', () => {
  expect(filterKeeps('driver_id=vicare&capabilities=a|b', 'driver_id=vicare&capabilities=a|b|c')).toBe(true);
  expect(filterKeeps('driver_id=vicare&capabilities=a|b', 'driver_id=vicare&capabilities=a')).toBe(false);
  expect(filterKeeps('driver_id=vicare', 'driver_id=vicare&capabilities=a')).toBe(false);
  expect(filterKeeps('driver_id=vicare', 'driver_id=room')).toBe(false);
  expect(filterKeeps(null, null)).toBe(true);
});

test('a lost or changed ID is found', () => {
  const changed = JSON.parse(JSON.stringify(current));
  const [capability] = Object.keys(changed.capabilities);
  delete changed.capabilities[capability];
  changed.drivers.vicare.class = 'other';
  const [setting] = Object.keys(changed.drivers.vicare.settings);
  delete changed.drivers.vicare.settings[setting];
  const [trigger] = Object.entries(changed.flow.triggers).find(([, card]) => card.tokens.length > 0);
  changed.flow.triggers[trigger].tokens.pop();
  const [action] = Object.entries(changed.flow.actions).find(([, card]) => card.args.some((arg) => arg.values.length > 0));
  const dropdown = changed.flow.actions[action].args.find((arg) => arg.values.length > 0);
  dropdown.values.shift();
  const [condition] = Object.keys(changed.flow.conditions);
  changed.flow.conditions[condition].args.push({
    name: 'added', type: 'number', filter: null, values: [],
  });

  const problems = lost(frozen, changed);
  expect(problems).toEqual(expect.arrayContaining([
    expect.stringContaining(`capability ${capability}`),
    'driver vicare: class heater → other',
    `driver vicare: setting ${setting} missing`,
    expect.stringContaining(`triggers ${trigger}: token`),
    expect.stringContaining(`actions ${action}: ${dropdown.name} value`),
    expect.stringContaining(`conditions ${condition}: arguments`),
  ]));
});
