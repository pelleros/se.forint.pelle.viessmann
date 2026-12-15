# Roadmap

What's planned for the Viessmann ViCare app for Homey. This is a hobby project maintained in spare time, so work happens in bursts and there are no dates. Priorities can change when Viessmann changes its API or when users ask for something else.

## Promises that don't change

- **Updates never break what already works.** Your devices, Flows, Insights history and device settings are kept; nothing is renamed or removed.
- **New sensors appear by themselves** when your installation reports them. You never need to remove and re-add a device.
- **Every release goes to the test channel first:** <https://homey.app/a/se.forint.pelle.viessmann/test/>

## Next: 2.0 (in Athom's review)

- Optional thermostat devices for each heating circuit and for hot water, for Homey's Climate view and integrations such as Google Home, Alexa or Apple Home, and Smart Climate rooms where your ViCare account has them.
- Homey Energy where your system measures its power, and Viessmann's own daily consumption figures.
- Programs, holiday, comfort and eco, the heating curve and many more Flow cards, including temporary boosts for solar surplus or cheap hours.
- Circulation pumps, more values, optional diagnostic values, faults and events as Flow triggers, and a plain-language status line.
- A setting for how often the app updates, the app in Polish, and new icons.

From 2.0 the app requires Homey 13.5 or later. Homeys on older versions keep the app version they already have.

## Then: 2.1 (coming to the test channel)

- Run hot water hygiene from a Flow, where your system has the function.
- Change the operating mode for a while, or heat hot water once, from a Flow; both switch back by themselves.
- See today's gas and electricity use so far, next to yesterday's figures.
- A condition for the heating curve shift, clearer names for the room set points, and the volumetric flow among the diagnostic values.

## Under consideration

- A dashboard widget.
- Solar, battery and ventilation values, where your system reports them.
- Hot water heat pumps.

## How to help

- Try test versions and report what works and what doesn't, here on GitHub or in the [Homey Community thread](https://community.homey.app/t/app-pro-viessmann-vicare-app-for-homey-pro/118749).
- If your system isn't fully supported, the anonymized report from the app's settings page helps a lot. Send it privately rather than posting it publicly.
- Code contributions are welcome: see [CONTRIBUTING.md](../CONTRIBUTING.md).
