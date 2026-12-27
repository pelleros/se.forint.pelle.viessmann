/* eslint-env jest */

'use strict';

// The one-step report for the developer (lib/report.js): installations and every device's
// features of a login, anonymized, with a compact summary for the app's log. Nothing identifying
// may reach the report or the log.

// eslint-disable-next-line global-require
jest.mock('homey-oauth2app', () => require('../../test/helpers/fakeHomeyOAuth2App'));

const {
  collectReport, summarizeReport, describeError, featureText, MAX_DEVICES, MAX_SUMMARY_LINES, MAX_LINE_LENGTH, SEPARATOR, BEGIN, END,
} = require('../report');
const { apiError } = require('../apiError');
const { clientNotOwnedBody, expectNoAccountIds } = require('../../test/helpers/clientNotOwned');
const { loadFixtureDevices, findFixtureDevice } = require('../../test/helpers/fixtureDevices');

const INSTALLATION_ID = 2345678;
const GATEWAY_SERIAL = '7637415022052208';
const BOILER_SERIAL = '7723181102328103';
const PERSONAL = ['Example Street', 'Example City', 'Holiday home', 'someone@example.com'];
const ORIGINALS = [String(INSTALLATION_ID), GATEWAY_SERIAL, BOILER_SERIAL, ...PERSONAL];
const clone = (value) => JSON.parse(JSON.stringify(value));

function installations(devices) {
  return {
    data: [{
      id: INSTALLATION_ID,
      description: 'Holiday home',
      installationType: 'Residential',
      aggregatedStatus: 'WorksProperly',
      address: { street: 'Example Street', city: 'Example City' },
      buildingEmail: 'someone@example.com',
      gateways: [{
        serial: GATEWAY_SERIAL,
        installationId: INSTALLATION_ID,
        gatewayType: 'VitoconnectOptolink',
        version: '2.8.0.0',
        devices,
      }],
    }],
  };
}

const HEATING = {
  gatewaySerial: GATEWAY_SERIAL, id: '0', boilerSerial: BOILER_SERIAL, deviceType: 'heating', modelId: 'E3_Vitocal_25x', roles: ['type:heatpump'],
};
const FEATURES = {
  data: [{
    feature: 'heating.power.consumption.current',
    isEnabled: true,
    uri: `https://api.viessmann-climatesolutions.com/iot/v2/features/installations/${INSTALLATION_ID}/gateways/${GATEWAY_SERIAL}/devices/0/features/x`,
    properties: { status: { type: 'string', value: 'connected' }, value: { type: 'number', unit: 'kilowatt', value: 0.916 } },
    commands: {},
  }, {
    feature: 'heating.dhw.temperature.main',
    isEnabled: true,
    properties: { value: { type: 'number', unit: 'celsius', value: 50 } },
    commands: { setTargetTemperature: { params: { temperature: { type: 'number' } }, isExecutable: true } },
  }, {
    feature: 'heating.boiler.serial',
    isEnabled: true,
    properties: { value: { type: 'string', value: BOILER_SERIAL } },
  }, {
    feature: 'heating.power.consumption.total',
    isEnabled: true,
    properties: { day: { type: 'array', unit: 'kilowattHour', value: [0, 5.5, 4.2, 6.2, 3.4, 3.2, 4.7, 2.9, 1, 2] } },
  }],
};

function client({ devices = [HEATING], features = FEATURES, failFeatures } = {}) {
  return {
    getInstallations: jest.fn(async () => clone(installations(devices))),
    getFeatures: jest.fn(async () => {
      if (failFeatures) throw failFeatures;
      return clone(features);
    }),
  };
}

const expectNothingIdentifying = (text) => ORIGINALS.forEach((original) => expect(text).not.toContain(original));

test('collects installations and features of every device, anonymized', async () => {
  const oAuth2Client = client({
    devices: [HEATING, {
      gatewaySerial: GATEWAY_SERIAL, id: 'zigbee-04cd15fffe0a1b2c', deviceType: 'zigbee', modelId: 'E3_RadiatorActuator', roles: [],
    }],
  });
  const report = await collectReport(oAuth2Client, { appVersion: '2.0.0', now: Date.parse('2026-11-26T12:00:00Z') });

  expect(oAuth2Client.getFeatures).toHaveBeenCalledTimes(1);
  expect(report).toMatchObject({ app: '2.0.0', generatedAt: '2026-11-26T12:00:00.000Z', skippedDevices: ['zigbee E3_RadiatorActuator'] });
  expect(report.devices).toEqual([expect.objectContaining({
    id: '0', deviceType: 'heating', modelId: 'E3_Vitocal_25x', roles: ['type:heatpump'],
  })]);
  expect(report.devices[0].features.data.map((item) => item.feature)).toEqual(FEATURES.data.map((item) => item.feature));
  expectNothingIdentifying(JSON.stringify(report));
});

test('a device whose features fail is in the report with the error; the rest is read', async () => {
  const report = await collectReport(client({ failFeatures: apiError({ status: 402, body: { errorType: 'PACKAGE_NOT_PAID_FOR', message: 'x' } }) }));
  expect(report.devices[0]).toMatchObject({ deviceType: 'heating', error: { status: 402, code: 'PACKAGE_NOT_PAID_FOR' } });
  expect(report.devices[0].features).toBeUndefined();
  expect(describeError(new Error(`connect to /installations/${INSTALLATION_ID}`)).message).toBe('Request failed');
});

test('an account that does not own the Client ID: the report and its summary say so without any id', async () => {
  const notOwned = apiError({ status: 403, body: clientNotOwnedBody() });
  const noFeatures = await collectReport(client({ failFeatures: notOwned }));
  const noInstallations = await collectReport({ getInstallations: async () => Promise.reject(notOwned) });
  expect(noFeatures.devices[0].error).toMatchObject({ status: 403, code: 'FORBIDDEN' });
  expect(noInstallations.error.message).toContain('Only owner of client can use API');
  for (const report of [noFeatures, noInstallations]) {
    expectNoAccountIds(report);
    expectNoAccountIds(summarizeReport(report));
  }
});

test('a login without installations data still gives a report with the error', async () => {
  const failing = {
    getInstallations: jest.fn(async () => {
      throw apiError({ status: 429 });
    }),
  };
  const report = await collectReport(failing);
  expect(report.error).toMatchObject({ status: 429 });
  expect(summarizeReport(report)).toEqual([expect.stringContaining(BEGIN), expect.stringContaining('"status":429'), END]);
});

test('reads at most a few devices (one API call each)', async () => {
  const devices = Array.from({ length: MAX_DEVICES + 2 }, (_, index) => ({ ...HEATING, id: String(index) }));
  const oAuth2Client = client({ devices });
  const report = await collectReport(oAuth2Client);
  expect(oAuth2Client.getFeatures).toHaveBeenCalledTimes(MAX_DEVICES);
  expect(report.skippedDevices).toHaveLength(2);
});

describe('the summary for the log', () => {
  const feature = (name, properties = {}) => ({ feature: name, isEnabled: true, properties });
  const text = (value) => ({ value: { type: 'string', value } });
  // The features a summary shows for each device line, in order
  const shownFeatures = (lines) => {
    const devices = [];
    for (const line of lines) {
      if (line.startsWith('device ')) devices.push([]);
      else if (devices.length > 0 && line.startsWith('  ')) devices[devices.length - 1].push(...line.slice(2).split(SEPARATOR));
    }
    return devices;
  };
  // The summary of an account with these devices (each with its features), checked: it is short
  // enough, no line is too long or breaks, and every feature is there once, whole and in order
  async function wholeSummary(devices) {
    const report = await collectReport({
      getInstallations: async () => clone(installations(devices.map(({ device }) => device))),
      getFeatures: async ({ deviceId }) => ({ data: clone(devices.find(({ device }) => device.id === deviceId).features) }),
    });
    const lines = summarizeReport(report);
    expect(lines.length).toBeLessThanOrEqual(MAX_SUMMARY_LINES);
    for (const line of lines) {
      expect(line.length).toBeLessThanOrEqual(MAX_LINE_LENGTH);
      expect(line).not.toMatch(/[\r\n]/);
    }
    expect(shownFeatures(lines)).toEqual(report.devices.map(({ features }) => features.data.map(featureText)));
    return lines;
  }
  const fixtureDevice = (name, device) => ({ device: { ...HEATING, ...device }, features: findFixtureDevice(name).features.data });
  const madeUpDevice = (names, device) => ({ device: { ...HEATING, ...device }, features: names.map((name) => feature(name, text('x'))) });
  const ROOMS = fixtureDevice('pyvicare/RoomControlOne', { id: 'RoomControl-1', deviceType: 'roomControl', modelId: 'OBNG_RoomControl_One_01' });

  test('shows the values and commands, several features on a line', async () => {
    const lines = summarizeReport(await collectReport(client()));
    expect(lines).toEqual([
      expect.stringContaining(BEGIN),
      'installation anonymized-installation-1: Residential WorksProperly',
      '  gateway VitoconnectOptolink 2.8.0.0 , devices: heating E3_Vitocal_25x',
      'device 0: heating E3_Vitocal_25x, roles type:heatpump, 4 features',
      `  ${[
        'heating.power.consumption.current: status=connected; value=0.916 kilowatt',
        'heating.dhw.temperature.main: value=50 celsius | commands: setTargetTemperature(temperature)',
        'heating.boiler.serial: value=anonymized-serial-2',
        'heating.power.consumption.total: day=[0,5.5,4.2,6.2,3.4,3.2,4.7,2.9,…10] kilowattHour',
      ].join(SEPARATOR)}`,
      END,
    ]);
    expectNothingIdentifying(lines.join('\n'));
  });

  test('a diagnostic report has room for it: at most 60 of its 100 log lines', () => {
    expect(MAX_SUMMARY_LINES).toBe(60);
  });

  test('a heat pump of several devices with room control is whole', async () => {
    const lines = await wholeSummary([
      fixtureDevice('pyvicare/Vitocal200A_SystemController', { id: '0', deviceType: 'systemController', modelId: 'OBNG_SCU_02' }),
      fixtureDevice('pyvicare/Vitocal200A_OutdoorUnit', { id: '1', deviceType: 'outdoorUnit', modelId: 'OBNG_OCU' }),
      // There is no fixture of these two: made up, with the few features such devices report
      madeUpDevice(['device.serial', 'device.variant'], { id: '2', deviceType: 'indoorUnit', modelId: 'OBNG_HIOU' }),
      madeUpDevice(['device.power.consumption.limitation', 'device.power.statusReport.consumption', 'ems.heatingRod.connectionPoint'], { id: 'HEMS', deviceType: 'hems', modelId: 'OBNG_HEMS_14' }),
      ROOMS,
    ]);
    // Heading, installation, gateway and every device on a line of their own
    expect(lines.slice(1, 4).map((line) => line.trim().split(' ')[0])).toEqual(['installation', 'gateway', 'device']);
    expect(lines.filter((line) => line.startsWith('device ')).map((line) => line.split(' ')[2])).toEqual(['systemController', 'outdoorUnit', 'indoorUnit', 'hems', 'roomControl']);
    expect(lines.length).toBeLessThanOrEqual(40);
  });

  test.each(loadFixtureDevices().map(({ name }) => [name]))('%s is whole', async (name) => {
    await wholeSummary([fixtureDevice(name)]);
  });

  test('so is the largest fixture, together with room control', async () => {
    const size = ({ features }) => features.data.map(featureText).join(SEPARATOR).length;
    const [largest] = loadFixtureDevices().sort((one, other) => size(other) - size(one));
    expect(largest.name).toBe('pyvicare/Vitocal250A_TwoCircuits');
    const lines = await wholeSummary([fixtureDevice(largest.name), ROOMS]);
    expect(lines.length).toBeLessThanOrEqual(40);
  });

  test('a longer one keeps its beginning and its end, and says how much is left out', async () => {
    const { data } = findFixtureDevice('pyvicare/Vitocal250A_TwoCircuits').features;
    const devices = Array.from({ length: MAX_DEVICES }, (_, index) => ({ ...HEATING, id: String(index) }));
    const lines = summarizeReport(await collectReport(client({ devices, features: { data } })));
    expect(lines).toHaveLength(MAX_SUMMARY_LINES);
    expect(lines[0]).toContain(BEGIN);
    expect(lines[MAX_SUMMARY_LINES - 1]).toBe(END);
    const [, more, features] = lines[MAX_SUMMARY_LINES - 2].match(/^… (\d+) more lines with (\d+) features, all in the copied report$/);
    const shown = shownFeatures(lines).flat();
    expect(shown).toEqual(devices.flatMap(() => data.map(({ feature: name }) => name)).slice(0, shown.length).map((name) => expect.stringContaining(name)));
    expect(Number(features)).toBe(devices.length * data.length - shown.length);
    expect(Number(more)).toBeGreaterThan(MAX_SUMMARY_LINES);
  });

  test('a value never breaks a line or looks like two features; a feature that is too long has its own line', async () => {
    const long = feature('f.long', Object.fromEntries(Array.from({ length: 40 }, (_, index) => [`p${index}`, { value: 'x'.repeat(30) }])));
    const data = [feature('f.first', text(`a\n b${SEPARATOR}c`)), long, feature('f.last', text('z'))];
    const lines = summarizeReport(await collectReport(client({ features: { data } })));
    expect(lines.slice(4)).toEqual(['  f.first: value=a b | c', `  ${featureText(long)}`, '  f.last: value=z', END]);
    expect(featureText(long).length).toBeGreaterThan(MAX_LINE_LENGTH);
  });

  test('many radio devices take little room: each model once, with its number', async () => {
    const radiator = { ...HEATING, deviceType: 'zigbee', modelId: 'E3_RadiatorActuator' };
    const radiators = Array.from({ length: 40 }, (_, index) => ({ ...radiator, id: `zigbee-${index}` }));
    const lines = summarizeReport(await collectReport(client({ devices: [HEATING, ...radiators] })));
    expect(lines.slice(2, 4)).toEqual([
      '  gateway VitoconnectOptolink 2.8.0.0 , devices: heating E3_Vitocal_25x, zigbee E3_RadiatorActuator (40)',
      'not read: zigbee E3_RadiatorActuator (40)',
    ]);
  });
});
