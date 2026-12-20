---
status: active
type: index
tags: [mydealzexporter, map, task-matrix, navigation]
summary: "Kanonische LLM-Map: Inventar, Task-to-File-Matrix und Live-Fakten für MyDealzExporter."
---

# MyDealzExporter — LLM-Map & Navigationsmatrix

> 🧭 **Für Agenten:** Zuerst [`AGENTS.md`](AGENTS.md) (Verhalten, Gates), dann hier die Zieldatei — ohne Suchbefehl.
> 📁 **Layout:** fünf Ordner — `content/` (Scraper), `adblock/` (Werbe-/Tracking-Filter, UC3),
> `ui/` (Cockpit, Popup, Icons), `tools/` (Gates), `docs/` (Doku). Wurzel: `manifest.json`, `service-worker.js`, Doku-Einstiege.

## 1. Verzeichnis-Inventar

| Pfad | Zweck |
| :--- | :--- |
| [`manifest.json`](manifest.json) | MV3-Manifest: Permissions, Content-Script-Matches, SW, Popup, Icons |
| [`service-worker.js`](service-worker.js) | Einziger SW (Wurzel): Export-Payload (`STORE_EXPORT`) in `chrome.storage.session`; kein Tab-Open (25 Z.) |
| [`content/platforms/registry.js`](content/platforms/registry.js) | Domainfreie Plugin-Registry (`register`/`get`/`current`/`listHosts`), Host-Normalisierung, Minimal-Fallback |
| [`content/platforms/mydealz.js`](content/platforms/mydealz.js) | Aktives Plattform-Plugin `mydealz.de`: Routen, Locale/Währung, Parameter, GraphQL-Endpoint, CDN, Slug |
| [`content/shared.js`](content/shared.js) | Gemeinsamer Bootstrap (Links, `fetchWithRetry`, `getCsrf`, `downloadFile`, `commentScore`, Preis-/Slug-Helfer), nach Plattform-Plugins vor `content.js`/`listing.js` |
| [`content/content.js`](content/content.js) | UC2: Kommentar-Walker (`isReply`/`parentId`/`level`), Autor*in-Updates, Widget |
| [`content/listing.js`](content/listing.js) | UC1: Listing-Widget, GQL-Chunking (10er), AJAX-+2-Seiten, Columnar-JSON, Markdown |
| [`adblock/adblock.js`](adblock/adblock.js) · [`rules.json`](adblock/rules.json) | UC3: Adblock/Tracking-Block (digitale Selbstverteidigung, DOM + `declarativeNetRequest`) |
| [`ui/popup.html`](ui/popup.html) | Popup: KI-API-Key (Gemini/Groq/OpenAI) setzen; Script `dashboard.js` (`initPopupSettings`), kein `popup.js` |
| [`ui/dashboard.html`](ui/dashboard.html) · [`ui/dashboard.js`](ui/dashboard.js) | Cockpit: Header, Deal-Scan, KI-Panel, 2×2-Export — einspaltig, max. 820 px, im In-Page-`<dialog>` (iframe) |
| [`ui/icon16.png`](ui/icon16.png) · [`icon48`](ui/icon48.png) · [`icon128`](ui/icon128.png) | Icon-Satz 16/48/128 px (Manifest, Action, Cockpit-Header) |
| [`docs/data_insights.md`](docs/data_insights.md) | GraphQL-Eigenheiten, Feld-Belege, Community-Techniken |
| [`docs/review_grok.md`](docs/review_grok.md) | Zielarchitektur, eingefrorene Use-Cases, externes Review |
| [`docs/AI-AGENTS-CLI.md`](docs/AI-AGENTS-CLI.md) | Entwickler-Workflow: Extension laden, DevTools-MCP, Systemprompt |
| [`docs/porting-pepper.md`](docs/porting-pepper.md) | Fork-Guide: weitere Pepper-/Atolls-Domains als Plugin ergänzen |
| [`README.md`](README.md) | Menscheneinstieg: Features, Architektur, Datenschutz, ToS |
| [`tools/repo-map-check.mjs`](tools/repo-map-check.mjs) | Budget-Gate Cockpit (AGENTS ≤ 70, map ≤ 100 Z., Module 15–40 KiB, Bootstrap) |
| [`tools/health-check.mjs`](tools/health-check.mjs) | Health-Check: Code-/Manifest-Gates, Script-Auflösung, GraphQL-/DOM-Drift (`--offline`) |
| [`tools/platform-check.mjs`](tools/platform-check.mjs) | Offline-Check: Registry, mydealz-Plugin, Fallback, Formatierer |
| [`tools/tests/run-tests.mjs`](tools/tests/run-tests.mjs) · [`harness.mjs`](tools/tests/harness.mjs) | Zero-Dependency-VM-Harness (Zero-Build-Ladereihenfolge) + Test-Runner (Konzepttransfer) |
| [`tools/tests/content-pure.test.mjs`](tools/tests/content-pure.test.mjs) | Regressionstests: Profil-Routen, `data-vue3`, Columnar/MD, Thread-State |
| [`tools/deal-schema-map.json`](tools/deal-schema-map.json) | Soll-Feldliste (16 Felder) für Drift-Checks |

## 2. Task-to-File-Matrix (1-Zeilen-Disziplin)

| Aufgabe / Symptom | Zuerst lesen | Nur falls nötig |
| :--- | :--- | :--- |
| **Listing-Export (Felder, JSON/MD, +2 Seiten)** | `content/listing.js` | `content/shared.js` (Links, `fetchWithRetry`) |
| **Deal-Metadaten (Titel, Preis, Autor, Beschreibung)** | `content/content.js` (`extractMetadata`, `GQL.fetchThread`) | DOM-`data-t`-Fallback |
| **Kommentar-Export, Pagination, Replies, hidden** | `content/content.js` | `docs/data_insights.md` §1 |
| **429/Backoff/`Retry-After`/HTML statt JSON** | `content/shared.js` (`fetchWithRetry`) | — |
| **`/visit/`-Redirect, Link-Dedupe, `links[]`** | `content/shared.js` (`extractLinks`) | — |
| **Autor*in-Badge, Ersteller-Updates, User-Index** | `content/content.js` (`annotateAuthors`) | `ui/dashboard.js` (`buildMarkdown`, `buildAIContext`) |
| **Cockpit-Rendering: Header, Deal-Scan, Export** | `ui/dashboard.js` (`renderMeta`, `renderStats`, `setupExport`) | `ui/dashboard.html` |
| **Cockpit-Layout, CSS-Variablen, einspaltiges Grid** | `ui/dashboard.html` | — |
| **KI-Prompts, Map-Reduce, Cloud-Provider (Groq/OpenAI/Gemini)** | `ui/dashboard.js` (`SYSTEM_PROMPT`, `PROMPTS`, `setupAI`, `runMapReduce`) | `docs/review_grok.md` §6 |
| **JSON/Markdown/Clipboard-Export** | `ui/dashboard.js` (`setupExport`, `buildMarkdown`) | — |
| **API-Key-Eingabe, Popup-UI** | `ui/popup.html` + `ui/dashboard.js` (`initPopupSettings`) | `ui/dashboard.js` (`callAI`-Key-Lookup) |
| **Payload-Übergabe Content → Cockpit** | `service-worker.js` | `manifest.json` (`web_accessible_resources`) |
| **Neue Seite/Route erlauben (Matches, Hosts)** | `manifest.json` | `AGENTS.md` §1.7 |
| **Weitere Pepper-/Atolls-Domain als Plugin** | `docs/porting-pepper.md` | `content/platforms/registry.js`, `content/platforms/mydealz.js`, `tools/platform-check.mjs` |
| **Widget-Position, In-Page-Modal (Dialog + iframe), Buttons** | `content/content.js` (`injectButton`, `openDashboardModal`) | `ui/dashboard.html` |
| **Antworten ausklappen (ausschließlich auf Klick)** | `content/content.js` (`expandAllReplies`, `#mde-expand-btn`) | — |
| **GraphQL-Schema-Frage, Feld fehlt** | `docs/data_insights.md` | `docs/review_grok.md` §1–2 |
| **Neues Feature bewerten / Scope-Grenze** | `docs/review_grok.md` §7, §11 | `docs/data_insights.md` |
| **Extension laden, DevTools-MCP, Systemprompt** | `docs/AI-AGENTS-CLI.md` | `README.md` §Installation |
| **Ordner-Layout, neue Datei einsortieren** | `AGENTS.md` §1.1 | `tools/repo-map-check.mjs` |
| **Werbung/Tracking blocken (UC3)** | `adblock/adblock.js` | `adblock/README.md` |
| **Cockpit-Budget verletzt** | `AGENTS.md`, `map.md` kürzen | `tools/repo-map-check.mjs` |

## 3. Live-Fakten & Invarianten (Single Source of Truth)

| Schlüssel | Wert |
| :--- | :--- |
| **Stack** | Manifest V3, Vanilla JS, kein Build, kein Framework (Chromium 150+) |
| **Version** | Schema `JJ.MM.TT` (z. B. `26.12.20`), einzige Quelle `manifest.json` |
| **Permissions** | `storage`, `clipboardWrite`, `declarativeNetRequest` |
| **Hosts** | `https://www.mydealz.de/*`, `https://generativelanguage.googleapis.com/*`, `https://api.groq.com/*`, `https://api.openai.com/*` |
| **Ordner** | `content/` (inkl. `platforms/`) · `adblock/` · `ui/` · `tools/` · `docs/` — sonst nichts (Wurzel nur Manifest, SW, Doku-Einstiege) |
| **Content-Script-Form** | `adblock/adblock.js` auf allen mydealz-Seiten; `content/platforms/*.js` → `content/shared.js` → `content.js` (Deal) bzw. `listing.js` (Listing) |
| **Modulgröße** | 15–40 KiB je Content-/UI-JS, `[anchor:deep-modules]` (Ousterhout); Ausnahmen `adblock/`, `content/shared.js`, `content/platforms/*.js` (≤ 40 KiB) |
| **Autor*in-Quelle** | `isAuthor` = `userId`-Match → Username-Match → DOM-Badge `Autor*in` (kein GQL-Feld) |
| **Payload-Transport** | `STORE_EXPORT` → `chrome.storage.session.pendingExport` → iframe liest via `GET_EXPORT_DATA` |
| **KI-Kette** | Groq (`gsk_` → `llama-3.3-70b-versatile`) / OpenAI (`sk-` → `gpt-4o-mini`) → Gemini (`AIza` → `gemini-2.5-flash`) → klarer Fehler; kein On-Device |
| **Cockpit-Sektionen** | Header · Deal-Scan (7 Kennzahlen) · KI-Panel (6 Prompts + Freitext) · Export 2×2 |
| **Bewusst entfernt** | Kommentar-Browser: Tabs, Sortierung, Suche, Link-/Autor-Listen, 2-Spalten-Split |
| **Budget-Gate** | `node tools/repo-map-check.mjs && node tools/platform-check.mjs && node tools/health-check.mjs --offline` |
| **Doku-Regel** | GraphQL-/Feld-Erkenntnisse nach `docs/data_insights.md`, nie nur in den Chat |
| **Doku-Frontmatter** | Jede `*.md` trägt `status`, `type`, `tags`, `summary` (Blueprint 02, 4 Felder) |
