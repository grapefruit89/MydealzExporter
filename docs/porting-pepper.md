---
status: active
type: guide
tags: [mydealzexporter, pepper, atolls, fork, porting]
summary: "Portierungsleitfaden für Forks: MyDealz AI Exporter auf eine andere Pepper-/Atolls-Domain umbauen."
---

# Fork-Guide: andere Pepper-/Atolls-Domains

Dieses Repository wird vom Maintainer **für `mydealz.de` gepflegt**. Die folgenden
Pepper-/Atolls-Domains nutzen laut Projekt-Recherche dieselbe Seiten-Engine und
GraphQL-Schnittstelle und wurden am 2026-09-11 im Umfeld von `mydealz-Managergpt`
live verifiziert (Details: dortige `docs/werkzeuge.md`):

| Land | Domain | Hinweis |
|---|---|---|
| Deutschland | `mydealz.de` | Referenz, aktiv gepflegt |
| Österreich | `preisjaeger.at` | gleiche Engine + `/graphql` verifiziert |
| UK | `hotukdeals.com` | lokalisierte Pfade, GBP |
| Frankreich | `dealabs.com` | lokalisierte Pfade (`/bons-plans`), EUR |
| Polen | `pepper.pl` | lokalisierte Pfade (`/nowe`), PLN |
| Niederlande | `nl.pepper.com` | lokalisierte Pfade (`/nieuw`), EUR |
| Spanien | `chollometro.com` | lokalisierte Pfade, EUR |
| Schweden | `pepperdeals.se` | lokalisierte Pfade, SEK |

Weitere Domains (z. B. Mexiko/USA) sind **nicht** verifiziert. Tote, umgeleitete oder
andersartige Seiten sollten nicht blind übernommen werden.

## Was ein Fork übernehmen kann

- Pepper-/Atolls-Engine: `article[id^="thread_"]`, `data-t`-Hooks, `data-vue3`-Payloads
- GraphQL unter `/graphql` mit `thread(threadId: { eq })`, Kommentar-/Reply-Filtern und Alias-Batches
- Detailseiten-State `document.getElementById('main').dataset.tD` → `threadId` (mit URL-Fallback)
- Retry/Backoff-/CSRF-Logik in `content/shared.js`
- UC1-/UC2-/UC3-Rahmen, Columnar-Export und Cockpit; die UI darf auf Deutsch bleiben

## Architektur: Core vs. Plugin

- `content/platforms/registry.js` ist der domainfreie Core: `register`, `get`, `current`,
  `listHosts`, Host-Normalisierung und Minimal-Fallback.
- `content/platforms/mydealz.js` ist das einzige aktiv gepflegte Profil.
- `content/shared.js` und die Consumer (`content/content.js`, `content/listing.js`) lesen
  Route, Parameter, Locale/Währung, CDN-Host und Dateinamen-Slug aus dem Profil.
- `ui/dashboard.js` liegt im Extension-Dokument (iframe) und erhält die Plattforminfo
  über `payload.platform` aus `collectExport()`.

## Was ein Fork anpassen muss

| Datei | Aktuelle mydealz-Annahme | Für Fork anpassen |
|---|---|---|
| `manifest.json` | Host-Permissions + Content-Script-Matches nur `www.mydealz.de` | Ziel-Domain eintragen, andere entfernen; Plugin-Datei in **beiden** `content_scripts`-Einträgen vor `content/shared.js` listen |
| `content/platforms/registry.js` | Plugin-Registry, kennt keine Domain | normalerweise unverändert lassen |
| `content/platforms/mydealz.js` | Referenz-Plugin `mydealz.de` | als Vorlage nach `content/platforms/<domain>.js` kopieren und Werte eintragen |
| `content/content.js` | nutzt Registry für Endpoint, Detail-ID-Regex, Preis, Dateiname | DOM-Fallback-Selektoren (`data-t`) und GraphQL-Felder live prüfen |
| `content/listing.js` | nutzt Registry für Listing-Routen, Gruppen-/Detail-Regex, AJAX-Parameter, CDN, Preise, Dateiname | lokalisierte Listing-Pfade, AJAX-Parameter und `data-vue3`-Struktur live prüfen |
| `content/shared.js` | gemeinsame Helfer (Retry, CSRF, Formatierung, Slug) | nur ändern, wenn die Engine selbst abweicht |
| `ui/dashboard.js` | Dateiname/Prompt-Tags/Kontext kommen aus `payload.platform` | ggf. hartkodierte Anzeige-/Formattexte prüfen |
| `tools/health-check.mjs` | Live-Checks gegen `mydealz.de` | Test-Thread/Domain des Forks anpassen |
| `tools/repo-map-check.mjs` | prüft Plugin-Ladereihenfolge und Modulbudgets | Gate laufen lassen; neue Plugin-Datei wird automatisch mitgeprüft |
| `README.md` | Kompatibilitätsliste | Ziel-Domain und Live-Befund aktualisieren |

## Plugin-Profil hinzufügen

Nach dem Live-Check eine eigene Datei anlegen, z. B. `content/platforms/example.js`:

```js
'use strict';
(() => {
  PlatformRegistry.register({
    host: 'example-pepper-domain.tld',
    id: 'example',
    label: 'example',
    displayName: 'Example',
    fileSlug: 'example',
    locale: 'fr-FR',          // Zahlen-/Datumsformat
    currency: 'EUR',          // Währung
    currencySymbol: '€',      // Anzeige
    slugReplacements: {},     // optional: lokale Transliteration für Dateinamen
    routes: {
      listing: ['^/bons-plans', '^/recherche'],  // Regex-Quellen für Listing-Erkennung
      group: '/(?:gruppe|group)/([^/]+)',
      detailId: '(?:deals|bons-plans)/[a-zA-Z0-9-]+-(\\d+)',
      visit: '/visit/',
      visitThreadPrefix: '/visit/threadmain/',   // Fallback; Live-Card-Link hat Vorrang
      dealPrefix: '/deals/',
      defaultTopic: 'deals'
    },
    params: {
      search: 'q',
      page: 'page',
      ajax: 'ajax',
      layout: 'layout',
      layoutValue: 'horizontal',
      reserved: ['ajax', 'layout', 'page']
    },
    endpoints: { graphql: '/graphql' },
    media: { staticOrigin: 'https://static.example-pepper-domain.tld' }
  });
})();
```

Die neue Datei muss in `manifest.json` in **beiden** Content-Script-Einträgen
(`content/content.js` und `content/listing.js`) nach `content/platforms/registry.js`
und vor `content/shared.js` stehen. `content/shared.js` bleibt direkt vor dem jeweiligen
Consumer; `node tools/repo-map-check.mjs` prüft diese Reihenfolge. Danach
`node tools/platform-check.mjs` um Erwartungen für die Domain ergänzen.

Unbekannte Hosts liefern bewusst nur einen Minimal-Fallback (Label/Slug aus dem Hostname,
leere Routen/Parameter/CDN) — kein fertiges Länderprofil.

## Schritt-für-Schritt-Checkliste

1. **Fork anlegen** und `manifest.json` auf die Ziel-Domain begrenzen; Plugin-Datei in
   beiden Content-Script-Einträgen vor `content/shared.js` eintragen.
2. **Listing prüfen (eingeloggt):** Enthält die Seite `article[id^="thread_"]` oder
   `data-vue3`-Payloads mit `ThreadMainListItemNormalizer.props.thread.threadId`? Funktionieren
   Widget, Deals und `+2 Seiten` mit den Profil-Parametern (`page`, `ajax`, `layout`)?
3. **GraphQL prüfen:** Request an `/graphql` mit `thread(threadId: { eq })` und
   Kommentar-/Reply-Feldern — HTTP 200 mit echten Daten? Batch-Größe (10er) und Pausen beibehalten.
4. **Detailseite prüfen:** Werden `threadId` und `data-t`-Metadaten erkannt? Funktionieren
   Kommentar-Export, Reply-Ausklappen (`moreReplies`) und KI-Export?
5. **CDN & Bilder prüfen:** Antwortet `media.staticOrigin` mit dem erwarteten Pfadschema?
6. **Preise/Filter prüfen:** Stimmen Währungsanzeige und Preisformat zur Locale?
7. **Gates:** `node tools/tests/run-tests.mjs && node tools/repo-map-check.mjs && node tools/health-check.mjs --offline`.
8. **Smoke-Test pro Domain:** Listing-Export (JSON/MD, +2 Seiten), Thread-Export (JSON/Cockpit),
   Preis-/Kommentar-Anzeige und Filter — nur manuell per Klick, kein unbeaufsichtigter Export.

## Bekannte Plattformunterschiede

- **Lokalisierte Pfade:** `/deals`, `/hot`, `/new` (DE/UK/SE), `/bons-plans` (FR), `/nowe` (PL),
  `/nieuw` (NL), `/hottest` (UK); `/`-Mix auf ES/FR/PL/NL.
- **Währungen:** EUR, GBP (UK), PLN (PL), SEK (SE) — nicht überall `€`.
- **Labels:** Avatar-/Datums-/Sortier-Texte sind lokalisiert; DOM-Fallbacks nicht blind übernehmen.
- **Live-Stand:** Die Verifikation ist vom 2026-09-11 und muss vor einem Fork gegen die
  aktuelle Seite wiederholt werden.
