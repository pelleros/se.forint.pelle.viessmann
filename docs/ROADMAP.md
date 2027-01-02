# Roadmap

What's planned for the Viessmann ViCare app for Homey. This is a hobby project maintained in spare time, so work happens in bursts and there are no dates. Priorities can change when Viessmann changes its API or when users ask for something else.

## Promises that don't change

- **Updates never break what already works.** Your devices, Flows, Insights history and device settings are kept; nothing is renamed or removed.
- **New sensors appear by themselves** when your installation reports them. You never need to remove and re-add a device.
- **Every release goes to the test channel first:** <https://homey.app/a/se.forint.pelle.viessmann/test/>

The app requires Homey 13.5 or later since 2.0. Homeys on older versions keep the app version they already have.

## Next: 2.1 (in the test channel)

- Run hot water hygiene from a Flow, where your system has the function.
- Change the operating mode for a while, or heat hot water once, from a Flow; both switch back by themselves.
- See today's gas and electricity use so far, next to yesterday's figures.
- A condition for the heating curve shift, clearer names for the room set points, and the volumetric flow among the diagnostic values.
- See in the program picker when a holiday program or standby is running.
- A clear message when the app is logged in with the wrong Viessmann account.
- A more accurate status for heat pumps, also for hot water and while the heating rod runs.
- Support for the newer Vitocal 200-A heat pumps.
- See today's and yesterday's solar thermal yield, where your system has solar collectors.
- A clear message when Homey can't reach Viessmann, and quicker updates once it can again.
- A Viessmann home battery (Vitocharge) and its solar panels as devices of their own, also in Homey Energy.

## Under consideration

- A dashboard widget.
- Ventilation values, where your system reports them.
- Hot water heat pumps.

## How to help

- Try test versions and report what works and what doesn't, here on GitHub or in the [Homey Community thread](https://community.homey.app/t/app-pro-viessmann-vicare-app-for-homey-pro/118749).
- If your system isn't fully supported, the anonymized report from the app's settings page helps a lot. Send it privately rather than posting it publicly.
- Code contributions are welcome: see [CONTRIBUTING.md](../CONTRIBUTING.md).
