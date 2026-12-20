---
status: active
type: instructions
tags: [mydealzexporter, chrome-extension, mv3, agents]
summary: "Verhaltensvertrag: MV3-Vanilla-Invarianten, Zero-Polyfill-Chromium-Baseline, Service-Worker-Regeln, Test- und Sicherheitsgates."
---

# MyDealz AI Exporter — Agenten-Vertrag

> 🚨 **Vor jeder Aufgabe:** diese Datei und [`map.md`](map.md) lesen, dann über die
> Task-to-File-Matrix die Zieldatei direkt ansteuern. Kein `grep -r`, kein Ratesuchen.

## 1. Harte Invarianten (nicht verhandelbar)

1. **Vanilla MV3, Zero-Build:** Nur `manifest.json` + handgeschriebenes HTML/CSS/JS.
   **Verboten:** Vite, Plasmo, Webpack, Babel, TypeScript, React/Vue/Svelte, `npm`-Pakete im
   Extension-Bundle, jedes neue Scaffold. Bestehender Code wird nicht „modernisiert".
   **Layout:** fünf Ordner — `content/` (Scraper inkl. `platforms/`-Plugins), `adblock/` (Werbe-/Tracking-Filter), `ui/` (Cockpit, Popup, Icons), `tools/` (Gates), `docs/` (Doku); `manifest.json` + `service-worker.js` in der Wurzel.
2. **Baseline Chromium 150+, Zero-Polyfill:** Native APIs genügen (`structuredClone`,
   `Promise.withResolvers`, `chrome.storage.session`, `Array.prototype.at`, `Set`-Methoden).
   Kein Transpiler, kein Polyfill, kein Legacy-Fallback.
3. **Service Worker, keine Background-Page:** `service-worker.js` (Wurzel) ist flüchtig.
   Zustand nur via `chrome.storage.session` (Payload) / `chrome.storage.local` (API-Key).
   Kein Verlass auf Modul-Globals über Events hinweg.
4. **Rollen strikt getrennt:** Content-Scripts scrapen und fetchen (`content/`). UI und alle
   KI-Aufrufe leben im Extension-Dokument (`ui/dashboard.js`, `ui/popup.html`), nie im Content-Script.
   Das In-Page-Dashboard ist ein `<dialog>` mit `iframe` auf `ui/dashboard.html`; der
   Content-Script-Teil besitzt nur Rahmen, Backdrop und Schließen-Logik.
5. **Eine Fetch-Route:** Jeder mydealz-Request läuft über `fetchWithRetry` im
   gemeinsamen `content/shared.js` (per Manifest nach `content/platforms/*.js` und vor
   `content.js`/`listing.js` geladen). Kein zweiter Retry-/Backoff-Mechanismus daneben.
6. **Datenquellen statt CSS-Klassen:** GraphQL `/graphql`, `data-vue3`-Payloads, `data-t`-Hooks.
   Styling-Klassen sind kein Vertrag und taugen nicht als Selektor.
7. **Keine neuen Hosts oder Permissions** ohne ausdrückliches Go; `manifest.json` ist die Liste.
8. **Drei Use-Cases, eingefroren:** Listing-Export (UC1), Deal-/Kommentar-Export (UC2) und Adblock/Tracking-Block (UC3, digitale Selbstverteidigung); Rest nur nach Auftrag (`docs/review_grok.md` §11). **Scope-Grenze:** Filter-/Manager-Funktionen gehören ins Schwesterprojekt `mydealz-Managergpt`; hier nur Export/Analyse/UC3.
9. **Tiefe Module, 15–40 KiB [anchor:deep-modules]:** Jede Content-/UI-JS-Datei liegt zwischen
   15 und 40 KiB (≈300–800 Zeilen) — Ausnahmen: `adblock/`, Bootstrap `content/shared.js` und
   Konfig-Plugins `content/platforms/*.js` (jeweils ≤ 40 KiB). Kleinere Shallow Modules kosten
   Tool-Call-Zersplitterung, größere den Kontext-Hop. Zero-Build erlaubt keine Imports — Helfer
   stehen einmal in `content/shared.js` (Manifest lädt Plattform-Plugins → shared → Consumer), nie in Duplikaten.
   Gate: `tools/repo-map-check.mjs` + `tools/platform-check.mjs`. Vorbild: John Ousterhout, *A Philosophy of Software Design*: tiefe Module, schmale Schnittstelle, viel Verhalten dahinter.

## 2. Sicherheits- und Rate-Limit-Gates

1. **Niemals eigenmächtig exportieren:** Kein Export, kein Button-Klick und keine GraphQL-Serie
   auf einem **eingeloggten** Konto ohne vorherige Rückfrage beim Nutzer. Auch nicht „nur zum Test".
2. **ToS-Disziplin:** 300–700 ms Pausen, max. 2 AJAX-Extraseiten, keine Cron-Loops,
   Export ausschließlich auf Nutzerklick. Keine Massen-Export-Features.
3. **Secrets:** KI-Key (Gemini/Groq/OpenAI) nur `chrome.storage.local`; nie in Logs, Dumps, Commits oder Chat.
4. **Keine Aktion auf fremden Sessions/Tabs** des Nutzers (kein Tab schließen/öffnen zum Testen).

## 3. Test, Lint, Verifikation

```bash
for f in content/*.js content/platforms/*.js service-worker.js ui/*.js adblock/adblock.js tools/*.mjs tools/tests/*.mjs; do node --check "$f" || exit 1; done
node -e "JSON.parse(require('fs').readFileSync('manifest.json','utf8')); JSON.parse(require('fs').readFileSync('adblock/rules.json','utf8'))"
node tools/tests/run-tests.mjs && node tools/repo-map-check.mjs && node tools/platform-check.mjs && node tools/health-check.mjs --offline  # Gates
npx --yes web-ext lint --source-dir .  # nur wenn web-ext verfügbar/gewollt
```

Manuell: `chrome://extensions` → Karte „Neu laden" → mydealz.de-Tab neu laden → Konsole fehlerfrei.
Kein `npm run dev`, kein npm-Testframework — der minimale Zero-Dep-VM-Harness `tools/tests/` bleibt ohne Abhängigkeiten.

## 4. Definition of Done

1. `node --check` grün, `manifest.json` + `adblock/rules.json` valides JSON, Unit-Tests + Modul-/Plattform-Gate grün.
2. Bei Verhaltensänderung: `version` in `manifest.json` nach `JJ.MM.TT` setzen (z. B. `26.12.20`) — einzige Quelle.
3. Nur die von der Aufgabe genannten Dateien geändert; Doku-Aufträge fassen **keinen** Quellcode an.
4. Doku-Fakten (GraphQL-Eigenheiten) gehören nach `docs/data_insights.md`, nicht in den Chat.
