/**
 * tools/tests/run-tests.mjs
 * Zero-Dependency-Test-Runner: führt alle *.test.mjs unter tools/tests/
 * sequenziell in Kindprozessen aus. Run: node tools/tests/run-tests.mjs
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const files = fs.readdirSync(TESTS_DIR).filter(f => f.endsWith('.test.mjs')).sort();

if (!files.length) {
  console.error('Keine Testdateien in ' + TESTS_DIR);
  process.exit(1);
}

let failed = 0;
const started = Date.now();
for (const file of files) {
  console.log('\n══ ' + file + ' ══');
  const res = spawnSync(process.execPath, [path.join(TESTS_DIR, file)], {
    stdio: 'inherit',
    timeout: 60_000
  });
  if (res.status !== 0) failed++;
}

const ms = Date.now() - started;
console.log('\n──────────────────────────────────────');
console.log(`${files.length} Suiten, ${failed} fehlgeschlagen (${ms} ms)`);
process.exit(failed ? 1 : 0);
