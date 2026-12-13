# Google Home och röststyrning

<!-- To verify on a real Google Home during the 2.0.0 test; then update with GOOGLE-HOME.md. -->

[English](GOOGLE-HOME.md) · [Deutsch](GOOGLE-HOME.de.md) · [Nederlands](GOOGLE-HOME.nl.md) · [Français](GOOGLE-HOME.fr.md) · **Svenska** · [Polski](GOOGLE-HOME.pl.md)

Styr din Viessmann-värme med Google Home och med rösten: ställ in temperaturen, slå på och av värme
eller varmvatten och fråga hur varmt det är. Allt annat (program, enhetens egna driftlägen,
tillfälliga höjningar) finns kvar i Homey, där dina Flows kan använda det.

<!-- Screenshots of the devices in Google Home go here after the 2.0.0 test. -->

## Två vägar till Google Home

| | Homeys Google-integration | Appen Matter Bridge |
| --- | --- | --- |
| Vad det är | Homey-åtgärden i Google Home-appen (”Works with Google”) | Athoms app *Matter Bridge* på din Homey, version **0.9.2 eller senare** |
| Vilka Viessmann-enheter | De valfria enheterna *ViCare – värmekrets (tillägg)* och *ViCare – varmvatten (tillägg)* | Enheten *ViCare* själv och de valfria enheterna |
| Vad du behöver | Ett Google-konto som är kopplat till Homey | En Google Home-enhet som fungerar som Matter-hubb, till exempel en Google Home Speaker eller en Nest Hub |

**Homeys Google-integration** visar bara termostater. Din enhet *ViCare* är ett värmesystem med
många värden, inte en termostat. Lägg därför till de valfria enheterna för det du vill ha i Google
Home: välj i Homey *Lägg till enhet* › *Viessmann ViCare* › *ViCare – värmekrets (tillägg)* för varje
värmekrets och *ViCare – varmvatten (tillägg)* för varmvattnet. De använder inloggningen och
uppdateringarna från din ViCare-enhet och kostar inga extra API-anrop.

**Matter Bridge** delar enheten *ViCare* själv som termostat: önskad rumstemperatur, värme eller av,
och rumstemperaturen om din anläggning har en rumsgivare. Installera *Matter Bridge* från Homeys App
Store och lägg först till bryggan i Google Home-appen genom att skanna koden som appen Matter Bridge
visar. Google Home säger att bryggan är en ocertifierad enhet; det är väntat, fortsätt bara. Välj
sedan vilka enheter som ska delas på bryggans flik för enheter: inget delas förrän du väljer det. Om
Google Home-appen inte hittar bryggan, eller om enheter förblir offline, se
[Troubleshooting](TROUBLESHOOTING.md#google-home-and-voice) (på engelska).

## Fyra saker som spelar roll

1. **En väg per enhet, en termostat per värmekrets.** Dela varje enhet via Homeys Google-integration
   *eller* via Matter Bridge, inte båda, annars syns den två gånger i Google Home. Dela också
   enheten *ViCare* *eller* enheten *ViCare – värmekrets (tillägg)* för samma krets, inte båda: de
   ändrar samma önskade rumstemperatur, så Google visar två termostater för en och samma värme, och
   ”ställ värmen på 22 grader” blir otydligt. Med en värmekrets fungerar båda: enheten *ViCare* via
   Matter Bridge, eller värmekretsenheten på valfri väg. Med flera värmekretsar delar du en
   värmekretsenhet per krets.
2. **Starta om Matter Bridge efter en uppdatering av den här appen.** Bryggan läser vad en enhet har
   när den startar. Starta om bryggan efter en uppdatering av appen Viessmann ViCare (Homey-appen ›
   Mer › Appar › Matter Bridge › Starta om), eller ta bort enheten från bryggan och dela den igen.
3. **Tydliga namn.** Ge varje enhet ett namn som säger vad den är, som ”Värme bottenvåning” eller
   ”Varmvatten”. Google använder namnen från Homey.
4. **En egen zon för varmvattnet.** Lägg enheten *ViCare – varmvatten (tillägg)* i en egen zon, till
   exempel ”Tvättstuga”. Då ändrar ”ställ värmen på 21 grader” inte ditt varmvatten, och
   varmvattentemperaturen räknas inte som rumstemperatur.

## Det här kan du säga

- ”Ställ värmen på 21 grader.” Börvärdet håller sig inom värmesystemets gränser.
- ”Stäng av värmen.” Uppvärmningen stannar; varmvattnet är kvar på där anläggningen klarar det.
- ”Ställ varmvattnet på 50 grader.” (med enheten *ViCare – varmvatten (tillägg)*)
- ”Vad är temperaturen på Varmvatten?” (med namnet på din varmvattenenhet) Google svarar med
  varmvattnets börvärde. Temperaturen i tanken kan Google inte säga med rösten, och på ”Hur varmt är
  varmvattnet?” kan Google svara att den inte har åtkomst till värmesystemet, så fråga med enhetens
  namn.
- ”Hur varmt är det i vardagsrummet?” Google svarar med rumstemperaturen om din anläggning har en
  rumsgivare.

## Bra att veta

- I Google Home-appen visar enheten *ViCare – varmvatten (tillägg)* vattnets temperatur i tanken som
  ”inomhus”, till exempel ”52 inomhus”. Det är Googles egen etikett för en termostats aktuella
  temperatur, inte en rumstemperatur.
- Utomhustemperaturen i Google Home-appen kommer från Googles väder för din adress, inte från
  värmesystemets utegivare.
- Program (komfortdrift, spardrift, sänkt), semesterprogrammet och enhetens egna driftlägen finns
  i Homey: i enheten *ViCare* eller dess Flow-kort, till exempel i ett Flow som en Google
  Home-rutin startar.
- En panna som värmer till en inställd vattentemperatur, utan värmekurva och utan rumsgivare, har
  inget rumsbörvärde. Google Home kan slå på och av värmen; vattentemperaturen ställer du in i Homey
  (*Värmetermostat* i enheten *ViCare*).
- Smart Climate-rum är skrivskyddade och är till för Homey (Insights, Flows).
- Ändringar från Google Home når värmesystemet inom några sekunder; värdena i Google Home följer
  appens vanliga uppdateringar, med några minuters mellanrum.

Mer hjälp (på engelska): [Troubleshooting](TROUBLESHOOTING.md#google-home-and-voice) ·
[Flow examples](FLOW-EXAMPLES.md) · [Supported values per model](SUPPORTED-VALUES.md)
