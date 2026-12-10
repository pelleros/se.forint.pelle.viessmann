/* eslint-env jest */

'use strict';

// The pairing views of every driver: each view shows one button to go on. A custom view has its
// own and navigates with Homey.showView, so its manifest entry has no navigation.next (Homey would
// add a second button that skips the view's own logic, such as saving the Client ID). Homey's
// templates keep navigation.next: Homey's button is their way on.

const fs = require('fs');
const path = require('path');

const DRIVERS_DIR = path.join(__dirname, '..', 'drivers');
const drivers = fs.readdirSync(DRIVERS_DIR)
  .filter((driver) => fs.existsSync(path.join(DRIVERS_DIR, driver, 'driver.compose.json')));

function compose(driver) {
  return JSON.parse(fs.readFileSync(path.join(DRIVERS_DIR, driver, 'driver.compose.json'), 'utf8'));
}

function viewSource(driver, id) {
  return fs.readFileSync(path.join(DRIVERS_DIR, driver, 'pair', `${id}.html`), 'utf8');
}

describe.each(drivers)('the pairing views of %s', (driver) => {
  const { pair, repair } = compose(driver);
  const ids = pair.map((view) => view.id);
  const customViews = pair.filter((view) => !view.template);

  it('has custom views', () => {
    expect(customViews.length).toBeGreaterThan(0);
  });

  it.each(customViews.map((view) => [view.id, view]))('%s goes on with its own button only', (id, view) => {
    expect(view.navigation && view.navigation.next).toBeUndefined();
    const source = viewSource(driver, id);
    expect(source).not.toMatch(/Homey\.nextView\(/);
    const targets = [...source.matchAll(/Homey\.showView\(\s*["']([^"']+)["']\s*\)/g)].map((match) => match[1]);
    expect(targets.length).toBeGreaterThan(0);
    for (const target of targets) expect(ids).toContain(target);
    if (view.navigation && view.navigation.prev) expect(ids).toContain(view.navigation.prev);
  });

  it.each(customViews.map((view) => [view.id]))('%s keeps no text on one line', (id) => {
    expect(viewSource(driver, id)).not.toMatch(/white-space:\s*nowrap/);
  });

  it('keeps Homey\'s button on its templates', () => {
    for (const view of pair.filter((entry) => entry.template && entry.template !== 'add_devices')) {
      expect(ids).toContain(view.navigation.next);
    }
  });

  it('repairs with the Viessmann login alone', () => {
    expect(repair).toEqual([{ id: 'login_oauth2', template: 'login_oauth2' }]);
  });
});

test('the report link on pair_check wraps instead of being cut at the window\'s edge', () => {
  // A long text on one of Homey's buttons, which keep their text on one line with an ellipsis
  const rule = viewSource('vicare', 'pair_check').match(/#reportLink\s*\{([^}]*)\}/)[1];
  expect(rule).toMatch(/white-space:\s*normal;/);
  expect(rule).toMatch(/overflow-wrap:\s*anywhere;/);
  expect(rule).toMatch(/text-overflow:\s*clip;/);
  expect(rule).toMatch(/height:\s*auto;/);
});
