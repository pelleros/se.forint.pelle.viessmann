/* eslint-env jest */

'use strict';

// A device paired on 1.0.14 already has the "running" and statistics capabilities, with the
// options 1.0.14 gave them: "Yes"/"No" on the timeline, English-only state texts and no
// Insights for the counters. Options only reach such a device through updateCapabilityOptions(),
// which runs on every start: these tests check that it gets the current options from config.js,
// without re-pairing and without losing a capability.

// eslint-disable-next-line global-require
jest.mock('homey-oauth2app', () => require('../../../test/helpers/fakeHomeyOAuth2App'));

const ViessmannDriver = require('../driver');
const ViessmannDevice = require('../device');
const { getCapabilityOptions } = require('../config');
const { MODE_TITLES } = require('../config/modes');
const { loadPyViCareFixtures, identityOf } = require('../../../test/helpers/pyvicareFixtures');
const { pairedStore1014, capabilitiesFor1014, respond } = require('../../../test/helpers/upgradeFrom1014');
const { APP_LANGUAGES } = require('../../../test/helpers/languages');

const clone = (value) => JSON.parse(JSON.stringify(value));

// The options 1.0.14 set on these capabilities (drivers/vicare/config.js in 1.0.14)
const COUNTER_1014 = { preventInsights: true, preventTag: true };
const OPTIONS_1014 = Object.freeze({
  measure_compressor_active: {
    title: { en: 'Compressor running' }, preventInsights: false, preventTag: false,
  },
  measure_burner_active: {
    title: { en: 'Burner running' },
    titleTrue: { en: 'Yes' },
    titleFalse: { en: 'No' },
    insightsTitleTrue: { en: 'Yes' },
    insightsTitleFalse: { en: 'No' },
    preventInsights: false,
    preventTag: false,
  },
  'measure_compressor_number.compressorHours': { title: { en: 'Compressor runtime' }, units: 'hours', ...COUNTER_1014 },
  'measure_compressor_number.compressorStarts': { title: { en: 'Compressor starts' }, units: 'times', ...COUNTER_1014 },
  'measure_burner_number.burnerHours': { title: { en: 'Burner runtime' }, units: 'hours', ...COUNTER_1014 },
  'measure_burner_number.burnerStarts': { title: { en: 'Burner starts' }, units: 'times', ...COUNTER_1014 },
  'measure_fuelcell_number.operationHours': { title: { en: 'Fuel cell operation hours' }, units: 'hours', ...COUNTER_1014 },
  'measure_fuelcell_number.productionHours': { title: { en: 'Fuel cell production hours' }, units: 'hours', ...COUNTER_1014 },
  'measure_fuelcell_number.productionStarts': { title: { en: 'Fuel cell starts' }, units: 'times', ...COUNTER_1014 },
});

const RUNNING = ['measure_compressor_active', 'measure_burner_active'];
const COUNTERS = Object.keys(OPTIONS_1014).filter((id) => !RUNNING.includes(id));

// PyViCare responses that between them have every capability above
const SCENARIOS = {
  'Vitocaldens222F.json': [
    'measure_compressor_active',
    'measure_compressor_number.compressorHours',
    'measure_compressor_number.compressorStarts',
    'measure_burner_active',
    'measure_burner_number.burnerHours',
    'measure_burner_number.burnerStarts',
  ],
  'VitovalorPT2.json': [
    'measure_burner_active',
    'measure_burner_number.burnerHours',
    'measure_burner_number.burnerStarts',
    'measure_fuelcell_number.operationHours',
    'measure_fuelcell_number.productionHours',
    'measure_fuelcell_number.productionStarts',
  ],
};

const fixtures = loadPyViCareFixtures();

// A device as 1.0.14 left it: paired from the response, with the capabilities 1.0.14 added and
// the options 1.0.14 set on them
function deviceFrom1014(dump) {
  const identity = identityOf(dump);
  const store = { ...identity, ...pairedStore1014(dump), version: '1.0.14' };
  const device = new ViessmannDevice();
  device.driver = new ViessmannDriver();
  device.__store = clone(store);
  device.__data = { id: `${identity.installationId}-${identity.gatewaySerial}-${identity.deviceId}` };
  device.__settings = { heatingCircuit: 'auto' };
  for (const id of capabilitiesFor1014(store)) {
    device.__values.set(id, null);
    if (OPTIONS_1014[id]) device.__options.set(id, clone(OPTIONS_1014[id]));
  }
  device.oAuth2Client = {
    getFeatures: jest.fn(async ({ filter }) => respond(dump, filter)),
    executeCommand: jest.fn(async () => ({ data: { success: true } })),
  };
  return device;
}

beforeEach(() => {
  jest.spyOn(Math, 'random').mockReturnValue(0.5); // regular (filtered) polls only
});

afterEach(() => {
  jest.restoreAllMocks();
});

test('the 1.0.14 options cover every running and statistics capability', () => {
  expect(Object.values(SCENARIOS).flat().sort()).toEqual(expect.arrayContaining(Object.keys(OPTIONS_1014)));
});

test('every option 1.0.14 set is set again, so no old value stays behind if Homey merges options', () => {
  for (const [id, before] of Object.entries(OPTIONS_1014)) {
    expect(Object.keys(getCapabilityOptions(id))).toEqual(expect.arrayContaining(Object.keys(before)));
  }
});

describe.each(Object.entries(SCENARIOS))('a device paired on 1.0.14 from PyViCare %s', (name, capabilities) => {
  const { dump } = fixtures.find((fixture) => fixture.name === name);

  test('had the capabilities, with the 1.0.14 options', () => {
    const device = deviceFrom1014(dump);
    for (const id of capabilities) {
      expect(device.hasCapability(id)).toBe(true);
      expect(device.getCapabilityOptions(id)).toEqual(OPTIONS_1014[id]);
    }
  });

  test('updateCapabilityOptions() gives the existing capabilities the current options', async () => {
    const device = deviceFrom1014(dump);

    await device.updateCapabilityOptions();

    for (const id of capabilities) {
      expect(device.setCapabilityOptions).toHaveBeenCalledWith(id, getCapabilityOptions(id));
      expect(device.getCapabilityOptions(id)).toEqual(getCapabilityOptions(id));
    }
  });

  test('on its first start: translated state texts, Insights for the counters, nothing removed', async () => {
    const device = deviceFrom1014(dump);
    const capabilitiesBefore = device.getCapabilities();

    await device.onOAuth2Init();

    expect(device.removeCapability).not.toHaveBeenCalled();
    expect(device.getCapabilities()).toEqual(expect.arrayContaining(capabilitiesBefore));
    for (const id of capabilities) {
      // Already there: the options come from updateCapabilityOptions(), not from adding it
      expect(device.addCapability).not.toHaveBeenCalledWith(id);
      expect(device.getCapabilityOptions(id)).toEqual(getCapabilityOptions(id));
    }
    for (const id of capabilities.filter((capability) => RUNNING.includes(capability))) {
      const options = device.getCapabilityOptions(id);
      expect(options.insightsTitleTrue.en).toMatch(/ started$/);
      expect(options.insightsTitleFalse.en).toMatch(/ stopped$/);
      expect(Object.keys(options.insightsTitleTrue).sort()).toEqual(APP_LANGUAGES);
      expect(options.titleTrue.de).toBe('Ja');
    }
    for (const id of capabilities.filter((capability) => COUNTERS.includes(capability))) {
      const options = device.getCapabilityOptions(id);
      expect(options.preventInsights).toBe(false);
      expect(options.preventTag).toBe(true);
      expect(['hours', 'times']).not.toContain(options.units);
    }
  });
});

test('a device paired with the longer titles gets the short ones on its next start', async () => {
  const { dump } = fixtures.find((fixture) => fixture.name === 'Vitocaldens222F.json');
  const device = deviceFrom1014(dump);
  // Titles before 2.0.0's short ones, on the capabilities this device had already
  const LONG = {
    target_temperature: 'Room target temperature',
    'target_temperature.hotWater': 'Hot water set point',
    'target_temperature.heatingComfort': 'Comfort temperature',
    'target_temperature.heatingReduced': 'Reduced temperature',
    'measure_pump_active.circuit0': 'Heating circulation pump',
    'measure_pump_active.dhwCirculation': 'Hot water circulation pump',
    'measure_temperature.supply': 'Primary supply temperature',
    'measure_temperature.secondarySupply': 'Secondary supply temperature',
  };
  const had = Object.keys(LONG).filter((id) => device.hasCapability(id));
  expect(had).toEqual(expect.arrayContaining(['target_temperature.hotWater']));
  for (const id of had) device.__options.set(id, { title: { en: LONG[id] } });

  await device.onOAuth2Init();

  for (const id of had) expect(device.getCapabilityOptions(id).title).toEqual(getCapabilityOptions(id).title);
  expect(device.getCapabilityOptions('target_temperature.hotWater').title.sv).toBe('Varmvatten');
});

test('a device paired with the circuit\'s room temperature shows it once after its next start', async () => {
  const { dump } = fixtures.find((fixture) => fixture.name === 'Vitocal200.json');
  const device = deviceFrom1014(dump);
  const ROOM = 'measure_temperature.circuit0_room';
  expect(device.hasCapability(ROOM)).toBe(true);
  expect(device.hasCapability('measure_temperature')).toBe(false);

  await device.onOAuth2Init();

  // The standard room temperature is added and shows the sensor; the circuit's keeps its history
  expect(device.hasCapability('measure_temperature')).toBe(true);
  expect(device.removeCapability).not.toHaveBeenCalled();
  expect(device.getCapabilityOptions(ROOM)).toMatchObject({ uiComponent: null, preventInsights: false, preventTag: false });
  expect(device.getCapabilityOptions('measure_temperature')).not.toHaveProperty('uiComponent');
});

test('a heat pump paired on 2.0.1 shows its hot water modes as Comfort and Eco after its next start', async () => {
  const { dump } = fixtures.find((fixture) => fixture.name === 'Vitocal250A.json');
  const device = deviceFrom1014(dump);
  const MODE = 'thermostat_mode.hotWater';
  const off = getCapabilityOptions(MODE).values.find((mode) => mode.id === 'off');
  // The hot water mode as 2.0.1 gave it to this device: the modes its command accepts, with the
  // titles 2.0.1 had for them
  device.__values.set(MODE, 'efficient');
  device.__options.set(MODE, {
    title: getCapabilityOptions(MODE).title,
    values: [
      {
        id: 'efficientWithMinComfort',
        title: {
          en: 'Efficient, min. comfort', de: 'Effizient, min. Komfort', nl: 'Efficiënt, min. comfort', fr: 'Efficace, confort min.', sv: 'Effektiv, min. komfort', pl: 'Wydajny, min. komfort',
        },
      },
      {
        id: 'efficient',
        title: {
          en: 'Efficient', de: 'Effizient', nl: 'Efficiënt', fr: 'Efficace', sv: 'Effektiv', pl: 'Wydajny',
        },
      },
      off,
    ],
    preventInsights: true,
  });

  await device.onOAuth2Init();

  expect(device.removeCapability).not.toHaveBeenCalled();
  expect(device.addCapability).not.toHaveBeenCalledWith(MODE);
  const { values } = device.getCapabilityOptions(MODE);
  // The same ids, so Flows that set a mode keep working; the titles of eco and comfort
  expect(values.map((mode) => mode.id)).toEqual(['efficientWithMinComfort', 'efficient', 'off']);
  const titleOf = (id) => getCapabilityOptions(MODE).values.find((mode) => mode.id === id).title;
  expect(values.map((mode) => mode.title)).toEqual([titleOf('comfort'), titleOf('eco'), off.title]);
  expect(values.map((mode) => mode.title.sv)).toEqual(['Komfortdrift', 'Spardrift', 'Av']);
});

test('a boiler paired with the earlier Dutch names of the forced modes gets the new ones on its next start', async () => {
  const { dump } = fixtures.find((fixture) => fixture.name === 'Vitodens300W.json');
  const device = deviceFrom1014(dump);
  const MODE = 'thermostat_mode.heating';
  expect(device.hasCapability(MODE)).toBe(true);
  const EARLIER = { forcedNormal: 'Geforceerd normaal', forcedReduced: 'Geforceerd verlaagd' };
  const { values } = device.getCapabilityOptions(MODE) || {};
  device.__options.set(MODE, {
    ...getCapabilityOptions(MODE),
    values: (values || getCapabilityOptions(MODE).values)
      .map((mode) => (EARLIER[mode.id] ? { id: mode.id, title: { ...MODE_TITLES[mode.id], nl: EARLIER[mode.id] } } : mode)),
  });

  await device.onOAuth2Init();

  const shown = device.getCapabilityOptions(MODE).values;
  expect(shown.find((mode) => mode.id === 'forcedNormal').title.nl).toBe('Dagwerking');
  expect(shown.find((mode) => mode.id === 'forcedReduced').title.nl).toBe('Nachtwerking');
});

test('a device paired with the earlier Swedish program names gets the ViCare app\'s on its next start', async () => {
  const { dump } = fixtures.find((fixture) => fixture.name === 'Vitodens300W.json');
  const device = deviceFrom1014(dump);
  const PROGRAM = 'thermostat_mode.heatingProgram';
  const EARLIER = { comfort: 'Komfort', eco: 'Eko' };
  // The program picker as 2.0.1 gave it to this device
  device.__values.set(PROGRAM, 'normal');
  device.__options.set(PROGRAM, {
    ...getCapabilityOptions(PROGRAM),
    values: getCapabilityOptions(PROGRAM).values
      .map((program) => (EARLIER[program.id] ? { id: program.id, title: { ...program.title, sv: EARLIER[program.id] } } : program)),
  });

  await device.onOAuth2Init();

  expect(device.removeCapability).not.toHaveBeenCalled();
  expect(device.addCapability).not.toHaveBeenCalledWith(PROGRAM);
  const shown = device.getCapabilityOptions(PROGRAM).values;
  expect(shown.map((program) => program.id)).toEqual(['normal', 'reduced', 'comfort', 'eco']);
  expect(shown.map((program) => program.title.sv)).toEqual(['Normal', 'Sänkt', 'Komfortdrift', 'Spardrift']);
  // The comfort set point is named for the room, not for the program
  expect(getCapabilityOptions('target_temperature.heatingComfort').title.sv).toBe('Rum – Komfort');
});

test('a device paired before 2.1.0 shows its room set points as Room – Normal, Comfort and Reduced after its next start', async () => {
  const { dump } = fixtures.find((fixture) => fixture.name === 'Vitodens300W.json');
  const device = deviceFrom1014(dump);
  // The titles 2.0.x gave the normal, comfort and reduced set points
  const EARLIER = {
    target_temperature: {
      en: 'Room', de: 'Raum', nl: 'Kamer', fr: 'Ambiance', sv: 'Rum', pl: 'Pomieszczenie',
    },
    'target_temperature.heatingComfort': {
      en: 'Comfort', de: 'Komfort', nl: 'Comfort', fr: 'Confort', sv: 'Komfort', pl: 'Komfortowa',
    },
    'target_temperature.heatingReduced': {
      en: 'Reduced', de: 'Reduziert', nl: 'Verlaagd', fr: 'Réduit', sv: 'Sänkt', pl: 'Zredukowana',
    },
  };
  // As 2.0.x left them on this device
  for (const [name, title] of Object.entries(EARLIER)) {
    device.__options.set(name, { ...getCapabilityOptions(name), title });
    device.__values.set(name, 20);
  }

  await device.onOAuth2Init();

  expect(device.removeCapability).not.toHaveBeenCalled();
  const titles = Object.fromEntries(Object.keys(EARLIER).map((name) => [name, device.getCapabilityOptions(name).title]));
  expect(titles).toEqual({
    target_temperature: {
      en: 'Room – Normal', de: 'Raum – Normal', nl: 'Kamer – Normaal', fr: 'Ambiance – Normal', sv: 'Rum – Normal', pl: 'Pomieszczenie – Normalna',
    },
    'target_temperature.heatingComfort': {
      en: 'Room – Comfort', de: 'Raum – Komfort', nl: 'Kamer – Comfort', fr: 'Ambiance – Confort', sv: 'Rum – Komfort', pl: 'Pomieszczenie – Komfortowa',
    },
    'target_temperature.heatingReduced': {
      en: 'Room – Reduced', de: 'Raum – Reduziert', nl: 'Kamer – Verlaagd', fr: 'Ambiance – Réduit', sv: 'Rum – Sänkt', pl: 'Pomieszczenie – Zredukowana',
    },
  });
  // The hot water and heating set points keep theirs
  expect(device.getCapabilityOptions('target_temperature.heating').title.en).toBe('Heating thermostat');
  expect(device.getCapabilityOptions('target_temperature.hotWater').title.en).toBe('Hot water');
});
