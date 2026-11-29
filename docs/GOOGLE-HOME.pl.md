# Google Home i sterowanie głosem

<!-- To verify on a real Google Home during the 2.0.0 test; then update with GOOGLE-HOME.md. -->

[English](GOOGLE-HOME.md) · [Deutsch](GOOGLE-HOME.de.md) · [Nederlands](GOOGLE-HOME.nl.md) · [Français](GOOGLE-HOME.fr.md) · [Svenska](GOOGLE-HOME.sv.md) · **Polski**

Steruj ogrzewaniem Viessmann przez Google Home i głosem: ustawiaj temperaturę, włączaj i wyłączaj
ogrzewanie lub ciepłą wodę użytkową i pytaj, jak jest ciepło. Wszystko inne (programy, własne tryby pracy
urządzenia, tymczasowe podniesienia) zostaje w Homey, gdzie mogą z tego korzystać twoje Flow.

<!-- Screenshots of the devices in Google Home go here after the 2.0.0 test. -->

## Dwie drogi do Google Home

| | Integracja Google w Homey | Aplikacja Matter Bridge |
| --- | --- | --- |
| Co to jest | Akcja Homey w aplikacji Google Home („Works with Google”) | Aplikacja *Matter Bridge* od Athom na twoim Homey, wersja **0.9.2 lub nowsza** |
| Które urządzenia Viessmann | Opcjonalne urządzenia *ViCare – obieg grzewczy (dodatek)* i *ViCare – ciepła woda użytkowa (dodatek)* | Samo urządzenie *ViCare* i urządzenia opcjonalne |
| Czego potrzebujesz | Konta Google połączonego z Homey | Urządzenia Google Home działającego jako hub Matter, na przykład Google Home Speaker lub Nest Hub |

**Integracja Google w Homey** pokazuje tylko termostaty. Twoje urządzenie *ViCare* to instalacja
grzewcza z wieloma wartościami, a nie termostat. Dlatego dodaj urządzenia opcjonalne dla tego, co
chcesz mieć w Google Home: w Homey wybierz *Nowe urządzenie* › *Viessmann ViCare* › *ViCare – obieg grzewczy (dodatek)* dla każdego obiegu grzewczego oraz *ViCare – ciepła woda użytkowa (dodatek)* dla ciepłej wody
użytkowej.
Korzystają z logowania i aktualizacji twojego urządzenia ViCare i nie zużywają dodatkowych wywołań
API.

**Matter Bridge** udostępnia samo urządzenie *ViCare* jako termostat: wymaganą temperaturę
pomieszczenia, grzanie lub wyłączenie oraz temperaturę pomieszczenia, jeśli twoja instalacja ma
czujnik pokojowy. Zainstaluj *Matter Bridge* z Homey App Store i najpierw dodaj mostek w aplikacji
Google Home, skanując kod, który pokazuje aplikacja Matter Bridge. Google Home poinformuje, że
mostek jest niecertyfikowanym urządzeniem; to normalne, po prostu kontynuuj. Potem wybierz
urządzenia do udostępnienia na karcie urządzeń mostka: nic nie jest udostępniane, dopóki tego nie
wybierzesz. Jeśli aplikacja Google Home nie znajduje mostka albo urządzenia pozostają offline,
zobacz [Troubleshooting](TROUBLESHOOTING.md#google-home-and-voice) (po angielsku).

## Cztery ważne rzeczy

1. **Jedna droga na urządzenie, jeden termostat na obieg grzewczy.** Udostępnij każde urządzenie
   przez integrację Google w Homey *albo* przez Matter Bridge, nie przez obie, bo inaczej pojawi się
   w Google Home dwa razy. Udostępnij też urządzenie *ViCare* *albo* urządzenie *ViCare – obieg
   grzewczy (dodatek)* dla tego samego obiegu, nie oba: zmieniają tę samą wymaganą temperaturę
   pomieszczenia, więc Google pokaże dwa termostaty dla jednego ogrzewania, a „ustaw ogrzewanie na
   22 stopnie” stanie się niejednoznaczne. Przy jednym obiegu grzewczym działa jedno i drugie:
   urządzenie *ViCare* przez Matter Bridge albo urządzenie obiegu dowolną drogą. Przy kilku obiegach
   udostępnij jedno urządzenie obiegu na każdy obieg.
2. **Uruchom ponownie Matter Bridge po aktualizacji tej aplikacji.** Mostek odczytuje, co ma
   urządzenie, przy uruchomieniu. Po aktualizacji aplikacji Viessmann ViCare uruchom mostek ponownie
   (aplikacja Homey › Więcej › Aplikacje › Matter Bridge › Uruchom ponownie) albo usuń urządzenie z
   mostka i udostępnij je jeszcze raz.
3. **Jasne nazwy.** Nadaj każdemu urządzeniu nazwę, która mówi, czym jest, na przykład „Ogrzewanie
   parter” albo „Ciepła woda”. Google używa nazw z Homey.
4. **Osobna strefa dla ciepłej wody użytkowej.** Umieść urządzenie *ViCare – ciepła woda użytkowa (dodatek)* w osobnej strefie, na przykład „Pomieszczenie gospodarcze”. Wtedy „ustaw ogrzewanie
   na 21 stopni” nie zmieni ciepłej wody użytkowej, a jej temperatura nie będzie liczona jako
   temperatura pomieszczenia.

## Co możesz powiedzieć

- „Ustaw ogrzewanie na 21 stopni.” Wymagana temperatura pozostaje w granicach twojej instalacji.
- „Wyłącz ogrzewanie.” Grzanie się zatrzymuje; ciepła woda użytkowa pozostaje włączona, jeśli twoja
  instalacja na to pozwala.
- „Ustaw ciepłą wodę na 50 stopni.” (z urządzeniem *ViCare – ciepła woda użytkowa (dodatek)* nazwanym
  „Ciepła woda”)
- „Jaka jest temperatura [nazwa urządzenia ciepłej wody]?” Google poda wymaganą temperaturę ciepłej
  wody. Temperatury w zasobniku Google nie poda głosowo, a na pytanie „Jaka jest temperatura ciepłej
  wody?” może odpowiedzieć, że nie ma dostępu do instalacji grzewczej. Dlatego pytaj nazwą
  urządzenia.
- „Jaka jest temperatura w salonie?” Google poda temperaturę pomieszczenia, jeśli twoja instalacja
  ma czujnik pokojowy.

## Dobrze wiedzieć

- W aplikacji Google Home urządzenie *ViCare – ciepła woda użytkowa (dodatek)* pokazuje temperaturę
  wody w zasobniku jako temperaturę wewnętrzną. Tak Google nazywa bieżącą temperaturę termostatu; to
  nie jest temperatura pomieszczenia.
- Temperatura zewnętrzna w aplikacji Google Home pochodzi z prognozy pogody Google dla twojego
  adresu, a nie z czujnika zewnętrznego instalacji grzewczej.
- Programy (komfortowy, eko, zredukowany), program wakacyjny i własne tryby pracy urządzenia są w Homey: w
  urządzeniu *ViCare* lub w jego kartach Flow, na przykład we Flow uruchamianym przez rutynę Google
  Home.
- Kocioł, który bez krzywej grzewczej i bez czujnika temperatury pomieszczenia grzeje do ustawionej
  temperatury wody, nie ma wymaganej temperatury pomieszczenia. Google Home może włączać i wyłączać
  jego ogrzewanie; temperaturę wody ustawiasz w Homey (*Termostat ogrzewania* w urządzeniu *ViCare*).
- Pomieszczenia Smart Climate są tylko do odczytu i przeznaczone dla Homey (Insights, Flow).
- Zmiany z Google Home docierają do instalacji grzewczej w ciągu kilku sekund; wartości w Google Home
  podążają za regularnymi aktualizacjami aplikacji, co kilka minut.

Więcej pomocy (po angielsku): [Troubleshooting](TROUBLESHOOTING.md#google-home-and-voice) ·
[Flow examples](FLOW-EXAMPLES.md) · [Supported values per model](SUPPORTED-VALUES.md)
