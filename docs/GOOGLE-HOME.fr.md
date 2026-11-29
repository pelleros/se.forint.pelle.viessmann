# Google Home et commande vocale

<!-- To verify on a real Google Home during the 2.0.0 test; then update with GOOGLE-HOME.md. -->

[English](GOOGLE-HOME.md) · [Deutsch](GOOGLE-HOME.de.md) · [Nederlands](GOOGLE-HOME.nl.md) · **Français** · [Svenska](GOOGLE-HOME.sv.md) · [Polski](GOOGLE-HOME.pl.md)

Pilotez votre chauffage Viessmann avec Google Home et à la voix : réglez la température, allumez ou
éteignez le chauffage ou l'eau chaude, et demandez la température. Tout le reste (programmes, modes
de fonctionnement propres à l'appareil, hausses temporaires) reste dans Homey, où vos Flows peuvent
l'utiliser.

<!-- Screenshots of the devices in Google Home go here after the 2.0.0 test. -->

## Deux chemins vers Google Home

| | Intégration Google de Homey | App Matter Bridge |
| --- | --- | --- |
| Ce que c'est | L'action Homey dans l'app Google Home (« Works with Google ») | L'app *Matter Bridge* d'Athom sur votre Homey, version **0.9.2 ou ultérieure** |
| Quels appareils Viessmann | Les appareils optionnels *ViCare – circuit de chauffage (complément)* et *ViCare – eau chaude (complément)* | L'appareil *ViCare* lui-même et les appareils optionnels |
| Ce qu'il vous faut | Un compte Google relié à Homey | Un appareil Google Home qui sert de hub Matter, par exemple un Google Home Speaker ou un Nest Hub |

**L'intégration Google de Homey** n'affiche que des thermostats. Votre appareil *ViCare* est un
système de chauffage avec de nombreuses valeurs, pas un thermostat. Ajoutez donc les appareils
optionnels pour ce que vous voulez dans Google Home : dans Homey, choisissez *Ajouter un appareil* ›
*Viessmann ViCare* › *ViCare – circuit de chauffage (complément)* pour chaque circuit de chauffage, et *ViCare – eau chaude (complément)* pour l'eau chaude. Ils utilisent la connexion et les mises à jour de votre
appareil ViCare et ne coûtent aucun appel API supplémentaire.

**Le Matter Bridge** partage l'appareil *ViCare* lui-même comme thermostat : la consigne de
température ambiante, chauffage ou arrêt, et la température ambiante si votre installation a une
sonde d'ambiance. Installez *Matter Bridge* depuis l'App Store de Homey, puis ajoutez d'abord le
bridge dans l'app Google Home en scannant le code qu'affiche l'app Matter Bridge. Google Home
indique que le bridge est un appareil non certifié ; c'est normal, continuez. Choisissez ensuite les
appareils à partager dans l'onglet des appareils du bridge : rien n'est partagé tant que vous ne
l'avez pas choisi. Si l'app Google Home ne trouve pas le bridge, ou si des appareils restent hors
ligne, voir [Troubleshooting](TROUBLESHOOTING.md#google-home-and-voice) (en anglais).

## Quatre points importants

1. **Un seul chemin par appareil, un seul thermostat par circuit.** Partagez chaque appareil via
   l'intégration Google de Homey *ou* via le Matter Bridge, pas les deux, sinon il apparaît deux
   fois dans Google Home. Partagez aussi l'appareil *ViCare* *ou* l'appareil *ViCare – circuit de
   chauffage (complément)* du même circuit, pas les deux : ils modifient la même consigne ambiante,
   donc Google affiche deux thermostats pour un seul chauffage, et « règle le chauffage sur 22
   degrés » devient ambigu. Avec un seul circuit de chauffage, les deux conviennent : l'appareil
   *ViCare* via le Matter Bridge, ou l'appareil du circuit par l'un ou l'autre chemin. Avec
   plusieurs circuits, partagez un appareil de circuit par circuit.
2. **Redémarrez le Matter Bridge après une mise à jour de cette app.** Le bridge lit ce qu'un
   appareil possède au démarrage. Après une mise à jour de l'app Viessmann ViCare, redémarrez le
   bridge (app Homey › Plus › Apps › Matter Bridge › Redémarrer), ou retirez l'appareil du bridge et
   partagez-le à nouveau.
3. **Des noms clairs.** Donnez à chaque appareil un nom qui dit ce qu'il est, comme « Chauffage
   rez-de-chaussée » ou « Eau chaude ». Google utilise les noms définis dans Homey.
4. **Une zone à part pour l'eau chaude.** Placez l'appareil *ViCare – eau chaude (complément)* dans une zone
   à part, par exemple « Buanderie ». Ainsi, « règle le chauffage sur 21 degrés » ne modifie pas
   votre eau chaude, et la température de l'eau chaude ne compte pas comme température ambiante.

## Ce que vous pouvez dire

- « Règle le chauffage sur 21 degrés. » La consigne reste dans les limites de votre chauffage.
- « Éteins le chauffage. » Le chauffage s'arrête ; l'eau chaude reste en marche si votre
  installation le permet.
- « Règle l'eau chaude sur 50 degrés. » (avec l'appareil *ViCare – eau chaude (complément)*)
- « Quelle est la température de [nom de votre appareil d'eau chaude] ? » Google donne la consigne
  de l'eau chaude. Il ne peut pas dire à la voix la température dans le ballon, et à « Quelle est la
  température de l'eau chaude ? » il répond parfois qu'il n'a pas accès au chauffage. Demandez donc
  avec le nom de l'appareil.
- « Quelle est la température dans le salon ? » Google donne la température ambiante si votre
  installation a une sonde d'ambiance.

## Bon à savoir

- Dans l'app Google Home, l'appareil *ViCare – eau chaude (complément)* affiche la température de
  l'eau dans le ballon comme température intérieure. C'est ainsi que Google appelle la température
  actuelle d'un thermostat ; ce n'est pas une température ambiante.
- La température extérieure dans l'app Google Home vient de la météo de Google pour votre adresse,
  pas de la sonde extérieure de votre chauffage.
- Les programmes (confort, éco, réduit), le programme vacances et les modes de fonctionnement
  propres à votre appareil se trouvent dans Homey : dans l'appareil *ViCare* ou ses cartes Flow, par
  exemple dans un Flow lancé par une routine Google Home.
- Une chaudière qui chauffe à une température d'eau réglée, sans courbe de chauffe ni sonde
  d'ambiance, n'a pas de consigne d'ambiance. Google Home peut allumer et éteindre son chauffage ;
  vous réglez la température de l'eau dans Homey (*Thermostat chauffage* dans l'appareil *ViCare*).
- Les pièces Smart Climate sont en lecture seule et destinées à Homey (Insights, Flows).
- Les modifications faites dans Google Home arrivent à votre chauffage en quelques secondes ; les
  valeurs dans Google Home suivent les mises à jour régulières de l'app, toutes les quelques minutes.

Plus d'aide (en anglais) : [Troubleshooting](TROUBLESHOOTING.md#google-home-and-voice) ·
[Flow examples](FLOW-EXAMPLES.md) · [Supported values per model](SUPPORTED-VALUES.md)
