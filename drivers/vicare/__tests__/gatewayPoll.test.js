/* eslint-env jest */

'use strict';

// What one read for a whole gateway needs to decide (gatewayPoll.js), and whether a device's part
// of an answer counts as its poll (gatewayPart.js). The requests are in gatewayReader.test.js.

// eslint-disable-next-line global-require
jest.mock('homey-oauth2app', () => require('../../../test/helpers/fakeHomeyOAuth2App'));

const {
  gatewayKey, withinLength, filterOf, splitByDevice, named, faultOf, GatewayRead, MAX_FILTER_LENGTH, FIRST_RETRY, LONGEST_RETRY,
} = require('../gatewayPoll');
const GatewayPart = require('../gatewayPart');
const { pollFilter } = require('../pollPlan');
const { pollPaths } = require('../extraProfiles');
const { apiError, tokenError } = require('../../../lib/apiError');
const { NETWORK_ERRORS, OTHER_FAILURES } = require('../../../test/helpers/networkErrors');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const URI = 'https://api.viessmann-climatesolutions.com/iot/v2/features/installations/900001/gateways/9999000000000001';

describe('which devices can be read together', () => {
  const device = (ids, sessionId = 'session-1') => ({ ...ids, getStoreValue: (key) => (key === 'OAuth2SessionId' ? sessionId : undefined) });

  test('those of the same gateway and login', () => {
    const key = gatewayKey(device({ _installationId: 1, _gatewaySerial: 'a', _deviceId: '0' }));
    expect(gatewayKey(device({ _installationId: 1, _gatewaySerial: 'a', _deviceId: 'battery-1' }))).toBe(key);
    expect(gatewayKey(device({ _installationId: 1, _gatewaySerial: 'b' }))).not.toBe(key);
    expect(gatewayKey(device({ _installationId: 2, _gatewaySerial: 'a' }))).not.toBe(key);
    expect(gatewayKey(device({ _installationId: 1, _gatewaySerial: 'a' }, 'session-2'))).not.toBe(key);
  });

  test('not a device that does not know its gateway or its login', () => {
    expect(gatewayKey(undefined)).toBeUndefined();
    expect(gatewayKey({ _installationId: 1, _gatewaySerial: 'a' })).toBeUndefined();
    expect(gatewayKey(device({ _installationId: 1 }))).toBeUndefined();
    expect(gatewayKey(device({ _gatewaySerial: 'a' }))).toBeUndefined();
    expect(gatewayKey(device({ _installationId: 1, _gatewaySerial: 'a' }, null))).toBeUndefined();
  });

  test('as many as the address has room for: rooms are left out first, then the battery', () => {
    const heat = { id: 'heat', names: ['a', 'b'], ownInterval: 0 };
    const battery = { id: 'battery', names: ['b', 'c'], ownInterval: 5 };
    const rooms = { id: 'rooms', names: ['d', 'e'], ownInterval: 15 };
    const ids = (limit) => withinLength([rooms, heat, battery], limit).map(({ id }) => id);
    expect(filterOf([heat, battery, rooms])).toBe('a,b,c,d,e');
    expect([ids(9), ids(8), ids(4), ids(1)]).toEqual([['rooms', 'heat', 'battery'], ['heat', 'battery'], ['heat'], ['heat']]);
  });

  test('a heat pump with four circuits, hot water, a battery and eight rooms fit in one address', () => {
    const paths = (kind, context = {}) => pollPaths(kind, {
      features: [], constraints: {}, commandMetadata: {}, operatingModes: [], ...context,
    });
    const circuits = ['0', '1', '2', '3'].flatMap((heatingCircuitId) => paths('circuit', { heatingCircuitId }));
    const rooms = Array.from({ length: 8 }, (_, id) => paths('room', { roomId: String(id) })).flat();
    const members = [
      { names: pollFilter('0', [...circuits, ...paths('hotWater')]).split(','), ownInterval: 0 },
      { names: [...paths('battery'), ...paths('solarPanels')], ownInterval: 5 },
      { names: rooms, ownInterval: 15 },
    ];
    expect(members.map(({ names }) => names.length > 3)).toEqual([true, true, true]);
    expect(filterOf(members).length).toBeLessThan(MAX_FILTER_LENGTH);
    expect(withinLength(members)).toEqual(members);
    expect(`${URI}/features?includeDevicesFeatures=true&filter=&skipDisabled=true`.length + MAX_FILTER_LENGTH).toBeLessThan(6000);
  });
});

describe('the features of each device in an answer', () => {
  const feature = (name, deviceId, uriDevice = deviceId) => ({
    feature: name, ...(deviceId === undefined ? {} : { deviceId }), uri: uriDevice === undefined ? `${URI}/features/${name}` : `${URI}/devices/${uriDevice}/features/${name}`,
  });

  test('two devices with features of the same name each get their own', () => {
    const [heat, battery] = [feature('device.messages.errors.raw', '0'), feature('device.messages.errors.raw', 'battery-1')];
    const only = feature('ess.stateOfCharge', 'battery-1');
    expect(splitByDevice({ data: [battery, heat, only] })).toEqual(new Map([['battery-1', [battery, only]], ['0', [heat]]]));
  });

  test('by the id of the device, or the address when there is none', () => {
    const numbered = { ...feature('a', '0'), deviceId: 0 };
    const addressed = { ...feature('b', undefined, '0') };
    const unaddressed = { feature: 'c', deviceId: '0' };
    expect(splitByDevice({ data: [numbered, addressed, unaddressed] })).toEqual(new Map([['0', [numbered, addressed, unaddressed]]]));
  });

  test('not the gateway\'s own features, nor one that names two devices, nor anything that is no feature', () => {
    const data = [feature('gateway.wifi'), { feature: 'a', deviceId: null }, feature('a', '0', '1'), null, 'x', { deviceId: '0' }];
    expect(splitByDevice({ data })).toEqual(new Map());
  });

  test('an answer without a list of features is an error', () => {
    for (const answer of [undefined, null, {}, { data: {} }, 'x']) expect(() => splitByDevice(answer)).toThrow('no list of features');
  });

  test('a device gets the names it asks for itself', () => {
    const features = [feature('a', '0'), feature('b', '0'), feature('c', '0')];
    expect(named(features, ['c', 'a', 'd'])).toEqual([features[0], features[2]]);
  });
});

describe('a failed request', () => {
  test('a device that is offline refuses it', () => {
    expect(faultOf(apiError({ status: 400, body: { errorType: 'DEVICE_COMMUNICATION_ERROR', extendedPayload: { reason: 'DEVICE_OFFLINE' } } }))).toBe('refused');
  });

  test.each([400, 403, 404, 414, 422])('HTTP %i refuses it', (status) => expect(faultOf(apiError({ status }))).toBe('refused'));
  test.each([408, 500, 502, 503, 504])('HTTP %i says nothing for sure', (status) => expect(faultOf(apiError({ status }))).toBe('unclear'));
  test.each(OTHER_FAILURES)('%s: says nothing for sure', (_, error) => expect(faultOf(error())).toBe('unclear'));
  test.each(NETWORK_ERRORS)('%s: not its fault', (_, error) => expect(faultOf(error())).toBeNull());
  test.each([401, 402, 429])('HTTP %i: not its fault', (status) => expect(faultOf(apiError({ status }))).toBeNull());
  test.each([400, 401, 500])('a login that can\'t be renewed (HTTP %i): not its fault', (status) => expect(faultOf(tokenError({ status }))).toBeNull());

  test('it is put aside for an hour, then twice as long each time, at most a day', () => {
    const read = new GatewayRead();
    const waits = [];
    for (let now = 0; waits.length < 7; now = read.asideUntil) {
      expect(read.isAside(now)).toBe(false);
      expect(read.putAside(now)).toBe(true);
      expect(read.putAside(now + 1)).toBe(false); // another device that shared the request
      waits.push((read.asideUntil - now) / HOUR);
    }
    expect(waits).toEqual([1, 2, 4, 8, 16, 24, 24]);
    expect([FIRST_RETRY, LONGEST_RETRY]).toEqual([HOUR, 24 * HOUR]);
    read.worked(0);
    expect([read.works, read.isAside(1)]).toEqual([true, false]);
    read.putAside(0);
    expect(read.asideUntil).toBe(HOUR);
  });

  test('an unclear failure needs three in a row, and one while it was put aside before', () => {
    const read = new GatewayRead();
    const error = apiError({ status: 500 });
    const fails = () => {
      read.failed(error);
      return read.mayBeAtFault(error);
    };
    expect([fails(), fails()]).toEqual([false, false]);
    read.worked(0);
    expect([fails(), fails(), fails()]).toEqual([false, false, true]);
    read.cleared(); // the device's own request failed too
    expect([fails(), fails(), fails()]).toEqual([false, false, true]);
    read.putAside(0);
    expect(fails()).toBe(true);
    expect([read.mayBeAtFault(apiError({ status: 404 })), read.mayBeAtFault(apiError({ status: 429 }))]).toEqual([true, false]);
  });
});

describe('a device\'s part of an answer', () => {
  const NAMES = ['a', 'b'];
  const at = (minutes, feature = 'a') => ({ feature, timestamp: new Date(minutes * MINUTE).toISOString() });
  // Read on its own at minute 100, with values of then
  const readOnce = () => {
    const part = new GatewayPart();
    part.ownRead({ data: [at(100)] }, NAMES, 100 * MINUTE);
    return part;
  };
  const counts = (part, features, minute) => part.counts(features, NAMES, minute * MINUTE);

  test('a device is read on its own first', () => {
    const part = new GatewayPart();
    expect(part.readsAlone(100 * MINUTE, 0)).toBe(true);
    expect(counts(part, [at(100)], 100)).toBe(false);
    part.ownRead({ data: [at(100)] }, NAMES, 100 * MINUTE);
    expect([part.readsAlone(102 * MINUTE, 0), counts(part, [at(100)], 102)]).toEqual([false, true]);
  });

  test('it counts while there was something new within 30 minutes; then the device is read on its own, for another 30', () => {
    const part = readOnce();
    expect([counts(part, [at(110)], 110), counts(part, [at(110)], 139)]).toEqual([true, true]);
    expect([counts(part, [at(110)], 140), part.readsAlone(140 * MINUTE, 0)]).toEqual([false, true]);
    part.ownRead({ data: [at(110)] }, NAMES, 142 * MINUTE);
    expect([counts(part, [at(110)], 171), counts(part, [at(110)], 172)]).toEqual([true, false]);
    expect(counts(part, [at(173)], 173)).toBe(true);
  });

  test('after its own request failed only something new counts, or its own request', () => {
    const part = readOnce();
    part.ownReadFailed();
    expect([counts(part, [at(100)], 101), part.readsAlone(101 * MINUTE, 0)]).toEqual([false, true]);
    expect([counts(part, [at(102)], 102), part.readsAlone(102 * MINUTE, 0)]).toEqual([true, false]);
    part.ownReadFailed();
    part.ownRead({ data: [at(102)] }, NAMES, 103 * MINUTE);
    expect(counts(part, [at(102)], 104)).toBe(true);
  });

  test('a device that never answered itself: the first part is only what the next one is compared with', () => {
    const part = new GatewayPart();
    part.ownReadFailed();
    expect([counts(part, [at(50)], 100), counts(part, [at(50)], 102), counts(part, [at(103)], 104)]).toEqual([false, false, true]);
  });

  test('nothing of the device, or older values than it has: it is read on its own while others ask for it', () => {
    for (const features of [[], [at(101, 'another device asks for this')], [at(99)]]) {
      const part = readOnce();
      expect(counts(part, features, 102)).toBe(false);
      expect([part.absent, part.readsAlone(104 * MINUTE, 102 * MINUTE)]).toEqual([true, true]);
      // Nobody has asked for an hour: it asks itself
      part.ownRead({ data: [at(100)] }, NAMES, 160 * MINUTE);
      expect(part.readsAlone(163 * MINUTE, 102 * MINUTE)).toBe(false);
      expect([counts(part, [at(164)], 164), part.absent]).toEqual([true, false]);
    }
  });

  test('only what the device asks for itself is news, also when the answer holds everything', () => {
    const part = readOnce();
    expect(counts(part, [at(100), at(139, 'c')], 139)).toBe(false);
  });

  test('values without a time never are news', () => {
    const part = new GatewayPart();
    part.ownRead({ data: [{ feature: 'a' }] }, NAMES, 100 * MINUTE);
    expect([counts(part, [{ feature: 'a' }], 129), counts(part, [{ feature: 'a' }], 130)]).toEqual([true, false]);
  });
});
