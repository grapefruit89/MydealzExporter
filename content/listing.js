'use strict';
/* =========================================================
   listing.js  –  Deal-Karten-Exporter (Use Case 1)
   Listing-Seiten: /search*, /gruppe/*, /group/* (siehe isListingPage)

   Für jede Seite:
   1. Thread-IDs aus DOM-Artikeln lesen
   2. Optional +2 weitere Seiten via AJAX-Endpoint
      (?page=N&ajax=true&layout=horizontal → data-vue3-Payloads)
   3. Threads in 10er-Batches per GraphQL-Aliase holen (Chunking;
     30 Aliase sprengen Mydealz' Komplexitätslimit von 500 — 10 bleiben darunter)
   4. Wahlweise als JSON oder kompaktes Markdown exportieren

   GQL-Felder (alle live verifiziert):
     title, price, displayPrice, nextBestPrice, priceOff,
     priceDiscount, description (volles HTML), url, shareableLink,
     temperature, commentCount, isExpired, publishedAt, createdAt,
     user { username userId }, merchant { merchantId merchantName },
     mainImage { uid path }

   [anchor:fail-closed] Kein Download bei fehlerhaftem Abruf: Fehler brechen
   sichtbar ab, fehlende Threads werden als `error: 'nicht gefunden'` markiert
   statt stillschweigend weggelassen — Teilexporte sind als solche erkennbar.
   ========================================================= */
/* ── GQL-Felder (vollständig, live getestet) ── */
const THREAD_FIELDS = `
  title
  price
  displayPrice
  nextBestPrice
  priceOff
  priceDiscount
  description
  url
  shareableLink
  temperature
  commentCount
  isExpired
  publishedAt
  createdAt
  user { username userId }
  merchant { merchantId merchantName }
  mainImage { uid path }
  mainGroup { threadGroupId threadGroupName threadGroupUrlName }
  groupsPath { threadGroupId threadGroupName threadGroupUrlName }
  shipping { isFree price }
  updatedAt
  voucherCode
  temperatureLevel
  type
  selectedLocations { isNational }
`.trim();

/* ── Strukturierter Logger (MDE:Listing) ──
   Trennt Extension-Logs optisch vom Webseiten-Rauschen.
   Verhindert Falsch-Positiv-Fehler in chrome://extensions durch sauberes
   Formatting und getrennte Kanäle (GQL-Hinweise als debug statt rohem console.warn). */
const log = {
  _style: 'background:#2563eb;color:#fff;font-weight:700;padding:2px 6px;border-radius:4px;',
  info(msg, ...args) {
    console.info(`%cMDE:Listing%c ${msg}`, this._style, '', ...args);
  },
  debug(msg, ...args) {
    console.debug(`%cMDE:Listing%c ${msg}`, this._style, '', ...args);
  },
  gqlHints(errors) {
    if (!errors?.length) return;
    const details = errors.map(e => e.message || (typeof e === 'object' ? JSON.stringify(e) : String(e))).join(' | ');
    // Als debug loggen, damit Chromium Extension Manager keinen falschen RUNTIME ERROR in chrome://extensions auslöst
    console.debug(`%cMDE:Listing%c ℹ️ GQL-Hinweise (${errors.length}): ${details}`, this._style, '');
  },
  error(msg, err) {
    const detail = err?.stack || err?.message || String(err);
    console.error(`%cMDE:Listing%c ❌ ${msg}`, this._style, '', detail);
  }
};

/* ── HTML → Plaintext (für descriptionText) ── */
function htmlToText(html) {
  const tmp = new DOMParser().parseFromString(html || '', 'text/html').body;
  return tmp.innerText.replace(/\n{3,}/g, '\n\n').trim();
}

/* ── HTML → Markdown (für descriptionMarkdown im MD-Export) ──
   Kleiner Vanilla-Konverter für mydealz-Beschreibungen (Listen, Fett,
   Links, Blockquotes, Code). Bilder werden bewusst komplett verworfen.
   Kein DOMPurify — wir RENDEREN nicht, wir serialisieren nur in reinen
   Text (kein XSS-Risiko im MD-File). */
function htmlToMarkdown(html) {
  if (!html) return '';

  const tpl = new DOMParser().parseFromString(html, 'text/html').body;

  const BLOCK_TAGS = new Set(['P', 'DIV', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'MAIN', 'FIGURE', 'FIGCAPTION', 'DD', 'DT']);

  function hasBlockChild(el) {
    return [...el.children].some(c =>
      BLOCK_TAGS.has(c.tagName) || /^H[1-6]$/.test(c.tagName) ||
      ['UL', 'OL', 'TABLE', 'BLOCKQUOTE', 'PRE'].includes(c.tagName));
  }

  function inlineNodeMd(child) {
    if (child.nodeType === Node.TEXT_NODE) return child.textContent.replace(/\s+/g, ' ');
    if (child.nodeType !== Node.ELEMENT_NODE) return '';

    const tag = child.tagName;
    if (tag === 'SCRIPT' || tag === 'STYLE') return '';
    if (tag === 'BR') return '\n';
    if (tag === 'IMG') return '';   // Bilder komplett strippen (kein ![](…)-Markdown)

    let inner = '';
    for (const c of child.childNodes) inner += inlineNodeMd(c);
    inner = inner.replace(/[^\S\n]+/g, ' ').trim();
    if (!inner) return '';

    if (tag === 'STRONG' || tag === 'B')      return `**${inner}**`;
    if (tag === 'EM' || tag === 'I')          return `*${inner}*`;
    if (tag === 'S' || tag === 'DEL' || tag === 'STRIKE') return `~~${inner}~~`;
    if (tag === 'CODE')                       return `\`${inner}\``;
    if (tag === 'A') {
      const href = child.getAttribute('href') || '';
      return href && !href.startsWith('javascript:') ? `[${inner}](${href})` : inner;
    }
    return inner;   // SPAN, U, SMALL, …: nur Inhalt
  }

  function inlineText(node) {
    let out = '';
    for (const child of node.childNodes) out += inlineNodeMd(child);
    return out;
  }

  function listMd(list, depth) {
    const pad = '  '.repeat(depth);
    let out = '';
    let idx = 1;
    for (const li of list.children) {
      if (li.tagName !== 'LI') continue;
      const marker = list.tagName === 'OL' ? `${idx++}. ` : '- ';
      const clone = li.cloneNode(true);
      clone.querySelectorAll('ul, ol').forEach(n => n.remove());
      out += pad + marker + inlineText(clone).trim() + '\n';
      for (const sub of li.children) {
        if (sub.tagName === 'UL' || sub.tagName === 'OL') out += listMd(sub, depth + 1);
      }
    }
    return out;
  }

  function blockText(node, depth = 0) {
    let out = '';
    const pad = '  '.repeat(depth);

    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        if (child.textContent.trim()) out += pad + child.textContent.replace(/\s+/g, ' ').trim() + '\n\n';
        continue;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;

      const tag = child.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE') continue;

      if (/^H[1-6]$/.test(tag)) {
        out += `${'#'.repeat(+tag[1])} ${inlineText(child).trim()}\n\n`;
      } else if (tag === 'UL' || tag === 'OL') {
        out += listMd(child, depth) + '\n';
      } else if (tag === 'BLOCKQUOTE') {
        const inner = blockText(child, 0).trim();
        out += inner.split('\n').map(l => (l ? `> ${l}` : '>')).join('\n') + '\n\n';
      } else if (tag === 'PRE') {
        out += '```\n' + child.textContent.replace(/\n$/, '') + '\n```\n\n';
      } else if (tag === 'TABLE') {
        for (const tr of child.querySelectorAll('tr')) {
          const cells = [...tr.children].map(td => inlineText(td).trim().replace(/\|/g, '\\|'));
          if (cells.length) out += '| ' + cells.join(' | ') + ' |\n';
        }
        out += '\n';
      } else if (tag === 'HR') {
        out += '---\n\n';
      } else if (hasBlockChild(child)) {
        out += blockText(child, depth);
      } else {
        // Inline-Container (P, SPAN, A mit Bild, …) als ein Absatz
        const t = inlineNodeMd(child).replace(/[^\S\n]+/g, ' ').trim();
        if (t) out += pad + t + '\n\n';
      }
    }
    return out;
  }

  return blockText(tpl).replace(/\n{3,}/g, '\n\n').trim();
}

/* ── Bild-URL aufbauen ── */
function buildImageUrl(mainImage) {
  if (!mainImage?.uid || !mainImage?.path) return null;
  const origin = String(currentPlatform().media?.staticOrigin || '').replace(/\/$/, '');
  if (!origin) return null;
  const uidClean = String(mainImage.uid).replace(/\.raw$/, '');
  // Format: {staticOrigin}/{path}/{uidClean}/re/1024x1024/qt/60/{uidClean}.jpg
  return `${origin}/${mainImage.path}/${uidClean}/re/1024x1024/qt/60/${uidClean}.jpg`;
}

/* ── GQL Batch-Anfrage mit Chunking (10er-Batches per Alias) ── */
async function fetchThreadsBatch(ids, onProgress) {
  const CHUNK_SIZE = 10;
  const allDeals = [];
  const token = getCsrf();

  for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
    const chunk = ids.slice(i, i + CHUNK_SIZE);
    const chunkNum = Math.floor(i / CHUNK_SIZE) + 1;
    const totalChunks = Math.ceil(ids.length / CHUNK_SIZE);

    if (onProgress && totalChunks > 1) {
      onProgress(`⏳ Batch ${chunkNum}/${totalChunks}…`);
    }

    const aliases = chunk
      .map(id => `t${id}: thread(threadId: { eq: ${id} }) { ${THREAD_FIELDS} }`)
      .join('\n');

    const res = await fetchWithRetry(gqlEndpoint(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-TOKEN': token,
        'x-requested-with': 'XMLHttpRequest'
      },
      body: JSON.stringify({ query: `query { ${aliases} }` })
    }, onProgress, true);
    const json = await res.json();
    if (json.errors) log.gqlHints(json.errors);

    for (const id of chunk) {
      const d = json.data?.[`t${id}`];
      if (!d) {
        allDeals.push({ id, error: 'nicht gefunden' });
        continue;
      }

      // Discount % berechnen (falls GQL null liefert)
      let discountPct = d.priceDiscount;
      if (discountPct == null && d.nextBestPrice && d.price != null && d.nextBestPrice > d.price) {
        discountPct = Math.round((d.nextBestPrice - d.price) / d.nextBestPrice * 100);
      }

      allDeals.push({
        id,

        // Identifikation
        url:            d.url || `${location.origin}${currentPlatform().routes?.dealPrefix || '/'}${id}`,
        shareLink:      d.shareableLink || '',

        // Inhalt
        title:          d.title || '',
        description:    htmlToText(d.description),   // Plaintext
        descriptionHtml: d.description || '',         // Original-HTML
        links:          extractLinks(d.description), // Links in der Beschreibung

        // Preise
        price:          d.price ?? null,
        displayPrice:   d.displayPrice || null,       // "35,90€"
        originalPrice:  d.nextBestPrice ?? null,      // durchgestrichener Preis
        priceOff:       d.priceOff ?? null,           // Rabattbetrag (€)
        discountPct,                                  // Rabatt %

        // Meta
        temperature:    d.temperature ?? null,
        commentCount:   d.commentCount ?? null,
        isExpired:      d.isExpired ?? false,
        publishedAt:    d.publishedAt  ? new Date(d.publishedAt  * 1000).toISOString() : null,
        createdAt:      d.createdAt    ? new Date(d.createdAt    * 1000).toISOString() : null,

        // Akteure
        author:         d.user?.username   || null,
        authorId:       d.user?.userId     || null,
        merchant:       d.merchant?.merchantName || null,
        merchantId:     d.merchant?.merchantId  || null,

        // Kategorie (autoritativ — Übersichtsseite zeigt teils veraltete Kategorie)
        group:          d.mainGroup?.threadGroupName || null,
        groupId:        d.mainGroup?.threadGroupId   || null,
        groupUrlName:   d.mainGroup?.threadGroupUrlName || null,
        groupPath:      (d.groupsPath || []).map(g => g.threadGroupName).filter(Boolean),

        // Versand & Bearbeitung
        shipping:       d.shipping?.price ?? null,        // null = unbekannt, 0 = frei
        shippingFree:   d.shipping?.isFree === true,
        updatedAt:      d.updatedAt ? new Date(d.updatedAt * 1000).toISOString() : null,

        // Gutschein & Temperatur-Klassifizierung (Feldnamen via studio-amba-Schema bestätigt)
        voucherCode:    d.voucherCode || null,
        temperatureLevel: d.temperatureLevel || null,     // "Hot2", "SuperHot", …

        // Klassifizierung (Raw-Payload-Shape via saswave-Actor offen)
        type:           d.type || null,                   // "Deal" | "Voucher" | …
        isNational:     d.selectedLocations?.isNational ?? null,  // lokal vs. bundesweit

        // Bild
        imageUrl:       buildImageUrl(d.mainImage)
      });
    }

    // Höflichkeits-Pause zwischen Chunks gegen Rate Limits
    if (i + CHUNK_SIZE < ids.length) {
      await new Promise(r => setTimeout(r, 300));
    }
  }

  return allDeals;
}

/* ── Kurzzeit-Cache für wiederholten Export (JSON -> MD ohne Re-Fetch) ── */
let _cachedDeals = null;
let _cachedIdsKey = '';

async function getDealsWithCache(ids, onProgress) {
  const key = ids.join(',');
  if (_cachedDeals && _cachedIdsKey === key) {
    return _cachedDeals;
  }
  const deals = await fetchThreadsBatch(ids, onProgress);
  _cachedDeals = deals;
  _cachedIdsKey = key;
  return deals;
}

/* ── Thread-IDs aus DOM-Artikeln + data-vue3-Payloads ──
   Reihenfolge: sichtbare Artikel zuerst; data-vue3 fängt den Zustand vor/
   ohne Vue-Hydration ab (Live-HTML enthält teils nur die Vue3-Platzhalter). */
function getThreadIds() {
  const ids = [];
  const seen = new Set();
  const add = id => {
    const s = String(id || '');
    if (!/^\d+$/.test(s) || seen.has(s)) return;
    seen.add(s);
    ids.push(s);
  };
  for (const el of document.querySelectorAll('article[id^="thread_"]')) {
    add(el.id.replace('thread_', ''));
  }
  for (const el of document.querySelectorAll('[data-vue3]')) {
    try {
      const data = JSON.parse(el.getAttribute('data-vue3'));
      add(data?.props?.thread?.threadId);
    } catch { /* defektes Payload überspringen */ }
  }
  return ids;
}

/* ── Multi-Page: zusätzliche Seiten via AJAX-Endpoint ──
   Pepper-Listings liefern bei ?page=N&ajax=true&layout=horizontal ein
   JSON-Objekt { data: { content: "<html>" } }. Die Thread-Daten stecken
   dort in data-vue3-Attributen (props.thread) — genau wie im Initial-HTML.
   Bewusst knapp gedeckelt (2 Extraseiten + Pause), um Rate-Limits/Bans
   zu vermeiden. Die Deals selbst kommen weiterhin aus dem GQL-Batch
   (volles Feldset inkl. description) — hier werden nur IDs gesammelt. */
const MAX_EXTRA_PAGES = 2;
const EXTRA_PAGE_PAUSE_MS = 700;

/* ── Vue3-Thread-Payloads aus HTML parsen (IDs + outbound deal-Link) ──
   mydealz bettet die Thread-Daten in data-vue3-Attributen ein — dort steckt
   auch `link`/`linkHost` (der echte Händler-Link, serverseitig gecloakt). */
function parseVue3Threads(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const threads = new Map();
  const cardLinks = new Map();
  const linkPrefix = currentPlatform().routes?.visitThreadPrefix || '';

  for (const el of doc.querySelectorAll('[data-vue3]')) {
    try {
      const data = JSON.parse(el.getAttribute('data-vue3'));
      const t = data?.props?.thread;
      if (t?.threadId && /^\d+$/.test(String(t.threadId))) {
        const id = String(t.threadId);
        threads.set(id, { id, link: t.link || null, linkHost: t.linkHost || null });
      } else if (data?.props?.threadId && data?.props?.link) {
        const id = String(data.props.threadId);
        if (/^\d+$/.test(id)) cardLinks.set(id, String(data.props.link));
      }
    } catch { /* defektes Payload überspringen */ }
  }

  const out = [];
  for (const t of threads.values()) {
    let link = t.link;
    if (!link && cardLinks.has(t.id)) {
      const raw = cardLinks.get(t.id);
      link = /^https?:\/\//.test(raw)
        ? raw
        : (raw.startsWith('/') ? `${location.origin}${raw}` : null);
    }
    if (!link) link = `${location.origin}${linkPrefix}${t.id}`;
    out.push({ id: t.id, link, linkHost: t.linkHost || null });
  }
  return out;
}

/* Outbound-Links sammeln: initiale Seite (DOM) + alle AJAX-Extraseiten */
const _outboundIndex = new Map();   // threadId -> { link, linkHost }

function indexOutboundFromDom() {
  for (const t of parseVue3Threads(document.documentElement.outerHTML)) {
    _outboundIndex.set(t.id, { link: t.link, linkHost: t.linkHost });
  }
}

async function fetchExtraPageIds(pageNum, onProgress) {
  const params = currentPlatform().params || {};
  const sp = new URLSearchParams(window.location.search);
  if (params.ajax) sp.delete(params.ajax);
  if (params.layout) sp.delete(params.layout);
  if (params.page) sp.set(params.page, String(pageNum));
  if (params.ajax) sp.set(params.ajax, 'true');
  if (params.layout) sp.set(params.layout, params.layoutValue || 'horizontal');

  const res = await fetchWithRetry(window.location.pathname + '?' + sp.toString(), {
    headers: { 'x-requested-with': 'XMLHttpRequest' }
  }, onProgress, true);

  const text = await res.text();
  let html = text;
  if (text.trimStart().startsWith('{')) {
    try { html = JSON.parse(text)?.data?.content ?? ''; } catch { /* HTML-Fallback */ }
  }
  const threads = parseVue3Threads(html);
  for (const t of threads) {
    if (t.link) _outboundIndex.set(t.id, { link: t.link, linkHost: t.linkHost });
  }
  return threads.map(t => t.id);
}

/* Sichtbare Seite + max. MAX_EXTRA_PAGES Folgeseiten, dedupliziert. */
async function collectAllIds(onProgress) {
  const visible = getThreadIds();
  const all   = [...new Set(visible)];
  const sp    = new URLSearchParams(window.location.search);
  const pageParam = currentPlatform().params?.page || 'page';
  const pageFrom = parseInt(sp.get(pageParam) || '1', 10) || 1;
  let pageTo = pageFrom;

  for (let i = 1; i <= MAX_EXTRA_PAGES; i++) {
    onProgress?.(`⏳ Seite ${pageFrom + i}…`);
    const ids = await fetchExtraPageIds(pageFrom + i, onProgress);
    if (!ids.length) break;                      // Ende der Liste
    const before = all.length;
    for (const id of ids) if (!all.includes(id)) all.push(id);
    log.debug(`Extra-Seite ${pageFrom + i}: ${ids.length} IDs (${all.length - before} neu)`);
    pageTo = pageFrom + i;
    if (i < MAX_EXTRA_PAGES) await new Promise(r => setTimeout(r, EXTRA_PAGE_PAUSE_MS));
  }

  return { ids: all, pageFrom, pageTo };
}

/* ── Columnar-Tuple-Matrix für den Listing-JSON-Export ([SSOT]) ──
   Eine Zeile pro Deal, Spaltenvertrag genau einmal oben. Missing values werden
   als null-Platzhalter normalisiert (nie undefined); links = [[text, url], ...].
   Das Markdown bleibt auf dem Objektmodell (lesbare Ausgabe). */
const DEAL_COLUMNS = [
  'id', 'error', 'url', 'shareLink', 'title', 'description', 'descriptionHtml', 'links',
  'price', 'displayPrice', 'originalPrice', 'priceOff', 'discountPct', 'temperature',
  'commentCount', 'isExpired', 'publishedAt', 'createdAt', 'author', 'authorId',
  'merchant', 'merchantId', 'group', 'groupId', 'groupUrlName', 'groupPath',
  'shipping', 'shippingFree', 'updatedAt', 'voucherCode', 'temperatureLevel',
  'type', 'isNational', 'imageUrl', 'outboundLink', 'outboundHost'
];

const DEAL_COLUMN_GUIDE = {
  id: 'Thread-/Deal-ID',
  error: 'Fehlertext bei nicht gefundenem Deal, sonst null',
  url: 'Deal-URL',
  shareLink: 'Share-Link',
  title: 'Deal-Titel',
  description: 'Beschreibung als Plaintext',
  descriptionHtml: 'Beschreibung als HTML',
  links: 'Links der Beschreibung als [[text, url], ...]',
  price: 'Numerischer Preis (Plattformwährung)',
  displayPrice: 'Formatierter Preis',
  originalPrice: 'UVP/Vergleichspreis (Plattformwährung)',
  priceOff: 'Rabattbetrag (Plattformwährung)',
  discountPct: 'Rabatt in Prozent',
  temperature: 'Deal-Temperatur',
  commentCount: 'Kommentaranzahl',
  isExpired: 'true = abgelaufen',
  publishedAt: 'ISO-8601 oder null',
  createdAt: 'ISO-8601 oder null',
  author: 'Ersteller-Username',
  authorId: 'Ersteller-ID',
  merchant: 'Händler',
  merchantId: 'Händler-ID',
  group: 'Hauptgruppe',
  groupId: 'Gruppen-ID',
  groupUrlName: 'Gruppen-Slug',
  groupPath: 'Gruppenpfad als String-Array',
  shipping: 'Versandkosten in Euro (0 = kostenlos) oder null',
  shippingFree: 'true = Versand kostenlos',
  updatedAt: 'ISO-8601 oder null',
  voucherCode: 'Gutscheincode oder null',
  temperatureLevel: 'Temperaturstufe (Hot2, SuperHot, …)',
  type: 'Deal-Typ (Deal, Voucher, …)',
  isNational: 'true = bundesweit, false = lokal, null = unbekannt',
  imageUrl: 'Bild-URL oder null',
  outboundLink: 'Outbound-Händler-Link oder null',
  outboundHost: 'Outbound-Host oder null'
};

function serializeDealsColumnar(meta, deals) {
  const normalize = (col, d) => {
    if (col === 'links') return (d.links || []).map(l => [l.text ?? null, l.url ?? null]);
    if (col === 'groupPath') return Array.isArray(d.groupPath) ? d.groupPath : [];
    const v = d[col];
    return v === undefined ? null : v;
  };
  const rows = (deals || []).map(d => DEAL_COLUMNS.map(col => normalize(col, d)));
  rows.forEach((row, i) => {
    if (row.length !== DEAL_COLUMNS.length) {
      throw new Error(`Deal-Zeile ${i} hat ${row.length} statt ${DEAL_COLUMNS.length} Spalten`);
    }
  });
  const header = JSON.stringify({
    _meta: meta,
    _llm: {
      format: 'columnar-matrix [Deep Module]',
      anchors: ['[SSOT]', '[Deep Module]'],
      description: 'Token-optimierter Columnar-Listing-Export; eine Zeile pro Deal.',
      columns: DEAL_COLUMNS,
      column_guide: DEAL_COLUMN_GUIDE,
      null_semantics: 'null = Wert nicht vorhanden oder nicht anwendbar; links = [[text, url], ...]'
    }
  }, null, 2);
  return `${header.slice(0, -2)},\n  "deals": [\n    ${rows.map(r => JSON.stringify(r)).join(',\n    ')}\n  ]\n}`;
}

/* ── Kompaktes Markdown generieren ──
   Reines Metadaten-Template, ein Block je Deal: Titel als H2, feste
   Feldreihenfolge, jede Zeile nur wenn der Wert existiert, dann die
   bilderfreie Beschreibung und ein Trenner. */
function buildListMarkdown(exportObj) {
  const { _meta, deals } = exportObj;
  const platform = currentPlatform();
  const lines = [
    `# ${platform.displayName || platform.label} Export: ${_meta.query ? `Suche "${_meta.query}"` : 'Deals'}`,
    `- **Datum:** ${_meta.exportedAt}`,
    `- **Quelle:** ${_meta.source}`,
    `- **Gefundene Deals:** ${_meta.dealCount}`,
    '',
    '---',
    ''
  ];

  deals.forEach((d, idx) => {
    if (d.error) {
      lines.push(`## ${idx + 1}. Deal #${d.id} – Nicht gefunden`, '', '---', '');
      return;
    }

    lines.push(`## ${idx + 1}. ${d.title || `Deal #${d.id}`}`);

    if (d.id != null) lines.push(`- **Deal-ID:** ${d.id}`);

    // Preis: formatiert mit Locale/Währung aus dem Plattform-Profil
    const basePrice = d.displayPrice || (d.price != null ? formatPrice(d.price) : null);
    if (basePrice) {
      const uvp = d.originalPrice != null
        ? ` (UVP: ~~${formatPrice(d.originalPrice)}~~${d.discountPct != null ? ` · -${d.discountPct}%` : ''})`
        : '';
      lines.push(`- **Preis:** ${basePrice}${uvp}`);
    }

    if (d.merchant) lines.push(`- **Händler:** ${d.merchant}`);
    if (d.voucherCode) lines.push(`- **Gutscheincode:** ${d.voucherCode}`);

    if (d.shippingFree) lines.push('- **Versand:** Kostenlos');
    else if (d.shipping != null) lines.push(`- **Versand:** ${formatPrice(d.shipping)}`);

    if (d.temperature != null) {
      const level = d.temperatureLevel ? ` (${d.temperatureLevel})` : '';
      lines.push(`- **Temperatur:** 🔥 ${Math.round(d.temperature)}°${level}`);
    }

    if (d.group) lines.push(`- **Gruppe:** ${d.group}`);
    if (d.author) lines.push(`- **Ersteller:** @${d.author}`);
    lines.push(d.isExpired ? '- **Status:** ❌ Abgelaufen' : '- **Status:** ✅ Aktiv');
    lines.push(`- **Deal-Link:** ${d.url || `${location.origin}${platform.routes?.dealPrefix || '/'}${d.id}`}`);

    const merchantLink = d.outboundLink || d.shareLink;
    if (merchantLink) lines.push(`- **Händler-Link:** ${merchantLink}`);

    lines.push('', '### Beschreibung:');
    const body = (htmlToMarkdown(d.descriptionHtml) || d.description || '').trim();
    if (body) lines.push('', body);
    lines.push('', '---', '');
  });

  return lines.join('\n');
}

/* ── Floating-Widget (JSON + Markdown) via nativem Popover ──
   Optik, Typografie und Popover-Mechanik 1:1 aus content/content.js:
   Capsule-Buttons, Averta CY, 700er Gewicht, Top-Layer via Popover.
   `inset` + `top/left/bottom/right` sind Pflicht — sonst setzt die
   Popover-UA-Regel inset:0 und das Widget landet oben links. */
function createWidget() {
  const wrap = document.createElement('div');
  wrap.id = 'mde-listing-wrap';
  wrap.popover = 'manual';   // Top-Layer, damit z-index-Kriege der Seite wirkungslos sind
  Object.assign(wrap.style, {
    // 84px = 6px Luft über mydealz' "nach oben"-Button (#btn--moveToTop, 42+36px).
    position:'fixed',inset:'auto 24px 84px auto',bottom:'84px',right:'24px',
    top:'auto',left:'auto',zIndex:'2147483647',
    margin:'0',border:'none',padding:'0',background:'transparent',
    display:'flex',flexDirection:'column',alignItems:'flex-end',gap:'8px'
  });

  /* Mydealz-Button-Sprache: runde Kapseln, Averta-Typografie, 700er Gewicht. */
  const makeBtn = (bg, textColor) => {
    const b = document.createElement('button');
    Object.assign(b.style, {
      height:'36px',padding:'0 14px',background:bg,color:textColor,
      border:'none',borderRadius:'999px',fontSize:'12px',fontWeight:'700',
      fontFamily:'"Averta CY","Helvetica Neue",Helvetica,system-ui,sans-serif',
      letterSpacing:'.1px',boxShadow:'0 4px 16px rgba(15,23,42,.18)',
      cursor:'pointer',transition:'background .15s, transform .1s',
      whiteSpace:'nowrap',maxWidth:'min(340px,74vw)',overflow:'hidden',textOverflow:'ellipsis'
    });
    b.addEventListener('mousedown', () => { if (!b.disabled) b.style.transform = 'scale(.97)'; });
    b.addEventListener('mouseup',   () => { b.style.transform = ''; });
    return b;
  };

  const lbl = () => document.getElementById('mde-listing-label');

  const btnJson = makeBtn('#1d1f20', '#c5c7ca');
  btnJson.id = 'mde-list-json-btn';
  btnJson.title = 'Deals als JSON herunterladen';
  btnJson.innerHTML = '💾 <span id="mde-list-json-label">JSON</span>';
  btnJson.addEventListener('mouseenter', () => { if (!btnJson.disabled) btnJson.style.background = '#2a2d2f'; });
  btnJson.addEventListener('mouseleave', () => { if (!btnJson.disabled) btnJson.style.background = '#1d1f20'; });

  const btnMd = makeBtn('#1d1f20', '#c5c7ca');
  btnMd.id = 'mde-list-md-btn';
  btnMd.title = 'Deals als Markdown herunterladen';
  btnMd.innerHTML = '📄 <span id="mde-list-md-label">MD</span>';
  btnMd.addEventListener('mouseenter', () => { if (!btnMd.disabled) btnMd.style.background = '#2a2d2f'; });
  btnMd.addEventListener('mouseleave', () => { if (!btnMd.disabled) btnMd.style.background = '#1d1f20'; });

  const btnPages = makeBtn('#1d1f20', '#c5c7ca');
  btnPages.id = 'mde-list-pages-btn';
  btnPages.title = '2 weitere Seiten dazuladen (max. 2, vorsichtiger Modus)';
  btnPages.innerHTML = '➕ <span id="mde-list-pages-label">+2 Seiten</span>';
  let multiPage = false;
  btnPages.addEventListener('mouseenter', () => { if (!btnPages.disabled) btnPages.style.background = multiPage ? '#15803D' : '#2a2d2f'; });
  btnPages.addEventListener('mouseleave', () => { if (!btnPages.disabled) btnPages.style.background = multiPage ? '#16A34A' : '#1d1f20'; });
  btnPages.addEventListener('click', () => {
    multiPage = !multiPage;
    btnPages.style.background = multiPage ? '#16A34A' : '#1d1f20';
  });

  const btn = makeBtn('#16A34A', '#fff');
  btn.id = 'mde-listing-btn';
  btn.style.height = '48px';
  btn.style.padding = '0 22px';
  btn.style.fontSize = '14px';
  btn.style.boxShadow = '0 6px 22px rgba(22,163,74,.4)';
  btn.innerHTML = '📋 <span id="mde-listing-label">Deals exportieren</span>';
  btn.addEventListener('mouseenter', () => { if (!btn.disabled) btn.style.background = '#15803D'; });
  btn.addEventListener('mouseleave', () => { if (!btn.disabled) btn.style.background = '#16A34A'; });

  const setBusy = (busy) => {
    for (const b of [btn, btnJson, btnMd, btnPages]) {
      b.disabled = busy;
      b.style.opacity = busy ? '.6' : '1';
      b.style.cursor = busy ? 'progress' : 'pointer';
    }
  };

  const handleExport = async (format) => {
    setBusy(true);
    lbl().textContent = '📦 Deals…';

    try {
      let ids, pageFrom, pageTo;

      if (multiPage) {
        ({ ids, pageFrom, pageTo } = await collectAllIds(msg => { lbl().textContent = msg; }));
        if (!ids.length) {
          lbl().textContent = '⚠ Keine Deals';
          return;
        }
      } else {
        ids = getThreadIds();
        if (!ids.length) {
          lbl().textContent = '⚠ Keine Deals';
          return;
        }
        const p = new URLSearchParams(window.location.search).get(currentPlatform().params?.page || 'page');
        pageFrom = pageTo = parseInt(p || '1', 10) || 1;
      }

      const deals = await getDealsWithCache(ids, msg => { lbl().textContent = msg; });

      // Outbound-Links (echter Händler-Link) aus den Vue-Payloads einhängen
      indexOutboundFromDom();
      for (const deal of deals) {
        const ob = _outboundIndex.get(String(deal.id));
        if (ob) { deal.outboundLink = ob.link; deal.outboundHost = ob.linkHost; }
      }

      const platform = currentPlatform();
      const params = platform.params || {};
      const sp = new URLSearchParams(window.location.search);
      const query = (params.search ? sp.get(params.search) : null) || null;

      // Native Seitenfilter (Preis, Temperatur, Gruppe …) mitprotokollieren —
      // gelten automatisch auch für die AJAX-Extraseiten
      const filters = {};
      const reserved = new Set(params.reserved || []);
      for (const [k, v] of sp) {
        if (!reserved.has(k)) filters[k] = v;
      }

      const exportObj = {
        _meta: {
          exportedAt: new Date().toISOString(),
          source:     window.location.href,
          ...(query ? { query } : {}),
          ...(Object.keys(filters).length ? { filters } : {}),
          pageFrom,
          pageTo,
          dealCount:  deals.length
        },
        deals
      };

      /* Dateiname: <datum>_mydealz-<thema>[_p<von>-p<bis>]. Thema = Suchbegriff →
         Gruppe → Fallback "deals". clean() = lowercase kebab-case, Umlaute
         ausgeschrieben, auf 35 Zeichen gekappt — lesbar und dateisystemtauglich. */
      const today = new Date().toISOString().slice(0, 10);
      const groupPattern = platform.routes?.group;
      const groupMatch = groupPattern ? location.pathname.match(new RegExp(groupPattern)) : null;
      const defaultTopic = platform.routes?.defaultTopic || 'deals';
      const topic = query ? slugify(query, 35, defaultTopic)
        : groupMatch ? slugify(decodeURIComponent(groupMatch[1]), 35, defaultTopic)
        : defaultTopic;
      const pageSuffix = pageFrom === pageTo ? '' : `_p${pageFrom}-p${pageTo}`;
      const baseName = `${today}_${platform.fileSlug}-${topic}${pageSuffix}`;

      if (format === 'json') {
        const jsonString = serializeDealsColumnar(exportObj._meta, deals);
        downloadFile(jsonString, `${baseName}.json`, 'application/json;charset=utf-8');
      } else if (format === 'md') {
        const md = buildListMarkdown(exportObj);
        downloadFile(md, `${baseName}.md`, 'text/markdown;charset=utf-8');
      }

      lbl().textContent = `✅ ${deals.length} exportiert`;
    } catch (err) {
      log.error('Export fehlgeschlagen', err);

      // Sauber getrennte, benutzerfreundliche Fehlermeldungen für das UI
      let uiMsg = 'Fehler aufgetreten';
      if (err.message?.includes('HTTP 429')) uiMsg = 'Rate-Limit (429)';
      else if (err.message?.includes('HTTP 403')) uiMsg = 'Kein Zugriff (403)';
      else if (err.message?.includes('Failed to fetch') || err.message?.includes('NetworkError')) uiMsg = 'Netzwerk-Timeout';
      else if (err.message?.includes('XSRF') || err.message?.includes('CSRF')) uiMsg = 'CSRF-Fehler';
      else if (err.message) uiMsg = err.message.slice(0, 22);

      lbl().textContent = `❌ ${uiMsg}`;
    } finally {
      setBusy(false);
      setTimeout(() => {
        lbl().textContent = 'Deals exportieren';
      }, 3500);
    }
  };

  btnJson.addEventListener('click', () => handleExport('json'));
  btnMd.addEventListener('click',   () => handleExport('md'));
  btn.addEventListener('click',     () => handleExport('json'));   // Haupt-CTA: JSON als Default

  // Reihenfolge: Sekundäres oben, Haupt-CTA unten — direkt über mydealz' "nach oben".
  wrap.appendChild(btnJson);
  wrap.appendChild(btnMd);
  wrap.appendChild(btnPages);
  wrap.appendChild(btn);

  return wrap;
}

/* ── Ist das eine Listing-Seite? ──
   Option 2: nur Suche und Gruppen. Startseite, /deals*, /neu*, /beliebt*,
   /highlights*, /gutscheine* und alle Detailseiten bleiben ohne Widget. */
function isListingPage() {
  const p = window.location.pathname;
  const patterns = currentPlatform().routes?.listing || [];
  return patterns.some(src => {
    try { return new RegExp(src).test(p); } catch { return false; }
  });
}

/* ── Initialisierung (mit SPA-Support) ── */
function mount() {
  if (!isListingPage()) { unmount(); return; }
  if (document.getElementById('mde-listing-wrap')) return;
  const widget = createWidget();
  document.body.appendChild(widget);
  try { widget.showPopover(); } catch (_) {}
}

function unmount() {
  document.getElementById('mde-listing-wrap')?.remove();
}

// Erster Mount
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', mount);
} else {
  mount();
}

// SPA-Navigation beobachten (History API)
let _lastUrl = location.href;
new MutationObserver(() => {
  if (location.href !== _lastUrl) {
    _lastUrl = location.href;
    unmount();
    setTimeout(mount, 600); // kurz warten bis DOM aufgebaut
  }
}).observe(document.documentElement, { childList: true, subtree: true });
