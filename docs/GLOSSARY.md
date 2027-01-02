# Translation glossary

The terms the app uses for the same thing everywhere, per language. Heating terms follow
Viessmann's own wording in each language, Homey terms follow Homey's own interface (see
[CONTRIBUTING.md](../CONTRIBUTING.md#translations)). Add a term here when you introduce it.

"Where" says where the term is shown, which decides its form: **tile** (capability titles and
values on the device, short), **Flow** (card sentences with the argument filled in), **prose**
(hints, settings page, pairing views, messages, App Store text, guides).

## Heating

| English | Where | de | nl | fr | sv | pl |
| --- | --- | --- | --- | --- | --- | --- |
| heating system | prose | Heizung, Anlage | verwarming, installatie | chauffage, installation | värmesystem, anläggning | instalacja grzewcza |
| heat pump | prose, names | Wärmepumpe | warmtepomp | pompe à chaleur | värmepump | pompa ciepła |
| outdoor unit (of a heat pump) | names | Außeneinheit | buitenunit | unité extérieure | utedel | jednostka zewnętrzna |
| boiler | prose, names | Kessel | ketel | chaudière | panna | kocioł |
| fuel cell | tile | Brennstoffzelle | brandstofcel | pile à combustible | bränslecell | ogniwo paliwowe |
| compressor | tile | Verdichter | compressor | compresseur | kompressor | sprężarka |
| burner | tile | Brenner | brander | brûleur | brännare | palnik |
| heating rod | tile | Heizstab | elektrisch element | résistance électrique | elpatron | grzałka elektryczna ¹ |
| heating circuit | tile, settings, devices | Heizkreis | verwarmingscircuit | circuit de chauffage | värmekrets | obieg grzewczy |
| hot water | tile, Flow / prose | Warmwasser | warm water | eau chaude | varmvatten | cwu / ciepła woda użytkowa |
| operating mode | tile, Flow | Betriebsart | bedrijfsmodus | mode de fonctionnement | driftläge | tryb pracy ² |
| hot water only / heating and hot water | tile | Nur Warmwasser / Warmwasser und Heizung | Alleen warm water / Warm water en verwarming | Eau chaude uniquement / Eau chaude et chauffage | Endast varmvatten / Varmvatten och värme | Tylko cwu / Ogrzewanie i cwu |
| forced normal / forced reduced (operating modes) | tile, Flow | Erzwungen normal / Erzwungen reduziert | Dagwerking / Nachtwerking | Normal forcé / Réduit forcé | Tvingad normal / Tvingad sänkt | Wymuszony normalny / Wymuszony zredukowany |
| standby | tile | Standby | Stand-by | Veille | Standby | Czuwanie ¹ |
| program: normal, reduced, comfort, eco | tile, Flow | Normal, Reduziert, Komfort, Eco | Normaal, Verlaagd, Comfort, Eco | Normal, Réduit, Confort, Éco | Normal, Sänkt, Komfortdrift, Spardrift | Normalny, Zredukowany, Komfortowy, Eko ¹ |
| program shown while it runs: holiday, holiday at home, other program (and standby, as above) | tile, Flow | Urlaub, Urlaub zu Hause ¹, Anderes Programm | Vakantie, Vakantie thuis ¹, Ander programma | Vacances, Vacances à la maison ¹, Autre programme | Semester, Semester hemma ¹, Annat program | Wakacje, Wakacje w domu ¹, Inny program |
| hot water mode: eco, comfort (on heat pumps efficient and efficientWithMinComfort, which ViCare calls the same) | tile, Flow | Eco, Komfort | Eco, Comfort | Éco, Confort | Spardrift, Komfortdrift | Eko, Komfortowy |
| holiday program | tile, Flow | Urlaubsprogramm | vakantieprogramma | programme vacances | semesterprogram | program wakacyjny |
| set point | tile, Flow | Solltemperatur, Sollwert | gewenste temperatuur | consigne | börvärde | temperatura wymagana |
| room temperature | tile | Raumtemperatur | kamertemperatuur | température ambiante | rumstemperatur | temperatura pomieszczenia |
| outside temperature | tile, Flow | Außentemperatur | buitentemperatuur | température extérieure | utetemperatur | temperatura zewnętrzna |
| supply / return temperature | tile, Flow | Vorlauf- / Rücklauftemperatur | aanvoer- / retourtemperatuur | température de départ / de retour | framlednings- / returtemperatur | temperatura zasilania / powrotu |
| heating curve: slope, shift | tile, Flow | Heizkennlinie: Neigung, Niveau | stooklijn: helling, verschuiving | courbe de chauffe : pente, décalage ¹ | värmekurva: lutning, förskjutning | krzywa grzewcza: nachylenie, poziom |
| one-time hot water charge | tile, Flow | Einmalige Warmwasserbereitung | eenmalig warm water opwarmen | charge unique d'eau chaude ¹ | engångsladdning varmvatten | jednorazowy podgrzew cwu |
| hot water hygiene (function): heats the hot water to its hygiene temperature against legionella | tile, Flow / prose | Warmwasser-Hygiene / Hygienefunktion ¹ | hygiëne warm water / hygiënefunctie ¹ | hygiène eau chaude / fonction hygiène ¹ | varmvattenhygien / hygienfunktion ¹ | higiena cwu / funkcja higieny ¹ |
| hot water circulation pump | tile, Flow | Zirkulationspumpe Warmwasser | circulatiepomp warm water | pompe de bouclage eau chaude | cirkulationspump varmvatten | pompa cyrkulacyjna cwu |
| heating circulation pump | tile, Flow | Heizkreispumpe | circulatiepomp verwarming | circulateur chauffage | cirkulationspump värme | pompa obiegu grzewczego |
| hot water loading pump | tile | Speicherladepumpe | boilerlaadpomp | pompe de charge eau chaude | laddpump varmvatten | pompa ładująca podgrzewacz cwu |
| buffer cylinder | tile | Pufferspeicher | buffervat | ballon tampon | bufferttank | zasobnik buforowy |
| system pressure (water pressure of the heating system) | tile, Flow | Anlagendruck | installatiedruk ¹ | pression de l'installation ¹ | systemtryck | ciśnienie w instalacji ¹ |
| frost protection | tile | Frostschutz | vorstbeveiliging | protection antigel | frostskydd | zabezpieczenie przed zamrożeniem |
| load class (of the compressor's runtime) | tile | Lastklasse | belastingsklasse | classe de charge | lastklass | klasa obciążenia |
| refrigerant high / low pressure | tile | Kältemittel Hochdruck / Niederdruck | koudemiddel hoge / lage druk | fluide frigorigène haute / basse pression | köldmedium högtryck / lågtryck | czynnik chłodniczy wysokie / niskie ciśnienie |
| stage (of the heating rod) | tile | Stufe | trap | étage | steg | stopień |
| primary circuit speed (in %) | tile | Drehzahl Primärkreis | toerental primair circuit | vitesse circuit primaire | varvtal primärkrets | prędkość obrotowa obiegu pierwotnego |
| defrost | tile | Abtauen | ontdooien | dégivrage | avfrostning | odszranianie |
| starts, runtime (hours) | tile | Starts, Laufzeit | starts, looptijd | démarrages, durée de marche | starter, drifttid | starty, godziny pracy |
| hysteresis | tile, Flow | Hysterese | hysterese | hystérésis | hysteres | histereza |
| COP, SPF | tile | COP, JAZ | COP, SPF | COP, SPF | COP, SPF | COP, SPF |
| (COP) average | tile | (Mittelwert) | (gemiddeld) | (moyenne) | (medel) | (średnia) |

### Short tile titles

Titles that belong together start with what tells them apart where that reads naturally, so
that the icon and the start of the title are enough on a tile cut short (large text on a
phone); they are not shortened further, and use no abbreviations with a full stop. Set points
in the thermostat picker carry only what they are for (the picker already says they are set
points). The room set points of the heating programs are "Room – Normal", "Room – Comfort" and
"Room – Reduced" (an en dash with a space on each side), so that they show together and are
not read as the program itself.

| English | de | nl | fr | sv | pl |
| --- | --- | --- | --- | --- | --- |
| set points: Room – Normal, Room – Comfort, Room – Reduced, Hot water, Hot water 2 | Raum – Normal, Raum – Komfort, Raum – Reduziert, Warmwasser, Warmwasser 2 | Kamer – Normaal, Kamer – Comfort, Kamer – Verlaagd, Warm water, Warm water 2 | Ambiance – Normal, Ambiance – Confort, Ambiance – Réduit, Eau chaude, Eau chaude 2 | Rum – Normal, Rum – Komfort, Rum – Sänkt, Varmvatten, Varmvatten 2 | Pomieszczenie – Normalna, Pomieszczenie – Komfortowa, Pomieszczenie – Zredukowana, Cwu, Cwu 2 ¹ |
| Starts today / yesterday / in the last hour (compressor) | Starts heute / gestern / letzte Stunde (Verdichter) | Starts vandaag / gisteren / afgelopen uur (compressor) | Démarrages aujourd'hui / hier / dernière heure (compresseur) | Starter i dag / i går / senaste timmen (kompressor) | Starty dziś / wczoraj / w ostatniej godzinie (sprężarka) |
| Electricity / Gas today / yesterday, heating / hot water (Viessmann) | Strom / Gas heute / gestern, Heizen / Warmwasser (Viessmann) | Stroom / Gas vandaag / gisteren, verwarming / warm water (Viessmann) | Électricité / Gaz aujourd'hui / hier, chauffage / eau chaude (Viessmann) | El / Gas i dag / i går, värme / varmvatten (Viessmann) | Prąd / Gaz dziś / wczoraj, ogrzewanie / cwu (Viessmann) |
| Solar thermal yield today / yesterday (heat from solar collectors, not electricity from solar panels) | Solarertrag heute / gestern | Opbrengst zonnewarmte vandaag / gisteren | Production solaire thermique aujourd'hui / hier | Solvärme i dag / i går | Uzysk solarny dziś / wczoraj |
| supply / return of a circuit | Vorlauf / Rücklauf … | Aanvoer / Retour … | Départ / Retour … | Framledning / Retur … | Zasilanie / Powrót … |
| hot water top / middle / bottom | Warmwasser oben / Mitte / unten | Warm water boven / midden / onder | Eau chaude haut / milieu / bas | Varmvatten övre / mitten / nedre | Cwu na górze / pośrodku / na dole |
| heating circulation pump, hot water circulation pump | Heizkreispumpe, Zirkulationspumpe Warmwasser | Verwarmingspomp, Circulatiepomp warm water | Circulateur chauffage, Pompe de bouclage eau chaude | Värmekretspump, VVC-pump | Pompa obiegu grzewczego, Pompa cyrkulacyjna cwu |
| one-time charge (on the hot water device) | Einmalige Warmwasserbereitung | Eenmalig opwarmen | Charge unique | Engångsladdning | Jednorazowy podgrzew |
| COP total, heating, hot water (average): long-term averages the heat pump works out itself, which change slowly; a measure of its health over months, not something to control with | COP gesamt, Heizen, Warmwasser (Mittelwert) | COP totaal, verwarming, warm water (gemiddeld) | COP total, chauffage, eau chaude (moyenne) | COP totalt, värme, varmvatten (medel) | COP systemu, dla ogrzewania, dla cwu (średnia) |
| SPF total, heating, hot water | JAZ gesamt, Heizen, Warmwasser | SPF totaal, verwarming, warm water | SPF total, chauffage, eau chaude | SPF totalt, värme, varmvatten | SPF, dla ogrzewania, dla cwu |

## Home battery and solar panels

| English | Where | de | nl | fr | sv | pl |
| --- | --- | --- | --- | --- | --- | --- |
| home battery | names, prose | Hausbatterie | thuisbatterij | batterie domestique | hembatteri | magazyn energii |
| solar panels (electricity; not the solar collectors) | names, prose | Solarmodule | zonnepanelen | panneaux solaires | solpaneler | panele słoneczne |
| Charged energy | tile | Geladene Energie | Geladen energie | Énergie chargée | Laddad energi | Energia ładowania |
| Discharged energy | tile | Entladene Energie | Ontladen energie | Énergie déchargée | Urladdad energi | Energia rozładowania |

The other values of both devices keep Homey's own titles.

## Homey

| English | de | nl | fr | sv | pl |
| --- | --- | --- | --- | --- | --- |
| Flow (When / And / Then) | Flow | Flow | Flow | Flow | Flow (Kiedy / Oraz / Wtedy) |
| device | Gerät | apparaat | appareil | enhet | urządzenie |
| zone | Zone | zone | zone | zon | strefa |
| Add device ¹ | Gerät hinzufügen ¹ | Apparaat toevoegen ¹ | Ajouter un appareil ¹ | Lägg till enhet ¹ | Nowe urządzenie |
| Climate view | Klimaansicht | klimaatoverzicht | vue Climat | klimatvy | widok Klimat |
| Insights, Homey Energy | Insights, Homey Energy | Insights, Homey Energy | Insights, Homey Energy | Insights, Homey Energy | Insights, Homey Energy |
| Repair | Reparieren | Repareren | Réparer | Reparera | Napraw |
| More › Apps | Mehr › Apps | Meer › Apps | Plus › Apps | Mer › Appar | Więcej › Aplikacje |
| diagnostic report | Diagnosebericht | diagnoserapport | rapport de diagnostic | diagnostikrapport | raport diagnostyczny |
| thermostat mode: heat, cool, auto, off | Heizen, Kühlen, Automatisch, Aus | Verwarmen, Koelen, Automatisch, Uit | Chauffage, Refroidissement, Automatique, Arrêt | Värme, Kyla, Auto, Av | Ogrzewanie, Chłodzenie, Automatyczny, Wył |
| API call | API-Aufruf | API-aanroep | appel API | API-anrop | wywołanie API |
| DNS filter, ad blocker | DNS-Filter, Werbeblocker | DNS-filter, adblocker | filtre DNS, bloqueur de publicités | DNS-filter, annonsblockerare | filtr DNS, bloker reklam |
| address | du | je | vous | du | ty |

¹ Not confirmed in the manufacturer's or Homey's wording in that language yet; a native speaker's
check is welcome. ² Viessmann's Polish manuals call this "program roboczy"; the app says "tryb
pracy" so that it is not confused with the program (normal, reduced, comfort, eco).

## Polish forms

- Short texts (tiles, pickers, Flow cards) write hot water as **cwu**, like Viessmann's Polish
  manuals; longer texts write **ciepła woda użytkowa**.
- A Flow card whose argument is a chosen value puts the value after a colon ("Ustaw tryb pracy:
  [[mode]]"), so the value never needs another grammatical case. Triggers use the past tense with
  "się" ("Temperatura zewnętrzna zmieniła się").
- A sentence with a number placeholder is worded so that no noun after it has to agree with the
  number ("wywołania API dziś: __used__"), because Polish plurals depend on the number.
