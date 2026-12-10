# Google Home en spraakbediening

<!-- To verify on a real Google Home during the 2.0.0 test; then update with GOOGLE-HOME.md. -->

[English](GOOGLE-HOME.md) · [Deutsch](GOOGLE-HOME.de.md) · **Nederlands** · [Français](GOOGLE-HOME.fr.md) · [Svenska](GOOGLE-HOME.sv.md) · [Polski](GOOGLE-HOME.pl.md)

Bedien je Viessmann-verwarming met Google Home en met je stem: stel de temperatuur in, zet de
verwarming of het warm water aan en uit, en vraag hoe warm het is. Al het andere (programma's, de
eigen bedrijfsmodi van het apparaat, tijdelijk verhogen) blijft in Homey, waar je Flows het kunnen
gebruiken.

<!-- Screenshots of the devices in Google Home go here after the 2.0.0 test. -->

## Twee wegen naar Google Home

| | Homey's Google-integratie | App Matter Bridge |
| --- | --- | --- |
| Wat het is | De Homey-actie in de Google Home-app („Works with Google”) | De app *Matter Bridge* van Athom op je Homey, versie **0.9.2 of nieuwer** |
| Welke Viessmann-apparaten | De optionele apparaten *ViCare – verwarmingscircuit (aanvulling)* en *ViCare – warm water (aanvulling)* | Het apparaat *ViCare* zelf en de optionele apparaten |
| Wat je nodig hebt | Een Google-account dat aan Homey gekoppeld is | Een Google Home-apparaat dat als Matter-hub werkt, bijvoorbeeld een Google Home Speaker of een Nest Hub |

**Homey's Google-integratie** toont alleen thermostaten. Je apparaat *ViCare* is een
verwarmingssysteem met veel waarden, geen thermostaat. Voeg daarom de optionele apparaten toe voor
wat je in Google Home wilt hebben: kies in Homey *Apparaat toevoegen* › *Viessmann ViCare* ›
*ViCare – verwarmingscircuit (aanvulling)* voor elk verwarmingscircuit en *ViCare – warm water (aanvulling)* voor
het warm water. Ze gebruiken de aanmelding en de updates van je ViCare-apparaat en kosten geen extra
API-aanroepen.

**De Matter Bridge** deelt het apparaat *ViCare* zelf als thermostaat: de gewenste kamertemperatuur,
verwarmen of uit, en de kamertemperatuur als je installatie een kamervoeler heeft. Installeer
*Matter Bridge* uit de Homey App Store en voeg eerst de bridge toe in de Google Home-app door de
code te scannen die de app Matter Bridge toont. Google Home meldt dat de bridge een
niet-gecertificeerd apparaat is; dat is normaal, ga gewoon verder. Kies daarna op het
apparatentabblad van de bridge welke apparaten je wilt delen: er wordt niets gedeeld tot je het
kiest. Vindt de Google Home-app de bridge niet, of blijven apparaten offline, zie
[Troubleshooting](TROUBLESHOOTING.md#google-home-and-voice) (in het Engels).

## Vier dingen die ertoe doen

1. **Eén weg per apparaat, één thermostaat per verwarmingscircuit.** Deel elk apparaat via Homey's
   Google-integratie *of* via de Matter Bridge, niet via beide, anders verschijnt het twee keer in
   Google Home. Deel ook het apparaat *ViCare* *of* het apparaat *ViCare – verwarmingscircuit
   (aanvulling)* voor hetzelfde circuit, niet beide: ze veranderen dezelfde gewenste
   kamertemperatuur, dus Google toont twee thermostaten voor één verwarming, en „zet de verwarming
   op 22 graden” wordt onduidelijk. Met één verwarmingscircuit werken ze allebei: het apparaat
   *ViCare* via de Matter Bridge, of het circuitapparaat via een van beide wegen. Met meerdere
   circuits deel je één circuitapparaat per circuit.
2. **Herstart de Matter Bridge na een update van deze app.** De bridge leest bij het starten wat een
   apparaat heeft. Herstart de bridge na een update van de app Viessmann ViCare (Homey-app › Meer ›
   Apps › Matter Bridge › Herstarten), of verwijder het apparaat uit de bridge en deel het opnieuw.
3. **Duidelijke namen.** Geef elk apparaat een naam die zegt wat het is, zoals „Verwarming
   benedenverdieping” of „Warm water”. Google gebruikt de namen uit Homey.
4. **Een eigen zone voor het warm water.** Zet het apparaat *ViCare – warm water (aanvulling)* in een eigen
   zone, bijvoorbeeld „Bijkeuken”. Dan verandert „zet de verwarming op 21 graden” je warm water niet,
   en telt de warmwatertemperatuur niet als kamertemperatuur.

## Wat je kunt zeggen

- „Zet de verwarming op 21 graden.” De gewenste temperatuur blijft binnen de grenzen van je
  verwarming.
- „Zet de verwarming uit.” Het verwarmen stopt; het warm water blijft aan waar je installatie dat
  ondersteunt.
- „Zet het warm water op 50 graden.” (met het apparaat *ViCare – warm water (aanvulling)*)
- „Wat is de temperatuur van Warm water?” (met de naam van je warmwaterapparaat) Google noemt de
  gewenste temperatuur van het warm water. De temperatuur in de boiler kan Google niet uitspreken,
  en op „Hoe warm is het warm water?” zegt Google soms dat het geen toegang tot de verwarming heeft.
  Vraag het dus met de naam van het apparaat.
- „Hoe warm is het in de woonkamer?” Google noemt de kamertemperatuur als je installatie een
  kamervoeler heeft.

## Goed om te weten

- In de Google Home-app toont het apparaat *ViCare – warm water (aanvulling)* de temperatuur van het
  water in de boiler als binnentemperatuur. Zo noemt Google de actuele temperatuur van een
  thermostaat; het is geen kamertemperatuur.
- De buitentemperatuur in de Google Home-app komt van het weerbericht van Google voor je adres, niet
  van de buitenvoeler van je verwarming.
- Programma's (comfort, eco, verlaagd), het vakantieprogramma en de eigen bedrijfsmodi van je
  apparaat vind je in Homey: in het apparaat *ViCare* of in zijn Flow-kaarten, bijvoorbeeld in een
  Flow die een Google Home-routine start.
- Een ketel die zonder stooklijn en zonder kamervoeler naar een ingestelde watertemperatuur stookt,
  heeft geen gewenste kamertemperatuur. Google Home kan de verwarming aan- en uitzetten; de
  watertemperatuur stel je in Homey in (*Thermostaat verwarming* in het apparaat *ViCare*).
- Smart Climate-ruimtes zijn alleen-lezen en bedoeld voor Homey (Insights, Flows).
- Wijzigingen vanuit Google Home bereiken je verwarming binnen enkele seconden; de waarden in Google
  Home volgen de regelmatige updates van de app, om de paar minuten.

Meer hulp (in het Engels): [Troubleshooting](TROUBLESHOOTING.md#google-home-and-voice) ·
[Flow examples](FLOW-EXAMPLES.md) · [Supported values per model](SUPPORTED-VALUES.md)
