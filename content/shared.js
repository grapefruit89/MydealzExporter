'use strict';
/* content/shared.js — gemeinsamer Bootstrap für content/content.js (UC2) und
   content/listing.js (UC1). Wird per manifest.json VOR beiden Content-Scripts
   geladen (gleiche isolated world, Zero-Build). Einzige Quelle für
   extractLinks, fetchWithRetry, getCsrf, downloadFile und commentScore.
   Gate: tools/repo-map-check.mjs prüft die Ladereihenfolge im Manifest. */

/* Link-Extraktion (UC1 + UC2): innerText verliert hrefs — hier werden sie
   gesammelt: dedupliziert, absolut, javascript:/Anker raus. mydealz-Cloaking
   aufheben: bei /visit/-Redirects steckt die echte Ziel-URL oft im title. */
function currentPlatform() {
  return PlatformRegistry.current();
}

function gqlEndpoint() {
  return currentPlatform()?.endpoints?.graphql || '/graphql';
}

function platformInfo() {
  const p = currentPlatform();
  return {
    host: p.host,
    id: p.id,
    label: p.label,
    displayName: p.displayName,
    fileSlug: p.fileSlug,
    locale: p.locale || null,
    currency: p.currency || null,
    currencySymbol: p.currencySymbol || '',
    slugReplacements: p.slugReplacements || {}
  };
}

function formatPrice(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  const p = currentPlatform();
  const formatted = n.toLocaleString(p.locale || undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
  return p.currencySymbol ? `${formatted} ${p.currencySymbol}` : formatted;
}

function slugify(value, maxLength = 35, fallback = '') {
  const map = currentPlatform().slugReplacements || {};
  let s = String(value || '').toLowerCase();
  for (const [from, to] of Object.entries(map)) s = s.split(from).join(String(to).toLowerCase());
  s = s.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  s = s.slice(0, maxLength).replace(/-+$/g, '');
  return s || fallback;
}

function extractLinks(html) {
  if (!html) return [];
  const tmp = new DOMParser().parseFromString(html, 'text/html').body;
  const out = [];
  const seen = new Set();
  for (const a of tmp.querySelectorAll('a[href]')) {
    const href = (a.getAttribute('href') || '').trim();
    if (!href || href.startsWith('#') || href.toLowerCase().startsWith('javascript:')) continue;
    let url = /^https?:\/\//i.test(href) ? href : new URL(href, location.origin).href;

    const visitPath = PlatformRegistry.current()?.routes?.visit;
    if (visitPath && url.includes(visitPath)) {
      const t = (a.getAttribute('title') || '').trim();
      const target = /^https?:\/\//i.test(t) ? t
        : (/^[\w.-]+\.[a-z]{2,}(\/|$|\?)/i.test(t) ? 'https://' + t : null);
      if (target) url = target;
    }

    if (seen.has(url)) continue;
    seen.add(url);
    out.push({ text: (a.textContent || '').trim().slice(0, 120) || null, url });
  }
  return out;
}

/* Fetch mit Retry/Backoff (UC1 + UC2) — die EINZIGE Fetch-Route.
   Standard: 800→1600 ms, 2 Extra-Versuche. Persistent (UC2-Thread-Export):
   adaptiv 10 s × 1,25^k, Retry-After schlägt Eigen-Backoff, Hard-Cap 5,
   sichtbarer Sekunden-Countdown. Force-Retry: FETCH_WAIT.skip = true. */
const RETRY_STATUS = new Set([408, 429, 500, 502, 503, 504]);
const RETRY_MAX_ATTEMPTS = 2;      // Standard: Extra-Versuche zusätzlich zum ersten
const RETRY_BASE_DELAY_MS = 800;
const PERSISTENT_ATTEMPTS = 5;     // Hard-Cap im persistenten Modus
const PERSISTENT_DELAY_SEC = 10;   // Startverzögerung im persistenten Modus
const PERSISTENT_FACTOR = 1.25;    // Wachstumsfaktor bei Folge-Limits

const FETCH_WAIT = { active: false, skip: false };

async function fetchWithRetry(url, options = {}, onProgress, expectJson = false, persistent = false) {
  const maxAttempts = persistent ? PERSISTENT_ATTEMPTS : 1 + RETRY_MAX_ATTEMPTS;
  const pathname = () => { try { return new URL(url, location.origin).pathname; } catch { return url; } };
  let lastErr = null;
  let lastRes = null;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0) {
      // Server-Hinweis schlägt Eigen-Backoff
      const retryAfter = parseInt(lastRes?.headers?.get('Retry-After') || '', 10);

      if (persistent) {
        // Adaptives Backoff mit sichtbarem Sekunden-Countdown
        let remaining = Math.max(retryAfter || 0, Math.round(PERSISTENT_DELAY_SEC * Math.pow(PERSISTENT_FACTOR, attempt - 1)));
        onProgress?.(`⚠️ Rate-Limit — Retry ${attempt}/${maxAttempts - 1}`);
        FETCH_WAIT.active = true;
        FETCH_WAIT.skip = false;
        try {
          while (remaining > 0 && !FETCH_WAIT.skip) {
            onProgress?.(`⏳ Retry in ${remaining}s (Klick = sofort)`);
            log.debug(`Retry ${attempt}/${maxAttempts} für ${pathname()}: noch ${remaining}s`);
            await new Promise(r => setTimeout(r, 1000));
            remaining--;
          }
        } finally {
          FETCH_WAIT.active = false;
        }
      } else {
        let delay = RETRY_BASE_DELAY_MS * Math.pow(2, attempt - 1);
        if (retryAfter > 0) delay = Math.max(delay, retryAfter * 1000);
        onProgress?.(`⏳ Retry in ${Math.round(delay / 1000)}s…`);
        log.debug(`Retry ${attempt}/${maxAttempts} für ${pathname()}`);
        await new Promise(r => setTimeout(r, delay));
      }
    }

    let res;
    try {
      res = await fetch(url, options);
    } catch (err) {
      lastErr = err;                       // Netzwerkfehler → Retry
      continue;
    }
    lastRes = res;

    if (res.ok) {
      if (expectJson) {
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (!ct.includes('json')) {
          // 200 + HTML = Throttle/Block — als transientes Problem behandeln
          lastErr = new Error('HTML statt JSON (Rate-Limit oder Block)');
          continue;
        }
      }
      return res;
    }

    if (RETRY_STATUS.has(res.status)) {
      lastErr = new Error(`HTTP ${res.status}`);
      continue;                            // weitere Versuche? for-Schleife entscheidet
    }
    // 403/404 → sofort werfen
    throw new Error(`HTTP ${res.status}`);
  }

  throw lastErr || new Error('Fetch fehlgeschlagen');
}

/* ── CSRF-Token (Meta-Tag mit Cookie-Fallback & Unquoting) ── */
function getCsrf() {
  const meta = document.querySelector('meta[name="csrf-token"]');
  if (meta?.content) return meta.content;
  const m = document.cookie.match(/xsrf_t=([^;]+)/);
  if (!m) return '';
  let val = decodeURIComponent(m[1]);
  if (val.startsWith('"') && val.endsWith('"')) val = val.slice(1, -1);
  return val;
}

/* ── Datei herunterladen (Blob) ── */
function downloadFile(content, filename, type) {
  const blob = new Blob([content], { type });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/* ── Gewichteter Community-Score (eine Formel für Export + Cockpit) ──
   Reihenfolge = Signalwert: „wertvoll“ und Diskussion schlagen reine Likes. */
function commentScore(c) {
  const r = c?.reactions || {};
  return (c?.isNoteworthy ? 4 : 0) + (c?.replyCount || 0) * 3 + (r.helpful || 0) * 3 + (r.like || 0) * 2 + (r.funny || 0);
}
