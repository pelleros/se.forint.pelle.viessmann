# Google Home und Sprachsteuerung

<!-- To verify on a real Google Home during the 2.0.0 test; then update with GOOGLE-HOME.md. -->

[English](GOOGLE-HOME.md) · **Deutsch** · [Nederlands](GOOGLE-HOME.nl.md) · [Français](GOOGLE-HOME.fr.md) · [Svenska](GOOGLE-HOME.sv.md) · [Polski](GOOGLE-HOME.pl.md)

Steuere deine Viessmann-Heizung mit Google Home und per Sprache: Temperatur einstellen, Heizung
oder Warmwasser ein- und ausschalten und fragen, wie warm es ist. Alles andere (Programme, die
eigenen Betriebsarten des Geräts, vorübergehendes Anheben) bleibt in Homey, wo deine Flows es nutzen
können.

<!-- Screenshots of the devices in Google Home go here after the 2.0.0 test. -->

## Zwei Wege zu Google Home

| | Homeys Google-Integration | App Matter Bridge |
| --- | --- | --- |
| Was es ist | Die Homey-Aktion in der Google Home App („Works with Google“) | Die App *Matter Bridge* von Athom auf deinem Homey, Version **0.9.2 oder neuer** |
| Welche Viessmann-Geräte | Die optionalen Geräte *ViCare – Heizkreis (Zusatz)* und *ViCare – Warmwasser (Zusatz)* | Das Gerät *ViCare* selbst und die optionalen Geräte |
| Was du brauchst | Ein mit Homey verknüpftes Google-Konto | Ein Google-Home-Gerät, das als Matter-Hub arbeitet, zum Beispiel einen Google Home Speaker oder einen Nest Hub |

**Homeys Google-Integration** zeigt nur Thermostate. Dein Gerät *ViCare* ist eine Heizung mit
vielen Werten, kein Thermostat. Füge deshalb die optionalen Geräte für das hinzu, was du in Google
Home haben möchtest: in Homey *Gerät hinzufügen* › *Viessmann ViCare* › *ViCare – Heizkreis (Zusatz)*
für jeden Heizkreis und *ViCare – Warmwasser (Zusatz)* für das Warmwasser. Sie nutzen die Anmeldung und
die Aktualisierungen deines ViCare-Geräts und kosten keine zusätzlichen API-Aufrufe.

**Die Matter Bridge** gibt das Gerät *ViCare* selbst als Thermostat frei: Raum-Solltemperatur,
Heizen oder Aus und die Raumtemperatur, wenn deine Anlage einen Raumfühler hat. Installiere *Matter
Bridge* aus dem Homey App Store und füge zuerst die Bridge in der Google Home App hinzu, indem du
den Code scannst, den die App Matter Bridge anzeigt. Google Home meldet, dass die Bridge ein nicht
zertifiziertes Gerät ist; das ist normal, fahre einfach fort. Wähle danach im Geräte-Tab der Bridge
die freizugebenden Geräte: Freigegeben ist nur, was du dort wählst. Findet die Google Home App die
Bridge nicht oder bleiben Geräte offline, siehe
[Troubleshooting](TROUBLESHOOTING.md#google-home-and-voice) (auf Englisch).

## Vier wichtige Punkte

1. **Ein Weg pro Gerät, ein Thermostat pro Heizkreis.** Gib jedes Gerät entweder über Homeys
   Google-Integration *oder* über die Matter Bridge frei, nicht über beide, sonst erscheint es
   doppelt in Google Home. Gib außerdem das Gerät *ViCare* *oder* das Gerät *ViCare – Heizkreis
   (Zusatz)* desselben Kreises frei, nicht beide. Beide ändern dieselbe Raum-Solltemperatur, Google
   zeigt dann zwei Thermostate für eine Heizung, und „stelle die Heizung auf 22 Grad“ wird
   mehrdeutig. Bei einem Heizkreis geht beides: das Gerät *ViCare* über die Matter Bridge oder das
   Heizkreis-Gerät über einen der beiden Wege. Bei mehreren Heizkreisen gibst du ein Heizkreis-Gerät
   pro Kreis frei.
2. **Matter Bridge nach einem Update dieser App neu starten.** Die Bridge liest beim Start, was ein
   Gerät hat. Starte sie nach einem Update der App Viessmann ViCare neu (Homey-App › Mehr › Apps ›
   Matter Bridge › Neu starten) oder entferne das Gerät aus der Bridge und gib es erneut frei.
3. **Eindeutige Namen.** Gib jedem Gerät einen Namen, der sagt, was es ist, etwa „Heizung
   Erdgeschoss“ oder „Warmwasser“. Google verwendet die Namen aus Homey.
4. **Eine eigene Zone für das Warmwasser.** Lege das Gerät *ViCare – Warmwasser (Zusatz)* in eine eigene
   Zone, zum Beispiel „Hauswirtschaftsraum“. Dann ändert „stelle die Heizung auf 21 Grad“ nicht dein
   Warmwasser, und die Warmwassertemperatur zählt nicht als Raumtemperatur.

## Was du sagen kannst

- „Stelle die Heizung auf 21 Grad.“ Der Sollwert bleibt innerhalb der Grenzen deiner Heizung.
- „Schalte die Heizung aus.“ Das Heizen stoppt; das Warmwasser bleibt an, wo deine Anlage das kann.
- „Stelle das Warmwasser auf 50 Grad.“ (mit dem Gerät *ViCare – Warmwasser (Zusatz)*)
- „Wie ist die Temperatur von Warmwasser?“ (mit dem Namen deines Warmwasser-Geräts) Google nennt den
  Sollwert des Warmwassers. Die Temperatur im Speicher kann Google nicht per Sprache sagen, und auf
  „Wie warm ist das Warmwasser?“ antwortet Google womöglich, dass es keinen Zugriff auf die Heizung
  hat. Frag deshalb mit dem Namen des Geräts.
- „Wie warm ist es im Wohnzimmer?“ Google nennt die Raumtemperatur, wenn deine Anlage einen
  Raumfühler hat.

## Gut zu wissen

- In der Google Home App zeigt das Gerät *ViCare – Warmwasser (Zusatz)* die Temperatur des Wassers
  im Speicher als Innentemperatur an. So bezeichnet Google die aktuelle Temperatur eines
  Thermostats; es ist keine Raumtemperatur.
- Die Außentemperatur in der Google Home App kommt aus Googles Wetter für deine Adresse, nicht vom
  Außenfühler deiner Heizung.
- Programme (Komfort, Eco, Reduziert), das Urlaubsprogramm und die eigenen Betriebsarten deines
  Geräts findest du in Homey: im Gerät *ViCare* oder in seinen Flow-Karten, zum Beispiel in einem
  Flow, den eine Google-Home-Routine startet.
- Ein Kessel, der ohne Heizkennlinie und ohne Raumtemperaturfühler auf eine eingestellte
  Wassertemperatur heizt, hat keine Raum-Solltemperatur. Google Home kann seine Heizung ein- und
  ausschalten; die Wassertemperatur stellst du in Homey ein (*Heizungsthermostat* im Gerät *ViCare*).
- Smart-Climate-Räume sind nur lesbar und für Homey gedacht (Insights, Flows).
- Änderungen aus Google Home erreichen deine Heizung innerhalb von Sekunden; die Werte in Google Home
  folgen den regelmäßigen Aktualisierungen der App, alle paar Minuten.

Mehr Hilfe (auf Englisch): [Troubleshooting](TROUBLESHOOTING.md#google-home-and-voice) ·
[Flow examples](FLOW-EXAMPLES.md) · [Supported values per model](SUPPORTED-VALUES.md)
