# Troubleshooting

This page helps you set up the Viessmann ViCare app for Homey Pro and fix the problems people run
into most often. The same tips, in short, are on the app's settings page in Homey.

Guides: [Google Home and voice](GOOGLE-HOME.md) · [Flow examples](FLOW-EXAMPLES.md) ·
[Supported values per model](SUPPORTED-VALUES.md)

- [Setup](#setup)
- [Common problems](#common-problems)
- [Google Home and voice](#google-home-and-voice)
- [Sending a useful report](#sending-a-useful-report)
- [Viessmann API limits](#viessmann-api-limits)
- [Viessmann outages and maintenance](#viessmann-outages-and-maintenance)

## Setup

Viessmann's free API plan requires every user to create their own Client ID. This is a one-time
step and takes about five minutes; the app walks you through it when you add your first device.

1. **Install the app** on your Homey Pro.
2. **Add a device:** add a new device in Homey and choose Viessmann ViCare. The first time, Homey
   asks for a Client ID and shows the steps below, with the redirect URI to copy.
3. **Open the Viessmann developer portal**, <https://app.developer.viessmann-climatesolutions.com/>,
   and sign in with your ViCare account (the same email address and password as in the ViCare app).
4. **Add a new client:**
   - Name: anything, for example `Homey`.
   - Google reCAPTCHA: **off**. Logging in from Homey does not work while it is on.
   - Redirect URI: exactly `https://callback.athom.com/oauth2/callback`, with no extra spaces,
     slashes or characters. Homey shows it with a copy button.

   Viessmann allows only one client per account. If you already have one, for example for Home
   Assistant or ioBroker, use that client instead: add the redirect URI above to it (a client can
   have several) and check that reCAPTCHA is off. Homey then shares the
   [daily API limit](#viessmann-api-limits) of about 1,450 calls with that integration.
5. **Copy the Client ID** of the client and paste it in Homey.
6. **Log in** with your ViCare account. Homey then shows what it found in your account; continue
   and pick your heating system from the list.

If the login does not work, for example because the client's name was pasted instead of its Client
ID, the next time you add a device Homey shows the Client ID step again with the saved value filled
in. Correct it there, or continue to try again; once a login has worked, the step is skipped.

To change the Client ID later, for example for a new client, enter it in the app's settings
(More > Apps > Viessmann ViCare), then open each device and choose Repair so it logs in with the
new Client ID.

### Optional extra devices

Besides *ViCare* (your heating system with everything it reports), "Add device" offers three
optional devices. You don't need them unless one of these fits:

- **ViCare – heating circuit (add-on):** add it for each heating circuit you want as a thermostat of
  its own, for example in another zone, in Homey's Climate view, or to control with voice assistants
  such as Google Home or Amazon Alexa. It has the circuit's set point, heat/off (cool and auto only where the circuit can cool)
  and the room temperature where the circuit has a room sensor. It also has the circuit's own
  operating mode (every mode the circuit offers, such as forced normal and forced reduced) and its
  program (normal, reduced, comfort, eco, as far as the circuit has them, and holiday, standby or
  another program while one runs), with Flow cards to set them, check them and react when they
  change. With two or more circuits, add one for each to set them separately.
- **ViCare – hot water (add-on):** add it if you want to control hot water with voice assistants such
  as Google Home or Amazon Alexa:
  it appears as a thermostat with the hot water set point and temperature, and heat/off where your
  system can switch hot water off. Give it a zone of its own and a clear name, so that a command for
  all thermostats doesn't change it and its temperature doesn't count as a room temperature.
- **ViCare – Smart Climate room (add-on):** the rooms of ViCare Smart Climate, read-only: temperature, humidity and
  set point (Viessmann's free API cannot change rooms).

They use the Viessmann login the app already has, so there is no second login. Heating circuits
and hot water share the updates of the ViCare device and cost no extra API calls; they also work
without the ViCare device. Rooms are a device of their own at Viessmann and are read every 15
minutes, about 96 calls a day for all rooms together. With a
[home battery](#home-battery-and-solar-panels) on the same gateway they are updated together with it
instead, at no extra calls. If the list is empty, the app says why: for example, the account has no
Smart Climate rooms.

### Home battery and solar panels

If you have a Viessmann home battery (Vitocharge), "Add device" has two devices for it. Both are
read-only and also work without the *ViCare* device:

- **ViCare – home battery:** the battery's level, whether it charges, discharges or rests, its power
  (positive while it charges, negative while it discharges), and the energy charged and discharged
  since it was installed.
- **ViCare – solar panels:** the power of the solar panels connected to the battery and the energy
  they have produced.

Homey Energy uses both. If you already have your battery or solar panels in Homey through another
app, don't add them here too: Homey Energy would count them twice.

They use the Viessmann login the app already has. The app asks for everything on the same gateway
with one request: the battery, the solar panels, the *ViCare* device with its heating circuits and
hot water, and the rooms. They are then all updated as often as the *ViCare* device, every 2 minutes
by default, and cost no calls beyond its own. Where that is not possible they make calls of their
own:

- On another gateway than the *ViCare* device, the battery and its solar panels are read every 5
  minutes, about 288 calls a day for both together.
- Without a *ViCare* device they are read every 2 minutes, about 720 calls a day.
- If Viessmann does not answer that request, the app reads each device on its own for a while, the
  rooms every 15 minutes as usual, and tries again later. You don't have to do anything.

A device that has had nothing new to report for half an hour is read on its own once, to tell whether
it is only quiet or offline.

A value your system starts to report later is added by itself. When Viessmann has
sent nothing new from the system for 6 hours, the device says so and stops showing its current
values until new ones arrive; the energy values stay.

## Common problems

### The developer portal shows no way to add a client

**Cause:** Viessmann allows only one client per account. If you already have one, for example for
Home Assistant or ioBroker, the portal does not let you add another. Sometimes the "Your clients"
tile also fails to load for a while.

**Fix:** use the client you already have and add Homey's redirect URI to it, as described in
[setup](#setup) step 4. If the "Your clients" tile does not load, try again later.

### "Viessmann does not know this Client ID" when adding a device

Older versions show Viessmann's own answer on the login page instead:
`{"error":"invalid_request","error_description":"Client not registered."}`.

**Cause:** Viessmann has no client with the Client ID you entered. Usually the client's name (for
example `Homey`) was copied instead of its Client ID, or part of the Client ID is missing.

**Fix:** open your client in the [developer portal](https://app.developer.viessmann-climatesolutions.com/),
copy its Client ID (a long string of letters and digits, not the name you gave the client) and paste
it in the field, replacing what is there. Then continue. If you closed the window, add the device
again: Homey shows the Client ID step again until a login has worked.

### "Invalid redirection URI" on the Viessmann login page

**Cause:** the redirect URI in your Viessmann client does not match the one Homey uses. Even one
extra character (a space, a trailing slash, `http` instead of `https`) is enough.

**Fix:** open your client in the developer portal, set the redirect URI to exactly
`https://callback.athom.com/oauth2/callback` (copy it from the app's settings page), save, and
start adding the device again.

When Viessmann reports this before the login opens, adding a device says "The redirect URI is
missing from this client" instead, with the URI to add. Add it to the client, save, and continue.

### "No Viessmann Client ID has been saved yet" when adding a device

Versions before 2.0 say this (older ones "Viessmann Client ID is not configured").

**Cause:** the app has no Client ID.

**Fix:** update the app: adding a device then asks for the Client ID on the way. Or follow the
[setup](#setup) steps, save the Client ID in the app's settings, and add the device again.

### Login works, but no devices are found or an unknown error appears

**Cause:** usually one of these:

- The heating system is not linked to the ViCare account you logged in with, or its gateway is
  offline.
- The Client ID was saved (or changed) while the window for adding devices was already open.

**Fix:**

1. Check that the heating system shows up and is online in the ViCare app, with the same account.
2. Check in the developer portal that reCAPTCHA is off for your client.
3. Check that the app's settings show the right Client ID, close the window for adding devices and
   start again.

If it still fails, [send a diagnostic report](#sending-a-useful-report).

### "No OAuth2 Client Found" when preparing the report

**Cause:** the report on the settings page uses the login of a device you have already added.
Before the first device is added, there is no login to use.

**Fix:** add a Viessmann ViCare device first, then try again. If the device cannot be added,
prepare the report while adding it instead: right after the Viessmann login, choose "Can't find
your device or values missing?"; it works without adding a device.

### Device unavailable: "Homey can't reach Viessmann", "Multiple communication errors" or "Viessmann HTTP …"

**Cause:** three updates in a row failed. The message says how:

- **"Homey can't reach Viessmann"**: Homey gets no connection to Viessmann. The internet connection
  is down, something in your network blocks Viessmann's addresses, often a DNS filter or ad blocker
  such as Pi-hole or AdGuard, or (less often) Viessmann itself is down. The ViCare app can still
  work, for example over mobile data.
- **"Viessmann HTTP …"**: Viessmann answered with an error, for example
  "Viessmann HTTP 503: Service Unavailable". This is usually a temporary Viessmann outage or the
  [daily API limit](#viessmann-api-limits).
- **"Getting data from Viessmann failed several times in a row"**: Viessmann did not answer in time,
  or its answer could not be read. This is usually temporary too.

Older versions of the app say "Multiple communication errors" for the first and the last of these.

**Fix when Homey can't reach Viessmann:**

1. Check that the internet works in the network Homey is in.
2. If you use a DNS filter or ad blocker, allow these two addresses in it:
   - `api.viessmann-climatesolutions.com`
   - `iam.viessmann-climatesolutions.com`
3. Restart your router, then Homey.

The app tries again every 5 minutes (or at the device's update interval, when that is longer), and
the device becomes available again by itself once the connection is back.

**Fix for the other messages:** usually nothing. The app keeps trying, waiting longer between
attempts while the problem lasts (at most 30 minutes), and the device becomes available again as
soon as Viessmann answers. If it stays unavailable for more than an hour or two while the ViCare app
works, your login has probably expired: see the next problem.

### Device unavailable after weeks or months: "Authentication failed" or connection lost

**Cause:** your Viessmann login for Homey has expired or been revoked, for example after a password
change, after you deleted or changed the client in the developer portal, or after a long time
without contact. In a diagnostic report this often shows up as `invalid_grant`; the device then says
"Authentication failed, open the device and choose Repair".

**Fix:** open the device in Homey, go to its settings (gear icon), choose **Repair** and log in with
your ViCare account again. Your flows and settings stay as they are.

### "You are logged in with an account that does not own the Client ID"

Older versions show Viessmann's own answer instead: "Viessmann HTTP 403: … Only owner of client can
use API."

**Cause:** you have more than one Viessmann account, and Homey is logged in with another one than the
account the Client ID was created with. Viessmann lets only the owner of a Client ID use it. Your
phone's browser can still be logged in to Viessmann from before: the login, also in Repair, then goes
through by itself within seconds, without asking for an account, and uses the wrong one again.

**Fix:**

1. Log out of Viessmann in the browser that opens when you log in from Homey, or delete that
   browser's cookies for `viessmann-climatesolutions.com`.
2. Open the device in Homey, go to its settings (gear icon) and choose **Repair**. If no Viessmann
   device has been added yet, add the device again instead.
3. Viessmann now asks for your email address and password. Log in with the account that owns the
   Client ID. It has to be the account your heating system is linked to in the ViCare app.

If the Client ID belongs to an account without your heating system, create a client with your ViCare
account instead ([setup](#setup) steps 3 to 5), save its Client ID in the app's settings and then
choose Repair.

If you are sure that you logged in with the right account and the message comes back after Repair,
the fault is most likely at Viessmann, which has at times given this answer to accounts that do own
their Client ID. Keep your client then: creating a new one doesn't help. If it lasts, contact
Viessmann's developer support.

In every case the app keeps checking, at most half an hour apart, and the devices become available
again by themselves once Viessmann accepts the account. Repair checks right away.

### Values stopped updating ("Viessmann has sent no new values since …")

**Cause:** Viessmann's cloud keeps answering, but your heating system's internet module stopped
sending new values. The ViCare app then shows the same old values. The device shows a warning and
its problem alarm is on.

**Fix:** restart the internet module of the heating system: unplug the Vitoconnect for a minute,
or switch the heating system off and on again if the module is built in. The warning goes away by
itself once new values arrive.

### The device reports a fault (problem alarm, a code such as F.160)

**Cause:** the heating system itself reports a fault. The device shows the code in a warning, its
problem alarm is on, and Homey's timeline gets one notification per fault. The Flow trigger "A
fault was reported" fires once for each new code.

**Fix:** look up the code in the manual of your heating system, or ask your installer. The alarm
and the warning clear by themselves when the heating system no longer reports the fault.

### "The heating system did not take the change"

**Cause:** Viessmann accepted a change (for example a new hot water temperature), but two
updates in a row, a minute or more later, still report another value. This can happen when the heating
system is in a mode that overrides the setting, or when Viessmann does not pass the change on.

**Fix:** check the setting in the ViCare app and try again. The message goes away when the value
shows up, or after a few hours.

### The program shows Holiday, Standby or Other program, and Normal or Reduced cannot be chosen

**Cause:** the heating system runs that program now, and the app shows it while it does. Normal and
Reduced are not switched on directly: they follow your heating system's time program, which waits
until the other program has ended.

**Fix:**

- **Holiday:** end the holiday program in the ViCare app or with the Flow card *End holiday program*,
  or wait until it ends.
- **Standby:** check the operating mode. In standby or with hot water only, the heating circuit does
  not heat; choose a mode with heating. The time program then decides when Normal and Reduced run.
- **Other program:** the heating system runs a program the app has no name for. The ViCare app shows
  which one, and Normal and Reduced come back when it ends.

### A heating set point you change from Homey goes back after a few minutes

**Cause:** your rooms are controlled by ViCare room thermostats (ViCare Smart Climate). The room
control can set the heating circuit's temperature itself, so it takes a set point changed from
Homey or a Flow back to its own value, often within about a minute; Homey shows it at the next
update. The heating curve is not affected.

**Fix:** change room temperatures in the ViCare app. From Homey, use the heating curve cards
(*Set heating curve shift* or *Change heating curve shift for a while*) instead. If the set points
should be controlled from Homey, a heating installer can switch ViCare Smart Climate off in ViGuide
(the setting is not available in the normal user view).

### New values don't show in Home Assistant or another bridge after an update

**Cause:** apps that pass Homey's devices on, such as an MQTT bridge, may only pick up the values a
device had when they started.

**Fix:** restart the bridge app. If the new values still don't show, restart Homey (*Settings* →
*General* → *Restart Homey*).

### "Viessmann refused the change" (HTTP 403)

**Cause:** Viessmann refused a command. This is sometimes a temporary fault at Viessmann. The app
keeps the device and its values as they are.

**Fix:** try again later. If it lasts, check that the change works in the ViCare app.

### "Viessmann could not carry out the change right now"

**Cause:** Viessmann failed on its side while it handled a change (an HTTP 5xx error), as it can for
a while after a power cut or during maintenance. The change was not made, and the app does not send
it again by itself. The app's log has the HTTP status and Viessmann's error.

**Fix:** try again in a few minutes. If it lasts, see
[Viessmann outages and maintenance](#viessmann-outages-and-maintenance).

### "The Viessmann account has only … API calls left today" or "Too many changes to this Viessmann account in a short time"

**Cause:** the app did not send a change, so that the regular updates keep running. It refuses a
change only when the calls your account has left today are needed for the planned updates until
Viessmann's daily count starts again (midnight UTC), or after 20 changes to the account within
10 minutes (for all its devices). Ending a temporary change from a Flow is always sent.

**Fix:** try again at the time shown. If the first message comes often, choose a longer update
interval in the device settings (Updates and API calls), or turn off the event log, so that more
calls are left for changes.

### "Viessmann API limit reached, updates resume at …" (or "Viessmann HTTP 429")

**Cause:** your ViCare account has used up its [daily API calls](#viessmann-api-limits).

**Fix:** wait. The app pauses until the time shown (Homey's time) and then continues by itself.
If it happens often, check whether other systems use the Viessmann API with your ViCare account,
and choose a longer update interval in the device's settings (see
[Viessmann API limits](#viessmann-api-limits)).

### "Viessmann is refusing access to this account's data"

Test version 1.0.15 says "Viessmann requires a paid API package for this account" instead.

**Cause:** Viessmann answers that your account has no access to the device data
(`PACKAGE_NOT_PAID_FOR` in a diagnostic report). Despite that name, this is often a temporary fault
at Viessmann rather than a paid package you are missing: in 2026 it happened twice and was fixed the
same day, and newly created accounts got it for several weeks in the spring. The app cannot change
it.

**Fix:** wait. The app checks again every hour, and the device becomes available again by itself;
restarting the app checks right away. If it happens while you add a device, try again later. If it
lasts longer than a day, contact Viessmann's developer support about your account's API access.

### "The Viessmann gateway is offline"

**Cause:** Viessmann cannot reach the gateway (the Vitoconnect or the built-in internet module) of
your heating system, for example after a power cut or a Wi-Fi change.

**Fix:** check that the gateway has power and an internet connection, and whether the ViCare app
shows the system as online. The app keeps checking (at most half an hour apart), and the device
becomes available again by itself.

### "Viessmann reports that this device is offline"

**Cause:** the gateway is online, but Viessmann gets no answer from this device: the heat pump or
boiler, the ViCare Smart Climate rooms, or the home battery with its solar panels. The app says so
after three failed updates in a row; other devices on the same gateway keep working.

**Fix:** check that the device has power and that the ViCare app shows it as connected. The app keeps
trying (at most half an hour apart), and the device becomes available again by itself.

## Google Home and voice

The [Google Home and voice](GOOGLE-HOME.md) guide explains the two ways to Google Home (Homey's
Google integration with the optional thermostat devices, or the Matter Bridge app for the *ViCare*
device itself). The problems people run into most:

- **A device shows up twice in Google Home:** it is shared both through Homey's Google integration
  and through the Matter Bridge. Share each device one way only. Two thermostats for the same heating
  mean that both the *ViCare* device and the heating circuit device for the same circuit are shared:
  share only one of them.
- **The Google Home app can't find the Matter Bridge while you add it:** Homey and your Google
  speaker or hub must be on the same network (not on separate networks or VLANs), your router must
  not isolate Wi-Fi devices from each other (often called client or AP isolation), and your phone
  must be on that same network while you add the bridge.
- **Devices show "Offline" in Google Home after you share them:** wait a few minutes. If they stay
  offline, restart the Matter Bridge (Homey app › More › Apps › Matter Bridge › Restart).
- **The ViCare device is missing in Google Home, or new values don't show:** use the Matter Bridge
  app, version 0.9.2 or later, and restart it after every update of this app (Homey app › More ›
  Apps › Matter Bridge › Restart). Homey's Google integration shows thermostats only: for it, add
  *ViCare – heating circuit (add-on)* or *ViCare – hot water (add-on)* (see
  [Optional extra devices](#optional-extra-devices)).
- **A command for all thermostats changed the hot water, or a room temperature looks too high:**
  put the *ViCare – hot water (add-on)* device in a zone of its own and give it a clear name.
- **Google shows the set point instead of the room temperature:** your heating circuit has no room
  sensor, so there is no room temperature to show.
- **Apple Home shows "Now 0.0°" for a heating circuit without a room sensor:** that is how Apple
  displays a missing room temperature; the set point and mode work normally.

## Energy values

Heat pumps that measure their own electricity use show their power, and Homey Energy shows them
like any other device; Homey calculates the kWh from that power. Heat pumps that report only the
power of their compressor show "Power consumption (compressor)": the heating rod, the pumps, the
fan and the electronics are not in it, so Homey Energy shows less than the heat pump uses, most
of all while the heating rod runs. The values "Electricity
yesterday" and "Gas yesterday" are Viessmann's own figures for the previous day, in the unit your
heating system reports, and they are the ones to compare with the ViCare app. They stay empty when
Viessmann has no complete figure for yesterday. "Electricity today" and "Gas today" are
Viessmann's figures for the day so far; they change when Viessmann updates its figure, and stay
empty after midnight until Viessmann has one for the new day. "Solar thermal yield today" and
"Solar thermal yield yesterday" work the same way: they are the heat from your solar collectors, in
kWh, and Homey Energy does not count them. For your own sums per hour, day or month, use an app
such as Power by the Hour on these values.

## Sending a useful report

A good report makes the difference between a quick fix and a lot of guessing.

1. **Report for the developer (one step):** when your device cannot be added or values are
   missing, press "Prepare report" on the app's settings page under Troubleshooting, or, while
   adding a device, choose "Can't find your device or values missing?" after the login (this works
   even when no device could be added). It collects exactly what Viessmann sends for your
   installation and all its devices, in one step.

   The app anonymizes the report: serial numbers, installation, gateway and device IDs, your
   address and similar details are replaced with placeholders such as `anonymized-serial-1`. The
   same value always gets the same placeholder, so the data stays useful. Still, it is best to
   send it privately rather than post it publicly.
2. **Send it:** in the Homey app, open the Viessmann ViCare app (More > Apps > Viessmann ViCare)
   and send a diagnostic report; it contains the app's log, including a summary of the report you
   just prepared, and goes to the developer only. Add a short message: what you did, what you
   expected, what you saw (the exact error text), roughly when it happened, your Homey and app
   version, and which heating system you have. Instead, you can also press "Copy to clipboard"
   under the report and send it to the developer privately, for example in a private message on
   the forum.
3. **Where to ask:** the
   [Homey Community Forum topic](https://community.homey.app/t/app-pro-viessmann-vicare-app-for-homey-pro/118749)
   or [GitHub](https://github.com/pelleros/se.forint.pelle.viessmann/issues/new/choose), with the form for a
   bug report, a feature request or a model that is missing values.

Want to fix something yourself? See [CONTRIBUTING.md](../CONTRIBUTING.md) for the ground rules and
[ARCHITECTURE.md](ARCHITECTURE.md) for how the app works.

## Viessmann API limits

On the free plan, Viessmann allows about **1,450 API calls per day** per ViCare user. When the
limit is reached, Viessmann refuses further calls for a while. When Viessmann says until when, the
device shows "Viessmann API limit reached, updates resume at …" and the app waits until then;
otherwise it shows "Viessmann HTTP 429: API rate limit exceeded" and retries less and less often.

The app spreads its requests so that it stays well below that limit. By default it fetches data
about once every 2 minutes in total: with one device, that device is updated every 2 minutes; with
two devices, each is updated every 4 minutes, and so on. That is roughly 720 calls per day, plus a
few more for commands from flows, adding devices and the report for the developer. A change is not
sent when the calls left today are needed for the regular updates, or after 20 changes to the
account within 10 minutes.

The optional heating circuit and hot water devices share these updates and add no calls; Smart
Climate rooms add about 96 calls a day (see [Optional extra devices](#optional-extra-devices)). With a
home battery, everything on its gateway shares one request, so that neither the battery nor the rooms
add calls (see [Home battery and solar panels](#home-battery-and-solar-panels)).

You can choose a fixed interval per device in its settings (Updates and API calls); each choice
shows the calls a day it needs, and a choice that would leave too few calls for your account is
refused. The optional event log (off by default) adds its own calls. The app's settings page shows
the calls the app used today per account; Viessmann starts counting again at midnight UTC.

Because the limit is per user, other systems that use the Viessmann API with your ViCare account
(for example Home Assistant, ioBroker or your own scripts) share it with Homey, whether or not they
use the same client. If you hit the limit, make those systems poll less often.

## Viessmann outages and maintenance

The Viessmann API is a cloud service, and it sometimes has outages or planned maintenance. During
that time, devices can show as unavailable, values stop updating and commands from flows fail,
often with errors such as "Viessmann HTTP 503: Service Unavailable". This is not something the app or your
Homey can fix.

If the ViCare app has problems at the same time, it is almost certainly on Viessmann's side. Wait
and the app will recover by itself on the next successful update. Only if the device stays
unavailable after Viessmann works again, use **Repair** as described above.
