An app to control Viessmann devices. Control it with flows in Homey, check its status, and more.
Get it set up:
* Add a device in Homey and choose Viessmann ViCare. The first time, the app asks for a Viessmann Client ID and walks you through creating one (about five minutes, once):
  * Log in to the Viessmann developer portal https://app.developer.viessmann-climatesolutions.com/ with your ViCare account.
  * Add a new client, for example named Homey, with Google reCAPTCHA turned off and the redirect URI https://callback.athom.com/oauth2/callback (Homey shows it with a copy button). Viessmann allows only one client per account: if you already have one (for example for Home Assistant or ioBroker), use it and add this redirect URI to it.
  * Paste the client's Client ID in Homey.
* Log in with your ViCare account and pick your heating system.

To change the Client ID later, open the app's settings in Homey (More > Apps > Viessmann ViCare).


Heating circuits: the app uses heating circuit 1, or the first enabled circuit when the installation has no circuit 1. You can choose another circuit in the device's advanced settings. One ViCare device controls one heating circuit; to control each circuit separately, add a *ViCare – heating circuit (add-on)* device for each (see below). Circuits are counted from 1, as in the ViCare app.

Optional extra devices: in "Add device" the app also offers *ViCare – heating circuit (add-on)*, *ViCare – hot water (add-on)* and *ViCare – Smart Climate room (add-on)*. Add them only if you need them: a heating circuit as a thermostat of its own (another zone, voice assistants such as Google Home or Amazon Alexa, or its own operating mode and program, forced modes included), hot water you want to control with a voice assistant, or the rooms of ViCare Smart Climate (read-only). They use the same Viessmann login and share the updates of the ViCare device, so heating circuits and hot water cost no extra API calls; rooms are read every 15 minutes (with a Viessmann home battery on the same gateway as often as it, at no extra calls). See [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md#optional-extra-devices), and for Google Home the [Google Home and voice](docs/GOOGLE-HOME.md) guide.

Home battery and solar panels: if you have a Viessmann home battery (Vitocharge), add *ViCare – home battery* and, for the solar panels connected to it, *ViCare – solar panels*. Both are read-only, appear in Homey Energy and also work without the ViCare device; on the same gateway they are updated together with it, at no extra API calls. Don't add them if you already have them in Homey through another app: Homey Energy would count them twice. See [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md#home-battery-and-solar-panels).

## Guides

- [Google Home and voice](docs/GOOGLE-HOME.md): control the heating and hot water with Google Home and by voice (also in [Deutsch](docs/GOOGLE-HOME.de.md), [Nederlands](docs/GOOGLE-HOME.nl.md), [Français](docs/GOOGLE-HOME.fr.md), [Svenska](docs/GOOGLE-HOME.sv.md) and [Polski](docs/GOOGLE-HOME.pl.md)).
- [Flow examples](docs/FLOW-EXAMPLES.md): hot water in the cheapest hours, solar surplus, away mode, full heating once a week, a pump that follows the circulation pump, a low water pressure.
- [Supported values per model](docs/SUPPORTED-VALUES.md): what the app shows for each heating system it is tested with.
- [Troubleshooting](docs/TROUBLESHOOTING.md): setup, common problems and how to send a useful report.

<!-- Screenshots of the device tile, Climate, Energy and Google Home go here after the 2.0.0 test. -->

## Development

Contributions are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) for the ground rules; [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains how the app works.

Requirements: Node.js 22 and the Homey CLI (`npm install --global homey`).

| Command | What it does |
| --- | --- |
| `npm ci --ignore-scripts` | Install dependencies. Nothing is built or deployed. |
| `npm test` | Run the Jest tests against the anonymized fixtures in `test/fixtures/` (plus local dumps in `documentation/json-example-files/`, if present). |
| `npm run test:coverage` | The tests with the coverage threshold from `jest.config.js` (what CI runs). |
| `npm run lint` | Run ESLint. |
| `npm run typecheck` | Type check the files with `// @ts-check` (`tsc --noEmit`). |
| `npm run matrix` | Regenerate the capability matrices (`drivers/vicare/__tests__/capabilityMatrix.json`, `extraDevicesMatrix.json`) after a change to what devices get, and the page of supported values from them. |
| `npm run values` | Regenerate `docs/SUPPORTED-VALUES.md` from the capability matrices. |
| `npm run homey:validate` | `homey app validate --level publish`. |
| `npm run homey:run` | Run the app on your Homey (`homey app run`). Extra arguments go to the Homey CLI, e.g. `npm run homey:run -- --remote`. |
| `npm run homey:install` | Install the app on your Homey (`homey app install`). |
| `npm run homey:check` | What CI checks, on a clean install: `npm ci --ignore-scripts`, lint, type check, tests with coverage, `homey app validate --level publish`, then `homey app build` and `scripts/checkPackage.js` on the package. |
| `npm run homey:publish` | Publish the app (`homey app publish`), only after `homey:check` passed: the Homey CLI packs the local `node_modules`, so they are installed from the lockfile first. |
| `npm run homey:twin` | Build or install the dev twin, also from a fixture without a Viessmann account; see [docs/TESTING.md](docs/TESTING.md). |
| `npm run fixtures` | Regenerate `test/fixtures/` from the raw dumps in `documentation/json-example-files/` (maintainer only). |

`.homeyignore` keeps development files (`documentation/`, `test/`, `scripts/`, `__mocks__/`, `__tests__/`, `*.md`, ...) out of the app package. `app.json` is generated by the Homey CLI from `.homeycompose/` and `drivers/*/driver*.compose.json`, and is committed. The driver compose files and `drivers/vicare/driver.flow.compose.json` are edited by hand.

`documentation/` holds raw API dumps from real installations (serial numbers, installation ids) and is never committed. To add test coverage for a new installation type, anonymize the dump into `test/fixtures/` (see [test/fixtures/README.md](test/fixtures/README.md)); `test/fixtures.privacy.test.js` fails if anything identifying is left.

CI (`.github/workflows/ci.yml`) runs lint, the type check, the tests with the coverage threshold, `homey app validate --level publish` and a check of the app package on every push to `main` and every pull request; `.github/workflows/codeql.yml` runs CodeQL.
