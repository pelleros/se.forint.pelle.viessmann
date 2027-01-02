/* eslint-env jest */

'use strict';

// The device list of the extra devices (extraPairing.js): which Viessmann devices can have them,
// one entry per enabled heating circuit, one for hot water and one per room with a temperature,
// their names, data.ids and what they store.

// eslint-disable-next-line global-require
jest.mock('homey-oauth2app', () => require('../../../test/helpers/fakeHomeyOAuth2App'));

const {
  extraDataId, sourceDevices, extraEntries, deviceList, withUniqueNames, circuitName, heatingDeviceName,
} = require('../extraPairing');
const { translate } = require('../../../lib/errorMessages');
const { findFixtureDevice, FIXTURES_DIR } = require('../../../test/helpers/fixtureDevices');

const t = (key, tags) => translate(undefined, key, tags);
const IDS = { installationId: 900001, gatewaySerial: '9999000000000001', deviceId: '0' };
const sourceOf = (deviceId = '0', modelId = 'E3_Vitocal_250') => ({
  gateway: { installationId: IDS.installationId, serial: IDS.gatewaySerial },
  device: { id: deviceId, modelId, roles: ['type:heatpump'] },
});
const entriesOf = (kind, fixture, source = sourceOf()) => extraEntries(kind, source, findFixtureDevice(fixture).features, { t, version: '2.0.0' });

test('data.ids: the Viessmann device\'s id with the kind and the circuit or room', () => {
  expect(extraDataId('circuit', IDS, '1')).toBe('900001-9999000000000001-0-circuit-1');
  expect(extraDataId('hotWater', IDS)).toBe('900001-9999000000000001-0-hotwater');
  expect(extraDataId('room', { ...IDS, deviceId: 'RoomControl-1' }, '2')).toBe('900001-9999000000000001-RoomControl-1-room-2');
  expect(extraDataId('battery', { ...IDS, deviceId: 'battery-1' })).toBe('900001-9999000000000001-battery-1-battery');
  expect(extraDataId('solarPanels', { ...IDS, deviceId: 'battery-1' })).toBe('900001-9999000000000001-battery-1-solar');
});

test('circuits and hot water are listed for heating devices, rooms for the Smart Climate device', () => {
  // eslint-disable-next-line global-require, import/no-dynamic-require
  const dump = require(`${FIXTURES_DIR}/vitodens_200_e3_installations.json`);
  const installations = Array.isArray(dump) ? { data: dump } : dump;
  expect(sourceDevices('circuit', installations).map(({ device }) => device.id)).toEqual(['0']);
  expect(sourceDevices('hotWater', installations).map(({ device }) => device.id)).toEqual(['0']);
  expect(sourceDevices('room', installations).map(({ device }) => device.id)).toEqual(['RoomControl-1']);
  expect(sourceDevices('room', { data: 'nonsense' })).toEqual([]);
});

test('one thermostat per enabled heating circuit, named after the circuit', () => {
  const entries = entriesOf('circuit', 'pyvicare/Vitocal250A_TwoCircuits');
  expect(entries.map((entry) => [entry.name, entry.data.id])).toEqual([
    ['Heating circuit 1', '900001-9999000000000001-0-circuit-0'],
    ['Heating circuit 2', '900001-9999000000000001-0-circuit-1'],
  ]);
  const [, second] = entries;
  expect(second.capabilities).toEqual(['target_temperature', 'thermostat_mode', 'thermostat_mode.heating', 'thermostat_mode.heatingProgram']);
  expect(second.capabilitiesOptions.target_temperature).toMatchObject({ min: 3, max: 37 });
  expect(second.store).toMatchObject({
    ...IDS, heatingCircuitId: '1', roles: ['type:heatpump'], version: '2.0.0',
  });
  // Only what the thermostat needs, on the circuit-normalized paths
  expect(second.store.features.every((path) => path.startsWith('heating.circuits.0.'))).toBe(true);
  expect(Object.keys(second.store.commandMetadata).every((path) => second.store.features.includes(path))).toBe(true);
  expect(second.store.operatingModes.map((mode) => mode.id)).toEqual(['heating', 'standby']);
  // The programs it can switch to, with their commands
  expect(second.store.features).toEqual(expect.arrayContaining([
    'heating.circuits.0.operating.programs.active', 'heating.circuits.0.operating.programs.comfortHeating', 'heating.circuits.0.operating.programs.reducedHeating',
  ]));
  expect(Object.keys(second.store.commandMetadata['heating.circuits.0.operating.programs.comfortHeating'])).toEqual(expect.arrayContaining(['activate', 'deactivate']));
  expect(second.store.features.some((path) => path.includes('Cooling') || path.includes('summerEco'))).toBe(false);
});

test('a circuit gets a set point only where it is a room set point, and keeps the features that decide it', () => {
  const [weatherCompensated] = entriesOf('circuit', 'pyvicare/Vitocal250A');
  expect(weatherCompensated.store.features).toContain('heating.circuits.0.heating.curve');
  // Stored to decide on the set point only: no limits or commands of its own
  expect(weatherCompensated.store.constraints).not.toHaveProperty(['heating.circuits.0.heating.curve']);
  expect(weatherCompensated.capabilities).toContain('target_temperature');

  // The boiler's water temperature (20–82 °C, no heating curve, no room sensor): heat/off, the
  // operating mode and the program, without a set point
  const [constantTemperature] = entriesOf('circuit', 'pyvicare/Vitodens050W', sourceOf('0', 'Vitodens050W'));
  expect(constantTemperature.capabilities).toEqual(['thermostat_mode', 'thermostat_mode.heating', 'thermostat_mode.heatingProgram']);
  expect(constantTemperature.capabilitiesOptions).not.toHaveProperty('target_temperature');
});

test('a device with only its second circuit (API index 1) gets a thermostat for it, named circuit 2', () => {
  expect(entriesOf('circuit', 'pyvicare/Vitocal200S-with-Vitovent300W').map((entry) => [entry.name, entry.data.id]))
    .toEqual([['Heating circuit 2', '900001-9999000000000001-0-circuit-1']]);
});

test('a hot water heat pump without heating circuits gets hot water only', () => {
  expect(entriesOf('circuit', 'pyvicare/Vitocal262A_T2H-R290')).toEqual([]);
  const [hotWater] = entriesOf('hotWater', 'pyvicare/Vitocal262A_T2H-R290', sourceOf('0', 'E3_Vitocal_262'));
  expect(hotWater.name).toBe('Hot water');
  expect(hotWater.capabilities).toEqual(['target_temperature', 'measure_temperature', 'thermostat_mode', 'dhw_one_time_charge']);
  expect(hotWater.store.features.every((path) => path.startsWith('heating.dhw.'))).toBe(true);
  expect(hotWater.store.operatingModes).toBeUndefined();
});

test('a device without a hot water set point and an installation without rooms list nothing', () => {
  expect(entriesOf('hotWater', 'pyvicare/Vitocal200S_AWB-M-E-AC-201.D10')).toEqual([]);
  expect(entriesOf('room', 'pyvicare/Vitocal250A')).toEqual([]);
});

test('one device per room with a temperature, numbered from 1', () => {
  const rooms = entriesOf('room', 'pyvicare/RoomControlOne', sourceOf('RoomControl-1', 'E3_RoomControl_One_19_03'));
  expect(rooms.map((entry) => [entry.name, entry.data.id, entry.capabilities])).toEqual([
    ['Room 1', '900001-9999000000000001-RoomControl-1-room-0', ['measure_temperature', 'measure_humidity', 'measure_temperature.setPoint']],
    ['Room 2', '900001-9999000000000001-RoomControl-1-room-1', ['measure_temperature', 'measure_humidity', 'measure_temperature.setPoint']],
    // Its humidity sensor is not connected
    ['Room 3', '900001-9999000000000001-RoomControl-1-room-2', ['measure_temperature', 'measure_temperature.setPoint']],
  ]);
  expect(rooms[2].store).toMatchObject({ deviceId: 'RoomControl-1', roomId: '2' });
  expect(rooms[2].store.heatingCircuitId).toBeUndefined();
  expect(rooms[2].store.features.every((path) => path.startsWith('rooms.2.'))).toBe(true);
});

test('a circuit with a name of its own is named so; Viessmann\'s default name is not one', () => {
  const data = [
    { feature: 'heating.circuits.0', properties: { name: { value: 'Heating circuit 0' } } },
    { feature: 'heating.circuits.1', properties: { name: { value: '' } } },
    { feature: 'heating.circuits.1.name', properties: { name: { value: ' Floor heating ' } } },
  ];
  expect(circuitName(data, '0')).toBeUndefined();
  expect(circuitName([{ feature: 'heating.circuits.0', properties: { name: { value: 'Heizkreis 1' } } }], '0')).toBeUndefined();
  expect(circuitName(data, '1')).toBe('Floor heating');
  expect(circuitName(data, '2')).toBeUndefined();
  const raw = findFixtureDevice('pyvicare/Vitocal250A_TwoCircuits').features;
  const named = { ...raw, data: raw.data.map((item) => (item.feature === 'heating.circuits.1' ? { ...item, properties: { ...item.properties, name: { type: 'string', value: 'Upstairs' } } } : item)) };
  expect(extraEntries('circuit', sourceOf(), named, { t, version: '2.0.0' }).map((entry) => entry.name)).toEqual(['Heating circuit 1', 'Upstairs']);
  expect(extraEntries('circuit', sourceOf(), named, { t, version: '2.0.0', withModel: true }).map((entry) => entry.name))
    .toEqual(['Vitocal 250 heating circuit 1', 'Vitocal 250 Upstairs']);
});

describe('a home battery system', () => {
  const batterySource = (deviceId = 'battery-1') => sourceOf(deviceId, 'E3_VitoCharge_06_Lag');
  const without = (fixture, pattern) => ({ data: findFixtureDevice(fixture).features.data.filter((feature) => !pattern.test(feature.feature)) });
  const list = (kind, rawResponse) => extraEntries(kind, batterySource(), rawResponse, { t, version: '2.0.0' });

  test('is listed from its own Viessmann device, never from a heating device', () => {
    const devices = ['heating', 'roomControl', 'electricityStorage'].map((deviceType, id) => ({ id: String(id), deviceType }));
    const installations = { data: [{ gateways: [{ devices }] }] };
    for (const kind of ['battery', 'solarPanels']) expect(sourceDevices(kind, installations).map(({ device }) => device.id)).toEqual(['2']);
    for (const kind of ['circuit', 'hotWater']) expect(sourceDevices(kind, installations).map(({ device }) => device.id)).toEqual(['0']);
  });

  test('is two devices, the battery and its solar panels, each with only what the system reports', () => {
    const [battery] = entriesOf('battery', 'pyvicare/Vitocharge03', batterySource());
    expect(battery).toMatchObject({ name: 'Home battery', data: { id: '900001-9999000000000001-battery-1-battery' } });
    expect(battery.capabilities).toEqual(['measure_battery', 'battery_charging_state', 'measure_power', 'meter_power.charged', 'meter_power.discharged']);
    // Homey's own titles and units, except for the two meters, which need to be told apart
    expect(Object.keys(battery.capabilitiesOptions)).toEqual(['meter_power.charged', 'meter_power.discharged']);
    expect(Object.keys(battery.store)).not.toContain('heatingCircuitId');
    expect(battery.store.features).not.toContain('photovoltaic.production.current');

    const [solar] = entriesOf('solarPanels', 'pyvicare/Vitocharge03', batterySource());
    expect(solar).toMatchObject({ name: 'Solar panels', data: { id: '900001-9999000000000001-battery-1-solar' }, capabilities: ['measure_power', 'meter_power'] });

    // A system that has not reported charged energy yet
    expect(entriesOf('battery', 'pyvicare/Vitocharge05', batterySource())[0].capabilities).not.toContain('meter_power.charged');
  });

  test('without a battery or without solar panels lists only the other', () => {
    const noBattery = without('pyvicare/Vitocharge03', /^ess\.(stateOfCharge|power)$/);
    expect(list('battery', noBattery)).toEqual([]);
    expect(list('solarPanels', noBattery)).toHaveLength(1);
    const noSolar = without('pyvicare/Vitocharge03', /^photovoltaic/);
    expect(list('solarPanels', noSolar)).toEqual([]);
    expect(list('battery', noSolar)).toHaveLength(1);
    for (const kind of ['battery', 'solarPanels']) {
      expect(entriesOf(kind, 'pyvicare/Vitocal250A')).toEqual([]);
      expect(list(kind, /** @type {any} */ ({}))).toEqual([]);
    }
  });

  test('a second battery in the account gets a number, not a model', () => {
    const rawResponse = findFixtureDevice('pyvicare/Vitocharge03').features;
    const reads = ['battery-1', 'battery-2'].map((id) => ({ source: batterySource(id), rawResponse }));
    expect(deviceList('battery', reads, { t, version: '2.0.0' }).map((entry) => entry.name)).toEqual(['Home battery', 'Home battery 2']);
  });
});

describe('the device list', () => {
  const read = (fixture, deviceId = '0', modelId = 'E3_Vitocal_250') => ({ source: sourceOf(deviceId, modelId), rawResponse: findFixtureDevice(fixture).features });
  const names = (kind, reads) => deviceList(kind, reads, { t, version: '2.0.0' }).map((entry) => entry.name);

  test('has short names for one heating device, in Homey\'s language', () => {
    expect(names('circuit', [read('pyvicare/Vitocal250A_TwoCircuits')])).toEqual(['Heating circuit 1', 'Heating circuit 2']);
    expect(names('hotWater', [read('pyvicare/Vitocal250A_TwoCircuits')])).toEqual(['Hot water']);
    // eslint-disable-next-line global-require
    const SV = require('../../../locales/sv.json');
    const homeySv = { __: (key, tags) => key.split('.').reduce((node, part) => node?.[part], SV).replace(/__(\w+)__/g, (match, tag) => tags[tag]) };
    const sv = (key, tags) => translate(homeySv, key, tags);
    expect(deviceList('circuit', [read('pyvicare/Vitocal250A_TwoCircuits')], { t: sv, version: '2.0.0' }).map((entry) => entry.name))
      .toEqual(['Värmekrets 1', 'Värmekrets 2']);
    expect(deviceList('hotWater', [read('pyvicare/Vitocal250A_TwoCircuits')], { t: sv, version: '2.0.0' })[0].name).toBe('Varmvatten');
  });

  test('adds the model when the entries come from more than one heating device', () => {
    const reads = [read('pyvicare/Vitocal250A_TwoCircuits'), read('vitodens_200_e3', '1', 'E3_Vitodens_200_0821')];
    expect(names('circuit', reads)).toEqual(['Vitocal 250 heating circuit 1', 'Vitocal 250 heating circuit 2', 'Vitodens 200 heating circuit 1']);
    expect(names('hotWater', reads)).toEqual(['Vitocal 250 hot water', 'Vitodens 200 hot water']);
    // A second heating device without circuits or hot water adds nothing to tell apart
    expect(names('circuit', [read('pyvicare/Vitocal250A_TwoCircuits'), read('pyvicare/Vitocal262A_T2H-R290', '1', 'E3_Vitocal_262')]))
      .toEqual(['Heating circuit 1', 'Heating circuit 2']);
    expect(names('hotWater', [read('pyvicare/Vitocal200S_AWB-M-E-AC-201.D10', '1'), read('pyvicare/Vitocal250A_TwoCircuits')])).toEqual(['Hot water']);
  });

  test('numbers names that still clash', () => {
    // Two heating devices of the same model
    const reads = [read('pyvicare/Vitocal250A_TwoCircuits'), read('pyvicare/Vitocal250A_TwoCircuits', '1')];
    expect(names('hotWater', reads)).toEqual(['Vitocal 250 hot water', 'Vitocal 250 hot water 2']);
    const rooms = [read('pyvicare/RoomControlOne', 'RoomControl-1', 'E3_RoomControl_One_19_03'), read('pyvicare/RoomControlOne', 'RoomControl-2', 'E3_RoomControl_One_19_03')];
    expect(names('room', rooms)).toEqual(['Room 1', 'Room 2', 'Room 3', 'Room 1 2', 'Room 2 2', 'Room 3 2']);
    expect(deviceList('room', [], { t, version: '2.0.0' })).toEqual([]);
  });
});

test('without a product name the model is what the device is', () => {
  expect(heatingDeviceName({ modelId: 'E3_Vitodens_200_0821' }, t)).toBe('Vitodens 200');
  expect(heatingDeviceName({ modelId: 'CU401B_S_64', roles: ['type:heatpump'] }, t)).toBe('Viessmann heat pump');
});

test('two devices of the same name are numbered', () => {
  const named = (name) => ({ name, data: { id: name } });
  expect(withUniqueNames([named('Vitocal 250 hot water'), named('Vitocal 250 hot water'), named('Other')]).map((entry) => entry.name))
    .toEqual(['Vitocal 250 hot water', 'Vitocal 250 hot water 2', 'Other']);
});
