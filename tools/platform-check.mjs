#!/usr/bin/env node
// tools/platform-check.mjs — Offline-Check der Plattform-Plugin-Schicht.
// Führt Registry + mydealz-Plugin + shared-Helfer in einem Node-vm-Kontext aus
// (kein Browser, kein Netz) und prüft Host-Normalisierung, Profilfelder,
// Fallback und gemeinsame Formatierer.
// Aufruf: node tools/platform-check.mjs   (Exit 1 bei Verstoß)

import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REGISTRY = 'content/platforms/registry.js';
const MYDEALZ = 'content/platforms/mydealz.js';
const SHARED = 'content/shared.js';

let failed = 0;
let passed = 0;

function check(cond, msg) {
  if (cond) {
    console.log(`  ok: ${msg}`);
    passed++;
  } else {
    console.error(`  FAIL: ${msg}`);
    failed++;
  }
}

function loadBundle(files, hostname, expose) {
  const code = files
    .map(rel => readFileSync(path.join(ROOT, rel), 'utf8'))
    .join('\n')
    + `\n;globalThis.__MDE = { ${expose.join(', ')} };`;
  const sandbox = { console, location: { hostname } };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  return sandbox.__MDE;
}

console.log('platform-check.mjs — Registry, mydealz-Plugin, Fallback');

// 1. Core allein: keine Domain bekannt, bis ein Plugin registriert.
{
  const { PlatformRegistry } = loadBundle([REGISTRY], 'www.mydealz.de', ['PlatformRegistry']);
  check(PlatformRegistry.current().isFallback === true, 'Core allein: mydealz.de ist ohne Plugin unbekannt');
  check(PlatformRegistry.get('www.mydealz.de') === null, 'Core allein: get() liefert null');
}

// 2. Registry + mydealz-Plugin + shared-Helfer.
{
  const { PlatformRegistry, formatPrice, slugify } = loadBundle(
    [REGISTRY, MYDEALZ, SHARED],
    'www.mydealz.de',
    ['PlatformRegistry', 'formatPrice', 'slugify']
  );

  const p = PlatformRegistry.get('www.mydealz.de');
  check(!!p && p.label === 'mydealz', 'mydealz-Plugin: Profil über www.mydealz.de auflösbar');
  check(PlatformRegistry.get('MYDEALZ.DE').fileSlug === 'mydealz', 'Host-Normalisierung (Großschreibung/ohne www.)');
  check(p.locale === 'de-DE' && p.currency === 'EUR' && p.currencySymbol === '€', 'Locale/Währung im Profil');
  check(p.routes.visit === '/visit/' && p.endpoints.graphql === '/graphql', 'Visit-Pfad und GraphQL-Endpoint im Profil');
  check(p.media.staticOrigin === 'https://static.mydealz.de', 'Static-CDN-Host im Profil');
  check(p.params.search === 'q' && p.params.ajax === 'ajax', 'Query-/AJAX-Parameter im Profil');
  check(new RegExp(p.routes.detailId).exec('/deals/test-deal-123')[1] === '123', 'Detail-ID-Regex im Profil');
  check(new RegExp(p.routes.group).exec('/gruppe/gaming')[1] === 'gaming', 'Gruppen-Route im Profil');
  check(p.routes.listing.every(src => new RegExp(src).test('/search') || new RegExp(src).test('/gruppe/x') || new RegExp(src).test('/group/x')), 'Listing-Routen im Profil');

  const cur = PlatformRegistry.current();
  check(cur.id === 'mydealz' && cur.isFallback === false, 'current() liefert mydealz-Plugin');
  check(formatPrice(35.9) === '35,90 €', 'shared formatPrice nutzt Locale/Währung des Profils');
  check(slugify('Äpfel & Öl', 35, 'deal') === 'aepfel-oel', 'shared slugify nutzt Profil-Transliteration');
  check(PlatformRegistry.listHosts().join(',') === 'mydealz.de', 'listHosts() kennt nur registrierte Plugins');
}

// 3. Unbekannter Host und fehlender Hostname → Minimal-Fallback.
{
  const { PlatformRegistry } = loadBundle([REGISTRY, MYDEALZ], 'www.example.com', ['PlatformRegistry']);
  const fb = PlatformRegistry.current();
  check(fb.isFallback === true, 'unbekannter Host → Minimal-Fallback');
  check(fb.label === 'example.com' && fb.fileSlug === 'example-com', 'Fallback leitet Label/Slug vom Host ab');
  check(fb.routes.listing.length === 0 && fb.routes.visit === '' && fb.media.staticOrigin === '', 'Fallback erfindet keine Plattformdaten');
  check(fb.currencySymbol === '' && fb.params.search === '', 'Fallback erfindet keine Währung/Parameter');
}

{
  const { PlatformRegistry } = loadBundle([REGISTRY, MYDEALZ], undefined, ['PlatformRegistry']);
  const noHost = PlatformRegistry.current();
  check(noHost.isFallback === true && noHost.label === 'site', 'fehlender Hostname → generischer Fallback');
}

console.log(`\n${passed} Checks bestanden, ${failed} fehlgeschlagen.`);
if (failed > 0) process.exit(1);
