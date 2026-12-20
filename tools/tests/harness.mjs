/**
 * tools/tests/harness.mjs
 * Minimaler VM-Test-Harness für MyDealzExporter (Zero-Dependency, Konzepttransfer
 * aus mydealz-Managergpt, nativ für die Zero-Build-Ladereihenfolge angepasst).
 *
 * Lädt die Content-Dateien in Manifest-Reihenfolge in einen isolierten vm-Kontext
 * (gemeinsamer Scope wie im Browser-Bundle) und gibt explizit exponierte
 * Funktionen/Konstanten zurück.
 */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * @param {string[]} relFiles  – Dateien relativ zum Repo-Root, in Ladereihenfolge
 * @param {Object} opts
 * @param {string[]} opts.expose
 * @param {Object}   opts.sandbox  – zusätzliche Globals/Mocks
 * @param {Function} opts.setup    – erhält den Sandbox-Kontext vor dem Eval
 */
export function loadBundle(relFiles, { expose = [], sandbox = {}, setup } = {}) {
  const ctx = {
    console,
    URL,
    URLSearchParams,
    setTimeout,
    clearTimeout,
    addEventListener: () => {},
    location: {
      origin: 'https://www.mydealz.de',
      hostname: 'www.mydealz.de',
      pathname: '/deals',
      search: '',
      href: 'https://www.mydealz.de/deals'
    },
    document: {
      readyState: 'loading',
      addEventListener: () => {},
      querySelectorAll: () => [],
      querySelector: () => null,
      getElementById: () => null,
      documentElement: {},
      body: {}
    },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    DOMParser: class {
      parseFromString() { return { querySelectorAll: () => [], body: {} }; }
    },
    ...sandbox
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  if (setup) setup(ctx);

  const code = relFiles
    .map(rel => fs.readFileSync(path.join(ROOT, rel), 'utf8'))
    .join('\n')
    + `\n;globalThis.__testExposed = { ${expose.join(', ')} };`;

  vm.createContext(ctx);
  vm.runInContext(code, ctx, { filename: relFiles.join(' + ') });
  return ctx.__testExposed;
}

/** Kleine Assert-Helfer ohne Testframeworks. */
export function makeAsserts() {
  let count = 0;
  function assert(cond, msg) {
    if (!cond) throw new Error('ASSERT FAILED: ' + msg);
    console.log('  ok: ' + msg);
    count++;
  }
  return { assert, count: () => count };
}
