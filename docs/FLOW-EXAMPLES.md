# Flow examples

Ready-made ideas for your Viessmann heating in Homey. Each example names the cards to use; the
Viessmann cards are on your *ViCare* device and appear only when your heating system has what
they need (see [Supported values per model](SUPPORTED-VALUES.md)).

<!-- Screenshots of the Flows go here after the 2.0.0 test. -->

- [Hot water in the cheapest hours](#hot-water-in-the-cheapest-hours)
- [Use your solar surplus](#use-your-solar-surplus)
- [Away mode with the program picker](#away-mode-with-the-program-picker)
- [Full heating once a week](#full-heating-once-a-week)
- [Another pump that follows the circulation pump](#another-pump-that-follows-the-circulation-pump)
- [A notification when the heating system reports a fault](#a-notification-when-the-heating-system-reports-a-fault)
- [A notification when the water pressure drops](#a-notification-when-the-water-pressure-drops)
- [Good to know](#good-to-know)

## Hot water in the cheapest hours

Heat the hot water when electricity is cheap, and let the heating system's own schedule do the
rest.

| | Card |
| --- | --- |
| **When** | A price card of Homey Energy's dynamic prices, for example *the current price is one of the 3 cheapest hours today*, or the same kind of card from your energy supplier's app |
| **Then** | *ViCare* › **Raise hot water temperature for a while**: 55 °C for 60 minutes |

The card sets the hot water set point to 55 °C and puts the previous set point back after 60
minutes, also when Homey restarts in between. If you change the set point yourself in the
meantime, your change stays.

Prefer a single charge over a higher set point? Use **Heat hot water now for a while** instead: it
starts a one-time hot water charge, which ends by itself when the cylinder is hot. **Heat hot water
once to … °C** does both: it raises the temperature the charge heats to (hot water temperature 2
where your heating system has it), starts the charge, and puts the temperature back when the
charge has ended.

## Use your solar surplus

Store surplus solar power as heat instead of selling it cheaply.

| | Card |
| --- | --- |
| **When** | Your energy meter app's card for the power to the grid, for example *power is below −1500 W* (you export more than 1.5 kW) |
| **And** | *ViCare* › **Hot water temperature is below** 55 °C |
| **Then** | *ViCare* › **Raise hot water temperature for a while**: 60 °C for 60 minutes |
| **Then** | *ViCare* › **Change heating curve shift for a while**: +2 for 60 minutes |

A new boost extends the running one, so the Flow may run again while the sun keeps shining. Each
of these cards runs at most 12 times an hour; if your meter reports every few seconds, add a
condition that lets the Flow run only once in a while, for example Homey's *Logic* card with a
yes/no variable that a second Flow resets after 15 minutes.

When the surplus is gone, **End temporary changes** puts
everything back right away.

## Away mode with the program picker

| | Card |
| --- | --- |
| **When** | *Presence* › The last person left home |
| **Then** | *ViCare* › **Change program to** Eco |

| | Card |
| --- | --- |
| **When** | *Presence* › The first person came home |
| **Then** | *ViCare* › **Change program to** Normal |

Eco lowers the room temperature until you come back; choosing Normal ends eco and returns to the
heating system's time program. The card offers only the programs your heating system lets a Flow
switch to: where its program only follows the time program, it says so instead. For a longer trip, use **Start holiday program from … to …** with
the dates of your trip, and **End holiday program** if you come back earlier.

## Full heating once a week

Heat the whole system through for a few hours once a week, for example together with a hot water
hygiene run.

| | Card |
| --- | --- |
| **When** | *Date & time* › The time is 02:00 |
| **And** | *Date & time* › The day is Sunday |
| **Then** | *ViCare* › **Change operating mode for a while**: Forced normal for 180 minutes |
| **Then** | *ViCare* › **Run hot water hygiene now** |

Forced normal heats to the normal room temperature whatever the time program says. After 180
minutes the card puts the previous operating mode back, also when Homey restarts in between; if
you change the mode yourself in the meantime, your change stays. The card offers only the modes
your heating system has, and **End temporary changes** puts the mode back right away. A *ViCare –
heating circuit (add-on)* device has the same cards for its own circuit. **Run hot water hygiene
now** needs the hygiene function switched on in the ViCare app.

## Another pump that follows the circulation pump

Run a second pump, for example the pump of a floor heating circuit on a smart plug, whenever your
heating system runs its heating circulation pump.

| | Card |
| --- | --- |
| **When** | *ViCare* › **Heating circulation pump started** |
| **Then** | Your smart plug › Turn on |

| | Card |
| --- | --- |
| **When** | *ViCare* › **Heating circulation pump stopped** |
| **Then** | Your smart plug › Turn off |

The cards run when an update from Viessmann shows the change, so up to a few minutes after the
pump started or stopped. As a safety net, add a Flow that runs every 15 minutes and switches the
plug to match **Heating circulation pump is running**. The same cards exist for the hot water
circulation pump.

## A notification when the heating system reports a fault

| | Card |
| --- | --- |
| **When** | *ViCare* › **A fault was reported** |
| **Then** | *Notifications* › Send a push notification: "Heating fault [Fault code]" |

The card runs once for each new fault code; the manual of your heating system explains the code.
The *ViCare* device also shows the fault as a problem alarm until it is gone.

## A notification when the water pressure drops

Gas boilers, fuel cells and some heat pumps show the water pressure of the heating system, in bar,
as *System pressure*.

| | Card |
| --- | --- |
| **When** | *ViCare* › **System pressure changed** |
| **And** | *ViCare* › **System pressure is below** 1.0 bar |
| **Then** | *Notifications* › Send a push notification: "Heating pressure is low: [Pressure] bar" |

Choose the limit yourself: the manual of your heating system or your installer tells you the right
pressure for your system. The app has no limit of its own and raises no alarm. The value follows
the app's regular updates, so the Flow runs up to a few minutes after the pressure changed, and
again at every further change while the pressure stays below your limit.

## Good to know

- Changes from Flows reach your heating system within seconds; the values in Homey follow the app's
  regular updates, every few minutes.
- Cards that change settings refuse to run more often than the heating system and your Viessmann
  account allow, and say so in the Flow's log; nothing is changed then.
- Power users find two more cards for Advanced Flow: **Read a Viessmann value as a number** (or as
  text) and **Run a Viessmann command**, for any value or command your device offers.
- The optional *ViCare – heating circuit (add-on)* and *ViCare – hot water (add-on)* devices work with
  Homey's own thermostat cards, so a Flow can set them like any other thermostat. See
  [Google Home and voice](GOOGLE-HOME.md).
