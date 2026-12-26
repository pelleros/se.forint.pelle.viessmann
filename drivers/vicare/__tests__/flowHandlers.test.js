/* eslint-env jest */

'use strict';

// The Flow cards with a kind (flowHandlers.js): registration, the triggers fired from polled
// values and the conditions that fail while a value is unknown.

const fs = require('fs');
const path = require('path');

// eslint-disable-next-line global-require
jest.mock('homey-oauth2app', () => require('../../../test/helpers/fakeHomeyOAuth2App'));

const ViessmannDriver = require('../driver');
const ViessmannDevice = require('../device');
const {
  FLOW_CONDITIONS, FLOW_ACTIONS, FLOW_TRIGGERS, EXTRA_FLOW_CARDS,
} = require('../flowCards');
const { polledFixtureDevice } = require('../../../test/helpers/polledFixtureDevice');
const { flowCardsFor } = require('../../../test/helpers/capabilityMatrix');
const { ApiQuota, WRITE_BURST_LIMIT } = require('../../../lib/apiQuota');
const { sendCommands } = require('../commands');
const {
  CONDITIONS, TRIGGERS, ACTIONS, AUTOCOMPLETE, checkCondition, fireValueTriggers, runAction, valueTitle,
} = require('../flowHandlers');

const FIXTURES_DIR = path.join(__dirname, '../../../test/fixtures');
const APP_MANIFEST = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../app.json'), 'utf8'));
const clone = (value) => JSON.parse(JSON.stringify(value));
const HEAT_PUMP = JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, 'vitocal_222_features.json'), 'utf8'));
const HEAT_PUMP_ROLES = ['type:heating;integrated', 'type:dhw;integrated', 'type:heatpump'];

const PUMP = 'heating.circuits.0.circulation.pump';
const OUTSIDE = 'heating.sensors.temperature.outside';
const MODE = 'heating.circuits.0.operating.modes.active';

// A driver whose Flow cards record what is registered and fired
function driverWithFlow() {
  const driver = new ViessmannDriver();
  const cards = {};
  const card = (group, id) => {
    const key = `${group}/${id}`;
    if (!cards[key]) {
      cards[key] = {
        registerRunListener: jest.fn((listener) => {
          cards[key].run = listener;
        }),
        registerArgumentAutocompleteListener: jest.fn((arg, listener) => {
          cards[key].autocomplete = { arg, listener };
        }),
        trigger: jest.fn(async () => {}),
      };
    }
    return cards[key];
  };
  driver.homey.flow = {
    getConditionCard: jest.fn((id) => card('condition', id)),
    getActionCard: jest.fn((id) => card('action', id)),
    getDeviceTriggerCard: jest.fn((id) => card('trigger', id)),
  };
  return { driver, cards };
}

// The response with one feature's property changed
function withProperty(dump, featurePath, property, value) {
  const response = clone(dump);
  const item = response.data.find((candidate) => candidate.feature === featurePath);
  item.properties[property] = { ...item.properties[property], value };
  return response;
}

async function pairedHeatPump(driver) {
  const device = new ViessmannDevice();
  device.driver = driver;
  device._roles = HEAT_PUMP_ROLES;
  device._features = HEAT_PUMP.data.filter((feature) => feature.isEnabled).map((feature) => feature.feature);
  await device.initializeCapabilities();
  return device;
}

test('every card kind in flowCards.js has its handler, and every handler a card', () => {
  // The ViCare driver's cards and the extra drivers' own
  const extra = Object.values(EXTRA_FLOW_CARDS);
  const kinds = (mappings, group) => [...Object.values(mappings), ...extra.flatMap((cards) => Object.values(cards[group]))]
    .map((mapping) => mapping.kind).filter(Boolean);
  expect([...new Set(kinds(FLOW_CONDITIONS, 'conditions'))].sort()).toEqual(Object.keys(CONDITIONS).sort());
  expect([...new Set(kinds(FLOW_TRIGGERS, 'triggers'))].sort()).toEqual(Object.keys(TRIGGERS).sort());
  expect([...new Set(kinds(FLOW_ACTIONS, 'actions'))].sort()).toEqual(Object.keys(ACTIONS).sort());
  for (const kind of Object.keys(AUTOCOMPLETE)) expect(ACTIONS[kind] || CONDITIONS[kind]).toBeDefined();
});

describe('registration', () => {
  test('every card gets one run listener; the generic cards get their autocomplete', async () => {
    const { driver, cards } = driverWithFlow();
    await driver.onOAuth2Init();

    for (const [group, mappings] of [['condition', FLOW_CONDITIONS], ['action', FLOW_ACTIONS]]) {
      for (const { id } of Object.values(mappings)) {
        expect([id, cards[`${group}/${id}`].registerRunListener.mock.calls.length]).toEqual([id, 1]);
      }
    }
    expect(cards['action/read-feature-number'].autocomplete.arg).toBe('feature');
    expect(cards['action/read-feature-text'].autocomplete.arg).toBe('feature');
    expect(cards['action/run-feature-command'].autocomplete.arg).toBe('command');
    expect(cards['condition/feature-value-is'].autocomplete.arg).toBe('feature');
    // A kind that several cards share takes the argument from the card's mapping
    expect(cards['action/set-device-operating-mode'].autocomplete.arg).toBe('mode');
    expect(cards['action/set-device-hot-water-mode'].autocomplete.arg).toBe('mode');
    for (const { id } of Object.values(FLOW_TRIGGERS)) expect(cards[`trigger/${id}`]).toBeDefined();
    expect(driver.getValueTriggers('measure_pump_active.circuit0').map(({ mapping }) => mapping.id))
      .toEqual(['circulation-pump-started', 'circulation-pump-stopped']);
    // The trigger of 1.0.16 keeps its own path
    expect(driver.getTriggerCard('thermostat_mode.heating')).toBe(cards['trigger/heating-mode-changed']);
    // A capability without a card of its own has none, and asking costs no error
    expect(driver.getTriggerCard('measure_temperature.outside')).toBeNull();
    expect(driver.getValueTriggers('thermostat_mode.heating')).toEqual([]);
  });

  test('a card that cannot be registered is logged and the others still work', async () => {
    const { driver, cards } = driverWithFlow();
    const { getActionCard } = driver.homey.flow;
    driver.homey.flow.getActionCard = jest.fn((id) => {
      if (id === 'boost-hot-water') throw new Error('no such card');
      return getActionCard(id);
    });
    driver._registerFlowCards();
    expect(driver.error).toHaveBeenCalledWith('Failed to register action boost-hot-water:', expect.any(Error));
    expect(cards['action/end-boosts'].run).toBeDefined();
  });

  test('a card without a kind reads or writes its capability on the device', async () => {
    const { driver, cards } = driverWithFlow();
    driver._registerFlowCards();
    const device = { getCapabilityValue: jest.fn(() => true), writeCapability: jest.fn(async () => true) };

    await expect(cards['condition/compressor-is-running'].run({ device })).resolves.toBe(true);
    expect(device.getCapabilityValue).toHaveBeenCalledWith(FLOW_CONDITIONS.COMPRESSOR_RUNNING.capability);
    await expect(cards['action/set-hot-water-thermostat'].run({ device, temperature: 50 })).resolves.toBe(true);
    expect(device.writeCapability).toHaveBeenCalledWith(FLOW_ACTIONS.SET_DHW_TEMPERATURE.capability, 50);
  });

  test('the heating rod condition answers whether the heating rod runs', async () => {
    const { driver, cards } = driverWithFlow();
    driver._registerFlowCards();
    /** @type {Record<string, any>} */
    const values = { measure_heatingrod_active: true };
    const device = { getCapabilityValue: jest.fn((name) => values[name]) };

    await expect(cards['condition/heating-rod-is-running'].run({ device })).resolves.toBe(true);
    // Also while it is unknown, on a device that only reports that a rod is available
    for (const value of [false, null]) {
      values.measure_heatingrod_active = value;
      await expect(cards['condition/heating-rod-is-running'].run({ device })).resolves.toBe(false);
    }
    expect(FLOW_CONDITIONS.HEATING_ROD_RUNNING.capability).toBe('measure_heatingrod_active');
  });

  test('a card without a kind that cannot be registered is logged and the others still work', () => {
    const { driver, cards } = driverWithFlow();
    const { getConditionCard } = driver.homey.flow;
    driver.homey.flow.getConditionCard = jest.fn((id) => {
      if (id === 'compressor-is-running') throw new Error('no such card');
      return getConditionCard(id);
    });
    driver._registerFlowCards();
    expect(driver.error).toHaveBeenCalledWith('Failed to register condition compressor-is-running:', expect.any(Error));
    expect(cards['condition/burner-is-running'].run).toBeDefined();
  });

  test('the condition and action listeners run the card', async () => {
    const { driver, cards } = driverWithFlow();
    await driver.onOAuth2Init();
    const device = await pairedHeatPump(driver);
    await device.onFeaturesUpdated(clone(HEAT_PUMP), false);

    await expect(cards['condition/outside-temperature-is'].run({ device, comparison: 'above', temperature: -50 })).resolves.toBe(true);
    await expect(cards['action/run-feature-command'].run({ device, command: undefined, parameters: '{}' }))
      .rejects.toThrow('Choose an entry from the list.');
  });
});

describe('triggers from polled values', () => {
  async function polledHeatPump() {
    const { driver, cards } = driverWithFlow();
    await driver.onOAuth2Init();
    const device = await pairedHeatPump(driver);
    return { device, cards };
  }

  test('the first value is no change, so nothing fires', async () => {
    const { device, cards } = await polledHeatPump();
    await device.onFeaturesUpdated(clone(HEAT_PUMP), false);
    expect(device.getCapabilityValue('measure_pump_active.circuit0')).toBe(true);
    for (const id of ['circulation-pump-started', 'circulation-pump-stopped', 'outside-temperature-changed']) {
      expect(cards[`trigger/${id}`].trigger).not.toHaveBeenCalled();
    }
  });

  test('a pump that stops and starts again fires stopped, then started', async () => {
    const { device, cards } = await polledHeatPump();
    await device.onFeaturesUpdated(clone(HEAT_PUMP), false);

    await device.onFeaturesUpdated(withProperty(HEAT_PUMP, PUMP, 'status', 'off'), false);
    expect(device.getCapabilityValue('measure_pump_active.circuit0')).toBe(false);
    expect(cards['trigger/circulation-pump-stopped'].trigger).toHaveBeenCalledTimes(1);
    expect(cards['trigger/circulation-pump-stopped'].trigger).toHaveBeenCalledWith(device, {}, {});
    expect(cards['trigger/circulation-pump-started'].trigger).not.toHaveBeenCalled();

    // The same state again is no change
    await device.onFeaturesUpdated(withProperty(HEAT_PUMP, PUMP, 'status', 'off'), false);
    expect(cards['trigger/circulation-pump-stopped'].trigger).toHaveBeenCalledTimes(1);

    await device.onFeaturesUpdated(clone(HEAT_PUMP), false);
    expect(cards['trigger/circulation-pump-started'].trigger).toHaveBeenCalledTimes(1);
  });

  test('a pump state is compared as the boolean it shows, so an unchanged pump writes nothing', async () => {
    const { device } = await polledHeatPump();
    await device.onFeaturesUpdated(clone(HEAT_PUMP), false);
    device.setCapabilityValue.mockClear();
    await device.onFeaturesUpdated(clone(HEAT_PUMP), false);
    expect(device.setCapabilityValue).not.toHaveBeenCalledWith('measure_pump_active.circuit0', expect.anything());
    // The one-time charge (mapped true/false → activate/deactivate) is not rewritten either
    expect(device.setCapabilityValue).not.toHaveBeenCalledWith('thermostat_mode.hotWaterOneTimeCharge', expect.anything());
  });

  test('a temperature change fires its trigger with the new value', async () => {
    const { device, cards } = await polledHeatPump();
    await device.onFeaturesUpdated(clone(HEAT_PUMP), false);
    await device.onFeaturesUpdated(withProperty(HEAT_PUMP, OUTSIDE, 'value', -3.5), false);
    expect(cards['trigger/outside-temperature-changed'].trigger).toHaveBeenCalledWith(device, { temperature: -3.5 }, {});
    expect(cards['trigger/hot-water-temperature-changed'].trigger).not.toHaveBeenCalled();
  });

  test('a trigger fires after all of the poll\'s values: its Flow reads the poll\'s status text with the new state', async () => {
    const { device, cards } = await polledHeatPump();
    await device.onFeaturesUpdated(clone(HEAT_PUMP), false);
    const before = device.getCapabilityValue('measure_status_text');
    const seen = [];
    cards['trigger/operating-state-changed'].trigger.mockImplementation(async () => {
      seen.push([device.getCapabilityValue('measure_operating_state'), device.getCapabilityValue('measure_status_text')]);
    });
    await device.onFeaturesUpdated(withProperty(HEAT_PUMP, 'heating.compressors.0', 'phase', 'defrost'), false);
    const after = device.getCapabilityValue('measure_status_text');
    expect(after).not.toBe(before);
    expect(seen).toEqual([['defrost', after]]);
    expect(cards['trigger/operating-state-changed'].trigger).toHaveBeenCalledWith(device, { state: 'defrost', stateText: expect.any(String) }, {});
  });

  test('after a gap (value cleared) the first value again is no change', async () => {
    const { device, cards } = await polledHeatPump();
    await device.onFeaturesUpdated(clone(HEAT_PUMP), false);
    const gone = clone(HEAT_PUMP);
    gone.data = gone.data.filter((item) => item.feature !== OUTSIDE);
    await device.onFeaturesUpdated(gone, false);
    expect(device.getCapabilityValue('measure_temperature.outside')).toBeNull();
    await device.onFeaturesUpdated(withProperty(HEAT_PUMP, OUTSIDE, 'value', 9), false);
    expect(cards['trigger/outside-temperature-changed'].trigger).not.toHaveBeenCalled();
  });

  test('updates without triggers (a heating circuit switch) fire nothing', async () => {
    const { device, cards } = await polledHeatPump();
    await device.onFeaturesUpdated(clone(HEAT_PUMP), false);
    await device.onFeaturesUpdated(withProperty(HEAT_PUMP, PUMP, 'status', 'off'), false, { triggers: false });
    expect(cards['trigger/circulation-pump-stopped'].trigger).not.toHaveBeenCalled();
  });

  test('the operating mode trigger of 1.0.16 still fires with its mode token, and the mode\'s title too', async () => {
    const { device, cards } = await polledHeatPump();
    await device.onFeaturesUpdated(clone(HEAT_PUMP), false);
    await device.onFeaturesUpdated(withProperty(HEAT_PUMP, MODE, 'value', 'standby'), false);
    expect(cards['trigger/heating-mode-changed'].trigger).toHaveBeenCalledWith(device, { mode: 'standby', modeText: 'Standby' }, {});
  });
});

describe('the system pressure (Vitodens 200 E3 with TCU: 1.6 bar)', () => {
  const GAS_BOILER = JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, 'vitodens_200_dh_features.json'), 'utf8'));
  const PRESSURE = 'heating.sensors.pressure.supply';
  const enabledFeatures = (dump) => dump.data.filter((feature) => feature.isEnabled).map((feature) => feature.feature);

  async function gasBoiler(features = enabledFeatures(GAS_BOILER)) {
    const { driver, cards } = driverWithFlow();
    await driver.onOAuth2Init();
    const device = new ViessmannDevice();
    device.driver = driver;
    device._roles = ['type:boiler', 'type:heating;integrated', 'type:dhw;integrated'];
    device._features = features;
    await device.initializeCapabilities();
    return { device, cards };
  }

  test('shows the pressure in bar, as Viessmann reports it', async () => {
    const { device } = await gasBoiler();
    await device.onFeaturesUpdated(clone(GAS_BOILER), false);
    expect(device.getCapabilityValue('measure_pressure.system')).toBe(1.6);
    expect(device.getCapabilityOptions('measure_pressure.system')).toEqual(expect.objectContaining({
      units: 'bar', decimals: 1, preventInsights: false,
    }));
  });

  test('a change fires "System pressure changed" with the new pressure; the first value is no change', async () => {
    const { device, cards } = await gasBoiler();
    await device.onFeaturesUpdated(clone(GAS_BOILER), false);
    expect(cards['trigger/system-pressure-changed'].trigger).not.toHaveBeenCalled();
    await device.onFeaturesUpdated(withProperty(GAS_BOILER, PRESSURE, 'value', 0.9), false);
    expect(cards['trigger/system-pressure-changed'].trigger).toHaveBeenCalledWith(device, { pressure: 0.9 }, {});
    expect(cards['trigger/outside-temperature-changed'].trigger).not.toHaveBeenCalled();
  });

  test('the condition compares with the limit the user chose, and fails while no pressure is known', async () => {
    const { device, cards } = await gasBoiler();
    const run = (comparison, pressure) => cards['condition/system-pressure-is'].run({ device, comparison, pressure });
    await expect(run('below', 1)).rejects.toThrow('No current value from Viessmann yet');
    await device.onFeaturesUpdated(withProperty(GAS_BOILER, PRESSURE, 'value', 0.9), false);
    await expect(run('below', 1)).resolves.toBe(true);
    await expect(run('below', 0.9)).resolves.toBe(false);
    await expect(run('above', 0.8)).resolves.toBe(true);
  });

  test('only a device that reports the pressure gets it, and a device paired before gets it from an extended poll', async () => {
    const heatPump = await pairedHeatPump(driverWithFlow().driver);
    expect(heatPump.hasCapability('measure_pressure.system')).toBe(false);

    const { device } = await gasBoiler(enabledFeatures(GAS_BOILER).filter((feature) => feature !== PRESSURE));
    expect(device.hasCapability('measure_pressure.system')).toBe(false);
    await device.onFeaturesUpdated(clone(GAS_BOILER), false);
    expect(device.hasCapability('measure_pressure.system')).toBe(false);
    await device.onFeaturesUpdated(clone(GAS_BOILER), true);
    expect(device.hasCapability('measure_pressure.system')).toBe(true);
    expect(device.getStoreValue('features')).toContain(PRESSURE);
  });
});

describe('the heating curve shift condition', () => {
  const SHIFT = 'measure_curve_number.circuit0Shift';
  const CARD = 'heating-curve-shift-is';
  const COMPOSE = JSON.parse(fs.readFileSync(path.join(__dirname, '../driver.flow.compose.json'), 'utf8'));
  const sent = (device) => device.oAuth2Client.executeCommand.mock.calls.map(([request]) => request);
  // The curve of one heating circuit in a fixture's features
  const setShift = (dump, circuit, shift) => {
    dump.data.find((item) => item.feature === `heating.circuits.${circuit}.heating.curve`).properties.shift.value = shift;
  };

  // A device that has polled a fixture, and the cards as the ViCare driver registers them
  async function polledWithCards(options) {
    const { driver, cards } = driverWithFlow();
    driver._registerFlowCards();
    const { device } = await polledFixtureDevice(options);
    const run = (comparison, shift) => cards[`condition/${CARD}`].run({ device, comparison, shift });
    return { device, cards, run };
  }

  test('answers above and below the shift the user chose (Vitocal 222: shift -8), without an API call', async () => {
    const { device, run } = await polledWithCards();
    expect(device.getCapabilityValue(SHIFT)).toBe(-8);
    await expect(run('above', -9)).resolves.toBe(true);
    await expect(run('above', -8)).resolves.toBe(false);
    await expect(run('below', -7)).resolves.toBe(true);
    await expect(run('below', -8)).resolves.toBe(false);
    // Read-only: the last poll's value, nothing read or written
    expect(device.oAuth2Client.getFeatures).not.toHaveBeenCalled();
    expect(sent(device)).toEqual([]);
  });

  test('"is not" turns the same answer around: a shift at the limit is neither above nor below it', async () => {
    // Homey inverts the card's answer for "is not", which every language offers
    const card = COMPOSE.conditions.find((candidate) => candidate.id === CARD);
    for (const title of Object.values(card.titleFormatted)) expect(title).toMatch(/!\{\{[^|]+\|[^}]+\}\} \[\[comparison\]\] \[\[shift\]\]$/);
    // Kept between -11 and -7: at -7 the shift "is not above -7" and "is not below -11"
    const { run } = await polledWithCards({ change: (dump) => setShift(dump, 0, -7) });
    await expect(run('above', -7)).resolves.toBe(false);
    await expect(run('below', -11)).resolves.toBe(false);
    await expect(run('above', -8)).resolves.toBe(true);
  });

  test('reads the shift of the device\'s own heating circuit, the one the curve actions write (Vitocal 250-A, second circuit)', async () => {
    const { device, cards, run } = await polledWithCards({
      fixture: 'pyvicare/Vitocal250A_TwoCircuits.json',
      heatingCircuitId: '1',
      change: (dump) => {
        setShift(dump, 0, 5);
        setShift(dump, 1, -9);
      },
    });
    expect(device.getCapabilityValue(SHIFT)).toBe(-9);
    await expect(run('below', -8)).resolves.toBe(true);
    await expect(run('above', 0)).resolves.toBe(false);

    await cards['action/adjust-heating-curve-shift'].run({ device, change: 2 });
    expect(sent(device)).toEqual([expect.objectContaining({ feature: 'heating.circuits.1.heating.curve', body: { slope: 0.3, shift: -7 } })]);
    await expect(run('below', -8)).resolves.toBe(false);
    await expect(run('above', -8)).resolves.toBe(true);
  });

  test('a device without the curve is not offered the card, and one without a known shift fails it', async () => {
    const { device, run } = await polledWithCards({
      change: (dump) => {
        dump.data = dump.data.filter((item) => item.feature !== 'heating.circuits.0.heating.curve');
      },
    });
    expect(device.hasCapability(SHIFT)).toBe(false);
    expect(flowCardsFor(device.getCapabilities())).not.toContain(`condition/${CARD}`);
    // The same as the other above/below cards on a value that is not known
    await expect(run('above', 0)).rejects.toThrow('No current value from Viessmann yet');

    const { device: withCurve } = await polledFixtureDevice();
    expect(flowCardsFor(withCurve.getCapabilities())).toContain(`condition/${CARD}`);
  });
});

describe('fireValueTriggers', () => {
  test('a failing trigger is logged and the others still run', async () => {
    const failing = {
      trigger: jest.fn(async () => {
        throw new Error('flow error');
      }),
    };
    const working = { trigger: jest.fn(async () => {}) };
    const device = {
      error: jest.fn(),
      driver: {
        getValueTriggers: () => [
          { card: failing, mapping: { id: 'a', kind: 'changed' } },
          { card: working, mapping: { id: 'b', kind: 'changed' } },
        ],
      },
    };
    await fireValueTriggers(device, 'measure_temperature.outside', 3, 2);
    expect(device.error).toHaveBeenCalledWith('Could not run the trigger a:', expect.any(Error));
    expect(working.trigger).toHaveBeenCalledWith(device, { temperature: 3 }, {});
  });

  test('a driver without value triggers (older test doubles) is fine', async () => {
    await expect(fireValueTriggers({ driver: {} }, 'x', 1, 2)).resolves.toBeUndefined();
  });

  test('valueChanged gives the new value as the card\'s token, and the operating state its title in Homey\'s language too', async () => {
    const card = { trigger: jest.fn(async () => {}) };
    const device = {
      error: jest.fn(),
      driver: { getValueTriggers: () => [{ card, mapping: FLOW_TRIGGERS.OPERATING_STATE_CHANGED }] },
      // The titles of the app's own capabilities are in its manifest
      homey: { manifest: APP_MANIFEST },
      homeyLanguage: () => 'sv',
    };
    await fireValueTriggers(device, 'measure_operating_state', 'defrost', 'heating');
    expect(card.trigger).toHaveBeenCalledWith(device, { state: 'defrost', stateText: 'Avfrostning' }, {});
    // In English where Homey's language has no title, and the code where no title is known
    expect(TRIGGERS.valueChanged('hotWater', 'heating', FLOW_TRIGGERS.OPERATING_STATE_CHANGED, { ...device, homeyLanguage: () => 'it' }))
      .toEqual({ state: 'hotWater', stateText: 'Hot water' });
    expect(TRIGGERS.valueChanged('unknown', 'heating', FLOW_TRIGGERS.OPERATING_STATE_CHANGED, {})).toEqual({ state: 'unknown', stateText: 'unknown' });
    // Options of the device come first (an enum whose values the device sets)
    const withOptions = { ...device, getCapabilityOptions: () => ({ values: [{ id: 'defrost', title: { sv: 'Egen titel' } }] }) };
    expect(TRIGGERS.valueChanged('defrost', 'heating', FLOW_TRIGGERS.OPERATING_STATE_CHANGED, withOptions).stateText).toBe('Egen titel');
    // A program's title comes from the device's options
    const programs = { ...device, getCapabilityOptions: () => ({ values: [{ id: 'comfort', title: { en: 'Comfort', sv: 'Komfortdrift' } }] }) };
    expect(TRIGGERS.valueChanged('comfort', 'normal', FLOW_TRIGGERS.HEATING_PROGRAM_CHANGED, programs)).toEqual({ program: 'comfort', programText: 'Komfortdrift' });
    // No value has no title; cards without a title token keep one token
    expect(valueTitle(device, 'measure_operating_state', null)).toBe('');
    expect(TRIGGERS.valueChanged(1.6, 1.5, FLOW_TRIGGERS.SYSTEM_PRESSURE_CHANGED, device)).toEqual({ pressure: 1.6 });
  });
});

describe('conditions', () => {
  const device = (value) => ({ getCapabilityValue: () => value });
  const IS_ON = FLOW_CONDITIONS.CIRCULATION_PUMP_RUNNING;
  const COMPARE = FLOW_CONDITIONS.OUTSIDE_TEMPERATURE_IS;

  test('isOn answers whether the state is on', () => {
    expect(checkCondition({ device: device(true) }, IS_ON)).toBe(true);
    expect(checkCondition({ device: device(false) }, IS_ON)).toBe(false);
  });

  test('compare answers above and below', () => {
    expect(checkCondition({ device: device(5), comparison: 'above', temperature: 4.5 }, COMPARE)).toBe(true);
    expect(checkCondition({ device: device(5), comparison: 'above', temperature: 5 }, COMPARE)).toBe(false);
    expect(checkCondition({ device: device(5), comparison: 'below', temperature: 5.5 }, COMPARE)).toBe(true);
    expect(checkCondition({ device: device(-2), comparison: 'below', temperature: -2 }, COMPARE)).toBe(false);
    // A card whose number has another name compares with that argument
    const { HEATING_CURVE_SHIFT_IS } = FLOW_CONDITIONS;
    expect(checkCondition({
      device: device(-7), comparison: 'above', shift: -8, temperature: 0,
    }, HEATING_CURVE_SHIFT_IS)).toBe(true);
    expect(checkCondition({ device: device(-7), comparison: 'below', shift: -7 }, HEATING_CURVE_SHIFT_IS)).toBe(false);
  });

  test('equals compares the value with the card\'s argument', () => {
    const { OPERATING_STATE_IS } = FLOW_CONDITIONS;
    expect(checkCondition({ device: device('heating'), state: 'heating' }, OPERATING_STATE_IS)).toBe(true);
    expect(checkCondition({ device: device('defrost'), state: 'heating' }, OPERATING_STATE_IS)).toBe(false);
    expect(() => checkCondition({ device: device(null), state: 'heating' }, OPERATING_STATE_IS)).toThrow('No current value from Viessmann yet');
  });

  test('an unknown value fails the card, in the user\'s language', () => {
    expect(() => checkCondition({ device: device(null) }, IS_ON)).toThrow('No current value from Viessmann yet');
    const translated = { getCapabilityValue: () => null, homey: { __: (key) => `[${key}]` } };
    expect(() => checkCondition({ device: translated, comparison: 'above', temperature: 1 }, COMPARE)).toThrow('[flow.value_unknown]');
  });
});

test('a kind without a handler is refused', async () => {
  await expect(runAction({ device: {} }, { id: 'x', kind: 'nope' })).rejects.toThrow('Unknown Flow card kind: nope (x)');
  expect(() => checkCondition({ device: {} }, { id: 'y', kind: 'nope' })).toThrow('Unknown Flow card kind: nope (y)');
});

describe('the generic condition on any numeric value', () => {
  const { FEATURE_VALUE_IS } = FLOW_CONDITIONS;
  const outside = { name: 'heating.sensors.temperature.outside', path: 'heating.sensors.temperature.outside', property: 'value' };

  test('compares the value (Vitocal 222: outside -3.2 °C) without an API call for a polled value', async () => {
    const { device } = await polledFixtureDevice();
    await expect(checkCondition({
      device, feature: outside, comparison: 'above', value: -5,
    }, FEATURE_VALUE_IS)).resolves.toBe(true);
    await expect(checkCondition({
      device, feature: outside, comparison: 'below', value: -5,
    }, FEATURE_VALUE_IS)).resolves.toBe(false);
    expect(device.oAuth2Client.getFeatures).not.toHaveBeenCalled();
  });

  test('fails when the value is not a number, and offers numbers only', async () => {
    const { device } = await polledFixtureDevice();
    const pump = { name: 'pump', path: 'heating.circuits.0.circulation.pump', property: 'status' };
    await expect(checkCondition({
      device, feature: pump, comparison: 'above', value: 0,
    }, FEATURE_VALUE_IS)).rejects.toThrow('is not a number');
    // The outside sensor reports its value (a number) and its status (text): only the number
    const choices = await AUTOCOMPLETE.compareFeature.choices(device, 'sensors temperature outside');
    expect(choices.map((choice) => choice.name)).toEqual(['heating.sensors.temperature.outside']);
  });
});

describe('a write from a Flow card that a limit refuses', () => {
  // eslint-disable-next-line global-require
  const { userError } = require('../userErrors');
  // eslint-disable-next-line global-require
  const { tryAgainIn } = require('../../../lib/errorMessages');
  // eslint-disable-next-line global-require
  const { WRITE_LIMITS } = require('../writeLimits');
  const HOUR = 60 * 60 * 1000;
  let now;
  beforeEach(() => {
    now = Date.parse('2026-12-10T12:00:00Z');
    jest.spyOn(Date, 'now').mockImplementation(() => now);
  });
  afterEach(() => jest.restoreAllMocks());

  const notified = (device) => device.homey.notifications.createNotification.mock.calls.map(([{ excerpt }]) => excerpt);
  const refusingDevice = (name, error) => ({
    getName: () => name,
    homey: { notifications: { createNotification: jest.fn(async () => {}) } },
    error: jest.fn(),
    writeCapability: jest.fn(async () => {
      throw error;
    }),
  });

  test('still fails, and tells the user once an hour per device and limit, with the device\'s name first', async () => {
    const { driver, cards } = driverWithFlow();
    driver._registerFlowCards();
    const { run } = cards['action/set-hot-water-thermostat'];
    const burst = userError(undefined, 'write_burst', { limit: 20, retry: tryAgainIn(undefined, 4 * 60 * 1000) });
    const heatPump = refusingDevice('Heat pump', burst);

    await expect(run({ device: heatPump, temperature: 50 })).rejects.toBe(burst);
    expect(notified(heatPump)).toEqual([`Heat pump: ${burst.message}`]);
    now += HOUR - 1;
    await expect(run({ device: heatPump, temperature: 50 })).rejects.toBe(burst);
    expect(notified(heatPump)).toHaveLength(1);
    now += 1;
    await expect(run({ device: heatPump, temperature: 50 })).rejects.toBe(burst);
    expect(notified(heatPump)).toHaveLength(2);

    // Another limit, and another device, are told on their own
    const quota = userError(undefined, 'write_quota_reserved', { left: 100, time: '00:00' });
    heatPump.writeCapability.mockRejectedValueOnce(quota);
    await expect(run({ device: heatPump, temperature: 50 })).rejects.toBe(quota);
    expect(notified(heatPump)).toHaveLength(3);
    const boiler = refusingDevice('Boiler', burst);
    await expect(run({ device: boiler, temperature: 50 })).rejects.toBe(burst);
    expect(notified(boiler)).toEqual([`Boiler: ${burst.message}`]);
  });

  test('a write of several commands that a limit stopped after its first step is told too', async () => {
    const { driver, cards } = driverWithFlow();
    driver._registerFlowCards();
    // A program switch on an account with room for its two writes; another write takes the last
    // one while the first command is sent
    const homey = { __: (key) => key };
    const window = ApiQuota.for(homey).writeWindow('session');
    for (let i = 0; i < WRITE_BURST_LIMIT - 2; i++) window.take();
    const switching = {
      homey,
      getStoreValue: (key) => (key === 'OAuth2SessionId' ? 'session' : undefined),
      driver: { plannedCallsPerDay: () => 0 },
      _commands: null,
      _installationId: 'installation',
      _gatewaySerial: 'gateway',
      _deviceId: '0',
      error: jest.fn(),
      oAuth2Client: {
        executeCommand: jest.fn(async () => {
          window.take();
          return { data: { success: true } };
        }),
      },
    };
    const programs = 'heating.circuits.0.operating.programs';
    const partly = await sendCommands(switching, [
      { path: `${programs}.comfort`, command: 'deactivate', parameters: {} },
      { path: `${programs}.eco`, command: 'activate', parameters: {} },
    ]).catch((caught) => caught);
    expect(partly).toMatchObject({ code: 'command_partly_done', cause: { code: 'write_burst' } });

    const heatPump = refusingDevice('Heat pump', partly);
    const { run } = cards['action/set-hot-water-thermostat'];
    await expect(run({ device: heatPump, temperature: 50 })).rejects.toBe(partly);
    expect(notified(heatPump)).toEqual([`Heat pump: ${partly.message}`]);
    expect(partly.message).toMatch(/^The change was only partly made: .*Too many changes to this Viessmann account/);
    // Counted as the burst refusal it is: once an hour
    await expect(run({ device: heatPump, temperature: 50 })).rejects.toBe(partly);
    expect(notified(heatPump)).toHaveLength(1);

    // A write that stopped halfway for another reason tells nothing
    const failed = Object.assign(userError(undefined, 'command_partly_done', { reason: 'busy' }), {
      cause: userError(undefined, 'command_failed_temporarily'),
    });
    const boiler = refusingDevice('Boiler', failed);
    await expect(run({ device: boiler, temperature: 50 })).rejects.toBe(failed);
    expect(notified(boiler)).toEqual([]);
  });

  test('other errors tell nothing', async () => {
    const { driver, cards } = driverWithFlow();
    driver._registerFlowCards();
    const device = refusingDevice('Heat pump', userError(undefined, 'parameter_out_of_range', { parameter: 'temperature' }));
    await expect(cards['action/set-hot-water-thermostat'].run({ device, temperature: 90 })).rejects.toThrow();
    expect(notified(device)).toEqual([]);
  });

  test('a card with a kind: the hourly limit of the heating curve', async () => {
    const { driver, cards } = driverWithFlow();
    driver._registerFlowCards();
    const { device } = await polledFixtureDevice({ clock: { now } });
    device.homey.notifications = { createNotification: jest.fn(async () => {}) };
    device.getName = () => 'Heat pump';
    const { run } = cards['action/set-heating-curve-shift'];
    for (let i = 0; i < WRITE_LIMITS.heatingCurve; i++) await run({ device, shift: i % 2 ? -7 : -6 });
    expect(notified(device)).toEqual([]);
    await expect(run({ device, shift: -5 })).rejects.toMatchObject({ code: 'rate_limited' });
    await expect(run({ device, shift: -5 })).rejects.toMatchObject({ code: 'rate_limited' });
    expect(notified(device)).toEqual([expect.stringMatching(/^Heat pump: Too many changes in a short time/)]);
  });

  test('a write from the device view (a capability listener) tells nothing: the user sees the error there', async () => {
    const { device } = await polledFixtureDevice({ clock: { now } });
    device.homey.notifications = { createNotification: jest.fn(async () => {}) };
    await device.registerCapabilityListeners();
    const at = now;
    for (let i = 0; i < 20; i++) ApiQuota.for(device.homey).writeWindow(undefined, () => at).take();
    now += 5 * 60 * 1000;
    await expect(device.__listeners.get('target_temperature.hotWater')(51)).rejects.toMatchObject({ code: 'write_burst' });
    expect(notified(device)).toEqual([]);
  });
});

describe('chosen values', () => {
  const MODES = [
    { id: 'dhw', title: { en: 'Hot water', sv: 'Varmvatten' } },
    { id: 'standby', title: { en: 'Standby' } },
    { id: 'heatingCooling' },
  ];
  const device = (language) => ({
    getCapabilityOptions: jest.fn(() => ({ values: MODES })),
    homeyLanguage: () => language,
    writeCapability: jest.fn(async () => true),
  });
  const { SET_DEVICE_OPERATING_MODE } = FLOW_ACTIONS;

  test('the choices are the capability\'s values in Homey\'s language, filtered by what was typed', () => {
    const { choices } = AUTOCOMPLETE.chooseValue;
    expect(choices(device('sv'), '', SET_DEVICE_OPERATING_MODE)).toEqual([
      { id: 'dhw', name: 'Varmvatten' }, { id: 'standby', name: 'Standby' }, { id: 'heatingCooling', name: 'heatingCooling' },
    ]);
    expect(choices(device('de'), 'hot', SET_DEVICE_OPERATING_MODE)).toEqual([{ id: 'dhw', name: 'Hot water' }]);
    expect(choices(device('en'), 'cool', SET_DEVICE_OPERATING_MODE).map((choice) => choice.id)).toEqual(['heatingCooling']);
    const without = {
      getCapabilityOptions: () => {
        throw new Error('no capability');
      },
    };
    expect(choices(without, '', SET_DEVICE_OPERATING_MODE)).toEqual([]);
    expect(choices(undefined, '', SET_DEVICE_OPERATING_MODE)).toEqual([]);
  });

  test('the action writes the chosen entry, and refuses text that is not from the list', async () => {
    const target = device('en');
    await runAction({ device: target, mode: { id: 'standby', name: 'Standby' } }, SET_DEVICE_OPERATING_MODE);
    expect(target.writeCapability).toHaveBeenCalledWith('thermostat_mode.heating', 'standby');
    await expect(runAction({ device: target, mode: 'standby' }, SET_DEVICE_OPERATING_MODE)).rejects.toThrow('Choose an entry from the list.');
    expect(target.writeCapability).toHaveBeenCalledTimes(1);
  });
});
