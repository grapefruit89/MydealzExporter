#!/usr/bin/env node
// tools/repo-map-check.mjs — Budget-Gate des Repository-Cockpits.
// Prüft fünf Invarianten:
//   1. Zeilenbudgets: AGENTS.md <= 70, map.md <= 100.
//   2. Modulgröße [anchor:deep-modules]: content/*.js und ui/*.js liegen
//      zwischen 15 und 40 KiB. Ausnahmen: content/shared.js ist der bewusst
//      schlanke gemeinsame Bootstrap (max. 40 KiB, keine Untergrenze);
//      content/platforms/*.js sind kleine Konfig-Plugins (nur max 40 KiB);
//      adblock/ ist eigenständig und unterliegt nicht dem Modul-Gate.
//   3. content/platforms/registry.js und alle Plattform-Plugins werden im
//      Manifest VOR content/shared.js geladen; shared.js direkt vor content.js
//      und listing.js (Zero-Build, gemeinsame isolated world).
//   4. adblock/rules.json ist valides JSON und wird als DNR-Ressource referenziert.
// Inhaltliche Korrektheit ist Review-Aufgabe, nicht Aufgabe dieses Gates.
// Aufruf: node tools/repo-map-check.mjs   (Exit 1 bei Verstoß)

import { existsSync, readFileSync, statSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUDGETS = [
  ['AGENTS.md', 70],
  ['map.md', 100],
];

// 15–40 KiB (1024er-Basis) — Dateigröße, nicht Zeilen, weil das die
// tatsächliche Kontext-/Tool-Call-Kosten bestimmt.
const MODULE_MIN = 15 * 1024;
const MODULE_MAX = 40 * 1024;
const MODULE_DIRS = ['content', 'ui'];
const SHARED_BOOTSTRAP = 'content/shared.js';
const PLATFORM_DIR = 'content/platforms';
const PLATFORM_REGISTRY = 'content/platforms/registry.js';

let failed = 0;

for (const [file, max] of BUDGETS) {
  const full = path.join(ROOT, file);
  if (!existsSync(full)) {
    console.error(`✗ FEHLT: ${file}`);
    failed++;
    continue;
  }
  const lines = readFileSync(full, 'utf8').replace(/\n$/, '').split('\n').length;
  if (lines > max) {
    console.error(`✗ BUDGET-OVERFLOW: ${file} hat ${lines} Zeilen (Limit: ${max}).`);
    failed++;
  } else {
    console.log(`✓ ${file}: ${lines}/${max} Zeilen`);
  }
}

for (const dir of MODULE_DIRS) {
  const abs = path.join(ROOT, dir);
  if (!existsSync(abs)) continue;
  for (const name of readdirSync(abs).filter(n => n.endsWith('.js')).sort()) {
    const rel = `${dir}/${name}`;
    const size = statSync(path.join(abs, name)).size;
    if (rel === SHARED_BOOTSTRAP) {
      if (size > MODULE_MAX) {
        console.error(`✗ MODULGRÖSSE: ${rel} hat ${(size / 1024).toFixed(1)} KiB ` +
          `(max ${MODULE_MAX / 1024} KiB für den gemeinsamen Bootstrap).`);
        failed++;
      } else {
        console.log(`✓ ${rel}: ${(size / 1024).toFixed(1)} KiB (gemeinsamer Bootstrap, ≤ 40)`);
      }
      continue;
    }
    if (size < MODULE_MIN || size > MODULE_MAX) {
      console.error(`✗ MODULGRÖSSE: ${rel} hat ${(size / 1024).toFixed(1)} KiB ` +
        `(Soll 15–40 KiB, [anchor:deep-modules]).`);
      failed++;
    } else {
      console.log(`✓ ${rel}: ${(size / 1024).toFixed(1)} KiB (15–40)`);
    }
  }
}

// Plattform-Plugins: Registry + mindestens ein Plugin, jeweils <= 40 KiB.
const platformAbs = path.join(ROOT, PLATFORM_DIR);
const platformFiles = existsSync(platformAbs)
  ? readdirSync(platformAbs).filter(n => n.endsWith('.js')).sort().map(n => `${PLATFORM_DIR}/${n}`)
  : [];
if (!platformFiles.includes(PLATFORM_REGISTRY)) {
  console.error(`✗ PLATTFORM: ${PLATFORM_REGISTRY} fehlt.`);
  failed++;
} else if (platformFiles.length < 2) {
  console.error('✗ PLATTFORM: mindestens ein Plattform-Plugin unter content/platforms/ fehlt.');
  failed++;
} else {
  console.log(`✓ ${PLATFORM_REGISTRY}: vorhanden`);
}
for (const rel of platformFiles) {
  if (rel === PLATFORM_REGISTRY) continue;
  const size = statSync(path.join(ROOT, rel)).size;
  if (size > MODULE_MAX) {
    console.error(`✗ MODULGRÖSSE: ${rel} hat ${(size / 1024).toFixed(1)} KiB ` +
      `(max ${MODULE_MAX / 1024} KiB für Plattform-Plugins).`);
    failed++;
  } else {
    console.log(`✓ ${rel}: ${(size / 1024).toFixed(1)} KiB (Plugin, ≤ 40, keine Untergrenze)`);
  }
}

// shared-bootstrap muss im Manifest vor content.js und listing.js stehen;
// Plattform-Registry + Plugins müssen vor shared.js geladen werden.
const manifestPath = path.join(ROOT, 'manifest.json');
const sharedPath = path.join(ROOT, SHARED_BOOTSTRAP);
let manifest = null;
try {
  manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
} catch (err) {
  console.error(`✗ MANIFEST: JSON ungültig: ${err.message}`);
  failed++;
}
if (!existsSync(sharedPath)) {
  console.error(`✗ SHARED-BOOTSTRAP: ${SHARED_BOOTSTRAP} fehlt.`);
  failed++;
}
if (manifest) {
  const entries = manifest.content_scripts || [];
  const consumers = ['content/content.js', 'content/listing.js'];
  for (const consumer of consumers) {
    const entry = entries.find(e => Array.isArray(e.js) && e.js.includes(consumer));
    if (!entry) {
      console.error(`✗ MANIFEST: Content-Script-Eintrag für ${consumer} fehlt.`);
      failed++;
      continue;
    }
    const si = entry.js.indexOf(SHARED_BOOTSTRAP);
    const ci = entry.js.indexOf(consumer);
    const ri = entry.js.indexOf(PLATFORM_REGISTRY);
    const missingPlugins = platformFiles.filter(f => !entry.js.includes(f));
    const pluginIndices = platformFiles
      .filter(f => f !== PLATFORM_REGISTRY)
      .map(f => ({ f, i: entry.js.indexOf(f) }));
    if (si < 0 || si !== ci - 1) {
      console.error(`✗ SHARED-BOOTSTRAP: ${SHARED_BOOTSTRAP} muss direkt vor ${consumer} geladen werden.`);
      failed++;
    } else if (ri < 0 || missingPlugins.length || pluginIndices.some(x => x.i < 0 || x.i <= ri || x.i >= si)) {
      console.error(`✗ PLATTFORM-PLUGIN: ${PLATFORM_REGISTRY} + alle content/platforms/*.js müssen vor ${SHARED_BOOTSTRAP} geladen werden (Registry zuerst).`);
      failed++;
    } else {
      console.log(`✓ shared-bootstrap: ${entry.js.slice(ri, ci + 1).join(' → ')}`);
    }
  }
}

// adblock/: Skript vorhanden, rules.json valide und im DNR-Block referenziert.
const adblockJs = path.join(ROOT, 'adblock/adblock.js');
const rulesPath = path.join(ROOT, 'adblock/rules.json');
if (!existsSync(adblockJs)) {
  console.error('✗ ADBLOCK: adblock/adblock.js fehlt.');
  failed++;
} else {
  console.log('✓ adblock/adblock.js vorhanden');
}
if (!existsSync(rulesPath)) {
  console.error('✗ ADBLOCK: adblock/rules.json fehlt.');
  failed++;
} else {
  try {
    const rules = JSON.parse(readFileSync(rulesPath, 'utf8'));
    if (!Array.isArray(rules) || rules.length === 0) {
      throw new Error('Regel-Array ist leer oder kein Array');
    }
    console.log(`✓ adblock/rules.json: ${rules.length} Regeln, JSON valide`);
  } catch (err) {
    console.error(`✗ ADBLOCK: adblock/rules.json ungültig: ${err.message}`);
    failed++;
  }
}
if (manifest) {
  const dnr = manifest.declarative_net_request?.rule_resources || [];
  if (!dnr.some(r => r.path === 'adblock/rules.json')) {
    console.error('✗ ADBLOCK: manifest.json referenziert adblock/rules.json nicht als DNR-Ressource.');
    failed++;
  }
}

if (failed > 0) {
  console.error(`\n❌ Cockpit-/Modul-Gate: ${failed} Problem(e).`);
  process.exit(1);
}

console.log('\n✓ Cockpit-/Modul-Gate grün.');
