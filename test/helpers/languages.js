'use strict';

// The app's languages. Every user-facing text is in each of them: locales/<language>.json
// (test/locales.test.js) and every translated text in the app's sources
// (test/translations.test.js). Sorted, for comparing with Object.keys(text).sort().
const APP_LANGUAGES = Object.freeze(['de', 'en', 'fr', 'nl', 'pl', 'sv']);

module.exports = { APP_LANGUAGES };
