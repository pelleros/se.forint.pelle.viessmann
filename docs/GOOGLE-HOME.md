# Google Home and voice

<!-- To verify on a real Google Home during the 2.0.0 test (both paths, set point limits, heat/off,
     voice commands); then update this guide and its translations. -->

**English** · [Deutsch](GOOGLE-HOME.de.md) · [Nederlands](GOOGLE-HOME.nl.md) · [Français](GOOGLE-HOME.fr.md) · [Svenska](GOOGLE-HOME.sv.md) · [Polski](GOOGLE-HOME.pl.md)

Control your Viessmann heating with Google Home and by voice: set the temperature, switch heating
or hot water on and off, and ask how warm it is. Everything else (programs, the device's own
operating modes, boosts) stays in Homey, where your Flows can use it.

<!-- Screenshots of the devices in Google Home go here after the 2.0.0 test. -->

## Two ways to Google Home

| | Homey's Google integration | Matter Bridge app |
| --- | --- | --- |
| What it is | The Homey action in the Google Home app ("Works with Google") | Athom's *Matter Bridge* app on your Homey, version **0.9.2 or later** |
| Which Viessmann devices | The optional *ViCare – heating circuit (add-on)* and *ViCare – hot water (add-on)* devices | The *ViCare* device itself, and the optional devices |
| What you need | A Google account linked to Homey | A Google Home device that works as a Matter hub, for example a Google Home Speaker or a Nest Hub |

**Homey's Google integration** shows thermostats only. Your *ViCare* device is a heating system with
many values, not a thermostat, so add the optional devices for what you want in Google Home: in
Homey, choose *Add device* › *Viessmann ViCare* › *ViCare – heating circuit (add-on)* for each heating
circuit, and *ViCare – hot water (add-on)* for hot water. They use the login and the updates of your
ViCare device, so they cost no extra API calls.

**The Matter Bridge** shares the *ViCare* device itself as a thermostat: its room set point, heat or
off, and the room temperature where your system has a room sensor. Install *Matter Bridge* from the
Homey App Store and first add the bridge in the Google Home app by scanning the code that the Matter
Bridge app shows. Google Home says that the bridge is an uncertified device; that is expected, so
continue. Then choose the devices to share in the bridge's *Devices* tab: nothing is shared until
you choose it. If the Google Home app can't find the bridge, or devices stay offline, see
[Troubleshooting](TROUBLESHOOTING.md#google-home-and-voice).

## Four things that matter

1. **One way per device, one thermostat per heating circuit.** Share each device through Homey's
   Google integration *or* through the Matter Bridge, not both, or it shows up twice in Google Home.
   And share the *ViCare* device *or* the *ViCare – heating circuit (add-on)* device for the same
   circuit, not both: they change the same room set point, so Google shows two thermostats for one
   heating, and "set the heating to 22 degrees" becomes unclear. With one heating circuit, either
   works: the *ViCare* device through the Matter Bridge, or the heating circuit device either way.
   With several heating circuits, share one heating circuit device per circuit.
2. **Restart the Matter Bridge after updating this app.** The bridge reads what a device has when it
   starts. After an update of the Viessmann ViCare app, restart the bridge (Homey app › More › Apps ›
   Matter Bridge › Restart), or remove the device from the bridge and share it again.
3. **Clear names.** Give every device a name that says what it is, such as "Heating ground floor" or
   "Hot water". Google uses the names you give in Homey.
4. **A zone of its own for hot water.** Put the *ViCare – hot water (add-on)* device in a zone of its own,
   for example "Utility room". Then "set the heating to 21 degrees" doesn't change your hot water,
   and the hot water temperature doesn't count as a room temperature.

## What you can say

- "Set the heating to 21 degrees." The set point stays within the limits of your heating system.
- "Turn off the heating." Heating stops; hot water stays on where your system supports that.
- "Set the hot water to 50 degrees." (with the *ViCare – hot water (add-on)* device)
- "What's the temperature of Hot water?" (with the name of your hot water device) Google answers
  with the hot water set point. Google can't tell the temperature in the tank by voice, and to "How
  hot is the hot water?" it may answer that it has no access to the heating system, so ask by the
  device's name.
- "What's the temperature in the living room?" Google answers with the room temperature where your
  system has a room sensor.

## Good to know

- In the Google Home app, the *ViCare – hot water (add-on)* device shows the water temperature in
  its tank as "indoor", for example "52 indoor". That is Google's own label for a thermostat's
  current temperature, not a room temperature.
- The outdoor temperature in the Google Home app comes from Google's weather for your address, not
  from your heating system's outside sensor.
- Programs (comfort, eco, reduced), the holiday program and your device's own operating modes are
  in Homey: use the *ViCare* device or its Flow cards, for example in a Flow that a Google Home
  routine starts.
- A boiler that heats to a water temperature you set, without a heating curve or a room sensor,
  has no room set point. Google Home can switch its heating on and off; you set the water
  temperature in Homey (*Heating thermostat* on the *ViCare* device).
- Smart Climate rooms are read-only and are meant for Homey (Insights, Flows).
- Changes from Google Home reach your heating system within seconds; the values in Google Home follow
  the app's regular updates, every few minutes.

More help: [Troubleshooting](TROUBLESHOOTING.md#google-home-and-voice) ·
[Flow examples](FLOW-EXAMPLES.md) · [Supported values per model](SUPPORTED-VALUES.md)
