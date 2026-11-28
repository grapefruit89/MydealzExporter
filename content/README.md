# Content Scripts — MyDealz AI Exporter

> **Zweck:** Browser-Extension Content-Scripts für mydealz.de (`manifest.json` Injection).

| Datei | Target-URLs | Aufgabe |
| :--- | :--- | :--- |
| [`content.js`](content.js) | `/deals/*`, `/gutscheine/*`, `/diskussion/*` | Einzel-Deal Scraper, GraphQL-Fetch & In-Page Dashboard Einbindung |
| [`listing.js`](listing.js) | `/search*`, `/gruppe/*`, `/group/*` | Deal-Listen Scraper & Batch-Export |
