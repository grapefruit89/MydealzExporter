# MyDealz Adblock (eigenständiges Modul)

Entfernt Werbe- und Tracking-Boxen auf mydealz. Bewusst **nicht** im
`content/`-Main-Code, damit es unverändert in eine künftige mydealz-Extension
übernommen werden kann.

## Einbinden

Als **erstes** Content-Script vor dem eigentlichen Bundle laden (eigener
Isolated-World-Global, kein Import nötig):

```json
"content_scripts": [{
  "matches": ["https://www.mydealz.de/*"],
  "js": ["adblock/adblock.js", "content/content.js"],
  "run_at": "document_idle"
}]
```

Das Modul startet sich selbst und scannt auch nach SPA-Navigation erneut
(MutationObserver, debounced).

## Reuse in einer anderen Extension

1. Ordner `adblock/` unverändert kopieren.
2. In `manifest.json` als Content-Script eintragen.
3. Optional vor dem Laden konfigurieren:

```js
window.MDE_ADBLOCK_CONFIG = {
  mode: 'hide',              // 'hide' | 'highlight'
  slotSelectors: ['[id^="native-ad-"]', '[id^="ad-"]', '[data-google-query-id]'],
  cardSelectors: ['.listLayout-box', '.slot', 'article'],
  labelRe: /^(anzeige|gesponsert|werbung|sponsored)$/i
};
```

Oder zur Laufzeit:

```js
MDEAdblock.config({ mode: 'highlight' });
MDEAdblock.reset();
MDEAdblock.refresh();
```

## API

| Methode | Wirkung |
|---|---|
| `MDEAdblock.init(opts?)` | Scan + Observer starten |
| `MDEAdblock.refresh()` | erneut scannen |
| `MDEAdblock.config(opts)` | Konfiguration ändern |
| `MDEAdblock.reset()` | Markierungen/Hide zurücknehmen |
| `MDEAdblock.count()` | Anzahl verarbeiteter Ads |
| `MDEAdblock.collect(root)` | nur erkennen, nichts ändern |

## Erkennung

- **Ad-Slots:** `[id^="native-ad-"]`, `[id^="ad-"]`, `[data-google-query-id]`
- **Label-Karten:** Elemente, deren Text exakt „Anzeige/Gesponsert/Werbung/
  Sponsored" ist → vom Label nach oben zur nächsten Karte
  (Priorität: `.listLayout-box` → `.slot` → `.thread--type-list` →
  `.thread--shadow` → `article` → `[data-id]`).

Damit wird die **ganze Karte** getroffen, nicht nur das Bild.

## Modi

- `hide` (Standard): `display:none !important`
- `highlight` (Diagnose): rotes Overlay `rgba(255,0,0,.4)` über die ganze Karte

## Grenzen

- Nur mydealz-Selektoren als Default; für andere Seiten `slotSelectors` /
  `cardSelectors` / `labelRe` überschreiben.
- Versteckt nur DOM-Boxen; Netzwerk-Tracking (DoubleClick, Criteo, …) muss
  zusätzlich per uBlock/DNS geblockt werden.
