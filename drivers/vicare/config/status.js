/*
 *
 *  Copyright (C) 2024 Per Rosengren
 *  This file is part of se.forint.pelle.viessmann project.
 *
 *  se.forint.pelle.viessmann project is free software: you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation, either version 3 of the License, or
 *  (at your option) any later version.
 *
 *  se.forint.pelle.viessmann project is distributed in the hope that it will be useful,
 *  but WITHOUT ANY WARRANTY; without even the implied warranty of
 *  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 *  GNU General Public License for more details.
 *
 *  You should have received a copy of the GNU General Public License
 *  along with se.forint.pelle.viessmann project.  If not, see <http://www.gnu.org/licenses/>.
 *
 */

// @ts-check

'use strict';

// What the heat generator is doing right now: compressor, burner and heating rod running,
// compressor load, burner modulation, the fuel cell's phase and, in the diagnostic group, the
// heat pump's primary circuit speed; and whether something is wrong: faults the heating
// system reports, its logbook, and the device's problem alarm and maintenance action.

const {
  RUNNING_STATE_TEXTS, createActiveCapability, createModulationCapability,
} = require('./templates');

/** @type {import('./types').ConfigModule['PATHS']} */
const PATHS = {
  COMPRESSOR: 'heating.compressors.0',
  COMPRESSOR_POWER: 'heating.compressors.0.sensors.power',
  BURNER: 'heating.burners.0',
  BURNER_MODULATION: 'heating.burners.0.modulation',
  HEATING_ROD: 'heating.heatingRod',
  FUEL_CELL_PHASE: 'fuelCell.operating.phase',
  PRIMARY_CIRCUIT_SPEED: 'heating.primaryCircuit.sensors.rotation',
  // Read by faultLog.js: faults (alarm_problem, warning, trigger) and logbook entries (trigger)
  DEVICE_ERRORS: 'device.messages.errors.raw',
  FUEL_CELL_ERRORS: 'fuelCell.errors.raw',
  LOGBOOK: 'device.messages.logbook',
};

// The problem alarm: faults the heating system reports, values that stopped updating, and writes
// the heating system did not take. Shown with the warning that says what is wrong.
const PROBLEM_TITLE = {
  en: 'Problem', de: 'Problem', nl: 'Probleem', fr: 'Problème', sv: 'Problem', pl: 'Problem',
};

/** @type {import('./types').ConfigModule['FEATURES']} */
const FEATURES = {
  [PATHS.COMPRESSOR]: {
    requireRole: 'type:heatpump',
    capabilities: [createActiveCapability('compressor', {
      en: 'Compressor running', de: 'Verdichter läuft', nl: 'Compressor draait', fr: 'Compresseur en marche', sv: 'Kompressor igång', pl: 'Sprężarka pracuje',
    }, RUNNING_STATE_TEXTS.compressor)],
  },
  [PATHS.BURNER]: {
    capabilities: [createActiveCapability('burner', {
      en: 'Burner running', de: 'Brenner läuft', nl: 'Brander brandt', fr: 'Brûleur en marche', sv: 'Brännare igång', pl: 'Palnik pracuje',
    }, RUNNING_STATE_TEXTS.burner)],
  },
  [PATHS.HEATING_ROD]: {
    capabilities: [createActiveCapability('heatingrod', {
      en: 'Heating rod running',
      de: 'Heizstab in Betrieb',
      nl: 'Elektrisch element actief',
      fr: 'Résistance électrique en marche',
      sv: 'Elpatron igång',
      pl: 'Grzałka elektryczna pracuje',
    }, RUNNING_STATE_TEXTS.heatingRod)],
  },
  [PATHS.COMPRESSOR_POWER]: {
    requireRole: 'type:heatpump',
    capabilities: [createModulationCapability('compressor', {
      en: 'Compressor load', de: 'Verdichter Auslastung', nl: 'Belasting compressor', fr: 'Charge compresseur', sv: 'Kompressorlast', pl: 'Obciążenie sprężarki',
    })],
  },
  [PATHS.BURNER_MODULATION]: {
    capabilities: [createModulationCapability('burner', {
      en: 'Burner modulation', de: 'Brennermodulation', nl: 'Modulatie brander', fr: 'Modulation brûleur', sv: 'Brännarmodulering', pl: 'Modulacja palnika',
    })],
  },
  // In percent, on its own base so that Insights logs it in percent. The ID names no part, since
  // the title may come to depend on the heat pump
  [PATHS.PRIMARY_CIRCUIT_SPEED]: {
    requireRole: 'type:heatpump',
    group: 'diagnostic',
    capabilities: [{
      capabilityName: 'measure_speed_number.primaryCircuit',
      propertyPath: 'value.value',
      capabilityOptions: {
        title: {
          en: 'Primary circuit speed',
          de: 'Drehzahl Primärkreis',
          nl: 'Toerental primair circuit',
          fr: 'Vitesse circuit primaire',
          sv: 'Varvtal primärkrets',
          pl: 'Prędkość obrotowa obiegu pierwotnego',
        },
        units: '%',
        decimals: 0,
        preventInsights: false,
        preventTag: true,
      },
    }],
  },
  [PATHS.FUEL_CELL_PHASE]: {
    capabilities: [{
      capabilityName: 'measure_fuelcell_phase',
      propertyPath: 'value.value',
      capabilityOptions: {
        title: {
          en: 'Fuel cell phase', de: 'Brennstoffzelle Phase', nl: 'Fase brandstofcel', fr: 'Phase pile à combustible', sv: 'Bränslecell fas', pl: 'Faza ogniwa paliwowego',
        },
      },
    }],
  },
  // Read by faultLog.js only (faults of a fuel cell, logbook entries for a Flow trigger)
  [PATHS.FUEL_CELL_ERRORS]: {
    capabilities: [],
  },
  [PATHS.LOGBOOK]: {
    capabilities: [],
  },
  // Every device gets these: values can stop updating on any device, and the maintenance actions
  // ("Refresh Viessmann features" and "Sort values" in the device's settings) are for everyone
  [PATHS.DEVICE_ERRORS]: {
    alwaysAdd: true,
    capabilities: [{
      capabilityName: 'alarm_problem',
      propertyPath: 'entries.value',
      computed: 'problem',
      capabilityOptions: {
        title: PROBLEM_TITLE,
        preventInsights: false,
        preventTag: false,
      },
    }, {
      capabilityName: 'button.refreshFeatures',
      propertyPath: 'entries.value',
      computed: 'action',
      capabilityOptions: {
        maintenanceAction: true,
        title: {
          en: 'Refresh Viessmann features',
          de: 'Viessmann-Funktionen neu einlesen',
          nl: 'Viessmann-functies opnieuw inlezen',
          fr: 'Relire les fonctions Viessmann',
          sv: 'Läs in Viessmann-funktioner igen',
          pl: 'Odśwież funkcje Viessmann',
        },
        desc: {
          en: 'The app looks for new datapoints now and then by itself. This does it right away: reads all datapoints of your heating '
            + 'system from Viessmann and adds values for any that are new, for example after an update or a new accessory. Nothing is '
            + 'removed. Uses one API call.',
          de: 'Die App sucht von selbst ab und zu nach neuen Datenpunkten. Dies tut es sofort: liest alle Datenpunkte deiner Heizung '
            + 'von Viessmann ein und ergänzt Werte für neu hinzugekommene, zum Beispiel nach einem Update oder einem neuen Zubehör. Es '
            + 'wird nichts entfernt. Verbraucht einen API-Aufruf.',
          nl: 'De app zoekt zelf af en toe naar nieuwe datapunten. Dit doet het meteen: leest alle datapunten van je verwarming bij '
            + 'Viessmann in en voegt waarden toe voor datapunten die nieuw zijn, bijvoorbeeld na een update of een nieuw accessoire. Er '
            + 'wordt niets verwijderd. Gebruikt één API-aanroep.',
          fr: 'L\'application cherche d\'elle-même de temps en temps de nouveaux points de données. Cette action le fait tout de suite '
            + ': elle relit chez Viessmann tous les points de données de votre chauffage et ajoute des valeurs pour ceux qui sont '
            + 'nouveaux, par exemple après une mise à jour ou un nouvel accessoire. Rien n\'est supprimé. Utilise un appel API.',
          sv: 'Appen letar själv efter nya datapunkter då och då. Det här gör det direkt: läser in alla värmesystemets datapunkter från '
            + 'Viessmann och lägger till värden för sådana som tillkommit, till exempel efter en uppdatering eller ett nytt tillbehör. '
            + 'Inget tas bort. Använder ett API-anrop.',
          pl: 'Aplikacja sama od czasu do czasu szuka nowych punktów danych. Ta czynność robi to od razu: odczytuje z Viessmann '
            + 'wszystkie punkty danych twojej instalacji grzewczej i dodaje wartości dla tych, które są nowe, na przykład po '
            + 'aktualizacji lub dodaniu nowego akcesorium. Nic nie jest usuwane. Zużywa jedno wywołanie API.',
        },
      },
    }, {
      // The order of a newly added device (capabilitySort.js, run by deviceMonitor.js)
      capabilityName: 'button.sortCapabilities',
      propertyPath: 'entries.value',
      computed: 'action',
      capabilityOptions: {
        maintenanceAction: true,
        title: {
          en: 'Sort values',
          de: 'Werte sortieren',
          nl: 'Waarden sorteren',
          fr: 'Trier les valeurs',
          sv: 'Sortera värden',
          pl: 'Sortuj wartości',
        },
        // A clear warning: the history of a removed value is kept by Homey as tests show, not as
        // Homey promises
        desc: {
          en: 'Puts the values in the order a newly added device has them, by removing each value that is out of place and adding it again '
            + 'with its settings and last value. Use with care: Homey does not promise to keep the history of a value that is removed; '
            + 'in tests, Insights history and Flows were kept. Afterwards, choose the tile\'s value again in the device\'s settings, '
            + 'and restart the Matter Bridge if you use it.',
          de: 'Ordnet die Werte wie bei einem neu hinzugefügten Gerät, indem jeder Wert an falscher Stelle entfernt und mit seinen Einstellungen '
            + 'und seinem letzten Wert wieder hinzugefügt wird. Mit Vorsicht verwenden: Homey sichert nicht zu, den Verlauf eines entfernten '
            + 'Werts zu behalten; in Tests blieben Insights-Verlauf und Flows erhalten. Wähle danach den Wert der Kachel in den '
            + 'Geräteeinstellungen erneut aus und starte die Matter Bridge neu, falls du sie nutzt.',
          nl: 'Zet de waarden in de volgorde van een nieuw toegevoegd apparaat door elke waarde die verkeerd staat te verwijderen en met haar '
            + 'instellingen en laatste waarde opnieuw toe te voegen. Gebruik dit voorzichtig: Homey belooft niet de geschiedenis van een '
            + 'verwijderde waarde te bewaren; in tests bleven de Insights-geschiedenis en Flows behouden. Kies daarna de waarde van de tegel '
            + 'opnieuw in de instellingen van het apparaat, en herstart de Matter Bridge als je die gebruikt.',
          fr: 'Range les valeurs dans l\'ordre d\'un appareil nouvellement ajouté, en supprimant puis en rajoutant chaque valeur mal placée '
            + 'avec ses réglages et sa dernière valeur. À utiliser avec précaution : Homey ne garantit pas de conserver l\'historique d\'une '
            + 'valeur supprimée ; lors des tests, l\'historique Insights et les Flows ont été conservés. Ensuite, choisissez à nouveau la '
            + 'valeur de la vignette dans les réglages de l\'appareil, et redémarrez Matter Bridge si vous l\'utilisez.',
          sv: 'Ordnar värdena som på en nyss tillagd enhet, genom att ta bort varje värde som står fel och lägga till det igen med sina '
            + 'inställningar och sitt senaste värde. Använd med försiktighet: Homey lovar inte att behålla historiken för ett värde som tas '
            + 'bort; i tester fanns Insights-historik och flöden kvar. Välj sedan rutans värde igen i enhetens inställningar, och starta om '
            + 'Matter Bridge om du använder den.',
          pl: 'Układa wartości w kolejności nowo dodanego urządzenia: każda wartość na złym miejscu jest usuwana i dodawana ponownie '
            + 'ze swoimi ustawieniami i ostatnią wartością. Używaj ostrożnie: Homey nie gwarantuje zachowania historii usuniętej wartości; '
            + 'w testach historia Insights i Flow zostały zachowane. Potem wybierz ponownie wartość kafelka w ustawieniach urządzenia '
            + 'i uruchom ponownie Matter Bridge, jeśli z niego korzystasz.',
        },
      },
    }],
  },
};

module.exports = { PATHS, FEATURES };
