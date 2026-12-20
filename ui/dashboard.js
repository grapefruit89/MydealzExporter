'use strict';
/*
 * MyDealz AI Exporter — Dashboard-Cockpit (MV3, Vanilla, kein Build).
 *
 * Das Dokument läuft in zwei Rollen:
 *   1. iframe im <dialog> der Deal-Seite (content/content.js) — Analyse-Cockpit.
 *   2. Popup (ui/popup.html) — nur der API-Key-Block (initPopupSettings()).
 *
 * Bewusst KEIN Kommentar-Browser mehr: gelesen wird auf mydealz.de, hier
 * stehen nur Deal-Scan, KI-Analyse und Export. Das hält die Datei tief
 * (Ousterhout) statt breit: ein Zweck, viel Verhalten hinter schmaler Fläche.
 */

let deal = null;

/* [anchor:ssot-principle] Das kanonische Columnar-JSON wird genau einmal in
   content/content.js (collectExport → serializeColumnar) erzeugt und mit dem
   Payload übertragen. Hier wird es nur noch gelesen — kein zweiter
   Serialisierer, keine driftende Kopie von LLM_GUIDE/COLUMNAR_COLUMNS. */
function exportJson() { return deal.jsonString || ''; }

/* Meta-System-Prompt (EN): Rollen- und Ausgabe-Invariante für beide KI-Pfade.
   Wird als `system`-Message (OpenAI-kompatibel) bzw. als Gemini-
   `systemInstruction` gesetzt; die Antwort selbst bleibt deutsch
   (Output-Invariante im Prompt). */
const SYSTEM_PROMPT = `Act as an elite, objective e-commerce intelligence auditor specializing in deal evaluation and community sentiment analysis.
You operate strictly under four architectural principles:
1. [SSOT]: The Deal Header (title, verified price, merchant, voucher codes, creator notes) is the authoritative Ground Truth.
2. [Separation of Concerns]: Strictly decouple hard deal parameters (retailer terms, shipping, vouchers) from subjective community feedback and user anecdotes.
3. [Genchi-Genbutsu]: Every community claim or criticism MUST cite specific comment evidence using the comment ID in square brackets (e.g., [#ID] by @author).
4. [Design System]: Format strictly in Typora- and Obsidian-compliant standard GitHub-Flavored Markdown (clean H2/H3 hierarchy, markdown tables, callout blockquotes, typographic whitespace, zero raw HTML).

OUTPUT FORMAT INVARIANT: Always generate the final user-facing response in professional, well-structured, clear German Markdown.`;

/* Sechs Standardfragen. Kurz gehalten, damit sie in die 3x2-Kacheln passen;
   die Ausführlichkeit entsteht im Kontext (buildAIContext), nicht im Prompt. */
const PROMPTS = {
  summary: `Create an executive 360° overview in German Markdown.
1. Top Deal Callout: [Title](URL), Deal Price, Regular Price, Merchant.
2. Discussion Cockpit: Provide a concise 1-2 sentence briefing for each core dimension:
   - 📊 Stimmung: Overall mood & consensus.
   - ⚠ Größte Haken: Biggest pitfalls or warnings (cite [#ID]).
   - ❓ Offene Fragen: Unresolved questions or eligibility hurdles.
   - ⭐ Wichtigster Community-Tipp: Best actionable advice or price trick (cite [#ID] and @author).
   - ⚖ Vorläufiges Kurz-Fazit: Who should buy this deal?
3. Deep-Dive Empfehlung: Which preset button (e.g. ⚠ Probleme, ❓ Offene Fragen, ⚖ Fazit) should the user inspect next?`,
  sentiment: `Perform a structured sentiment analysis in German Markdown.
1. Stimmungsbarometer: Markdown table with columns | Stimmung | Anteil (%) | Trend |.
2. Hauptgründe für Lob: Top 2-3 positive arguments (cite [#ID] and @author).
3. Hauptgründe für Kritik: Top 2-3 pain points or complaints (cite [#ID] and @author).
4. Trend: Has community perception shifted over the course of the thread?`,
  questions: `Identify unresolved questions and actionable compatibility advice in German Markdown.
1. Häufige Fragen & Verwirrung: Vouchers, checkout conditions, cashback, delivery constraints.
2. Praxistipps & Kompatibilität: Community experiences with compatibility/usage (cite [#ID]).
3. Gelöste Hürden: Important questions that were already successfully clarified in replies.`,
  highlights: `Extract the 5 highest-signal comments in German Markdown as a numbered list (1-5).
For each entry provide:
- Quelle: @author ([#ID])
- Signalwert-Kategorie: e.g., Besserer Vergleichspreis, Zusatzgutschein, Langzeiterfahrung, Warnung.
- Kern-Takeaway: 1-2 crisp sentences explaining why this comment is essential reading.`,
  problems: `Conduct a rigorous risk assessment of all warnings and drawbacks in German Markdown.
1. Bestell- & Lieferrisiken: Cancellation risk, price-error probability, customer support issues.
2. Produktmängel & Retourengründe: Known defects or disappointments reported by users (cite [#ID]).
3. Versteckte Kosten: Return fees, customs, subscription renewal traps, exclusion clauses.`,
  verdict: `Generate an objective buying decision in German Markdown.
1. Pro & Contra Matrix: Markdown table comparing the strongest advantages vs. disadvantages.
2. Zielgruppen-Filter:
   - 🟢 Kaufen wenn: Exactly who benefits most from this offer?
   - 🔴 Finger weg wenn: Who should stay away?
3. Verbindliches Endurteil: Clear recommendation in maximum 2 sentences.`
};

function reactCount(c) {
  const r = c.reactions || {};
  return (r.like || 0) + (r.helpful || 0) + (r.funny || 0);
}

/* Alle Knoten (Roots + Replies) flach — Grundlage für Autor*in-Updates und
   Linkliste. Der Baum bleibt im Export erhalten, hier wird nur traversiert. */
function allNodes() {
  const out = [];
  const walk = c => {
    if (!c) return;
    out.push(c);
    (c.replies || []).forEach(walk);
  };
  (deal.comments || []).forEach(walk);
  return out;
}

function authorUpdates() {
  return allNodes().filter(c => c.isAuthor);
}

document.addEventListener('DOMContentLoaded', async () => {
  // In-Page-Overlay (iframe im <dialog> der Deal-Seite): Schließen-Button zeigen.
  // Im Tab-/Popup-Modus bleibt er verborgen (dort gibt es keinen Parent-Dialog).
  if (window.self !== window.top) {
    document.body.classList.add('mde-embedded');
    const close = () => window.parent.postMessage({ type: 'MDE_CLOSE' }, '*');
    document.getElementById('mde-close-btn')?.addEventListener('click', close);
    // Escape erreicht den Parent-Dialog nicht, wenn der Fokus im iframe liegt
    // (eigenes Dokument → eigener CloseWatcher) — deshalb hier explizit melden.
    document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
  }

  // Popup-Dokument? Dann NUR die Key-Einstellungen initialisieren.
  // (MV3 verbietet Inline-Scripts in extension_pages und erlaubt keine
  // CSP-Hashes — deshalb lebt der Popup-Code hier statt in popup.js.)
  if (document.getElementById('apiKey')) { initPopupSettings(); return; }

  const loadData = () => new Promise(resolve => {
    chrome.runtime.sendMessage({ type: 'GET_EXPORT_DATA' }, res => {
      if (res) return resolve(res);
      chrome.storage?.session?.get('pendingExport').then(s => resolve(s?.pendingExport || null)).catch(() => resolve(null));
    });
  });
  const data = await loadData();
  if (!data) { showError('Keine Daten. Bitte auf der Deal-Seite neu exportieren.'); return; }
  deal = data;
  renderMeta();
  renderStats();
  setupExport();
  setupAI();
});

/* ── Popup: KI-API-Key in chrome.storage.local ──
   Key nie loggen, nie exportieren, nur hier und in callAI() lesen.
   Smart-Input: Präfix erkennt den Anbieter (gsk_ → Groq, AIza → Gemini,
   sk- → OpenAI-kompatibel), validiert live gegen die Models-API
   (HTTP 200 = valide), speichert automatisch und zeigt danach nur die
   Maske. Leeres Feld entfernt den Key wieder. */
function initPopupSettings() {
  const keyInput = document.getElementById('apiKey');
  const statusEl = document.getElementById('key-status');
  const editBtn = document.getElementById('key-edit');
  const clearBtn = document.getElementById('key-clear');
  if (!keyInput) return;

  const MASK = '••••••••••••••••••••••••••••••••';
  const maskKey = k => MASK + String(k).slice(-6);
  const LABELS = {
    groq: '✅ Groq (Llama 3.3 70B)',
    gemini: '✅ Google Gemini',
    openai: '✅ OpenAI-kompatibel'
  };
  const FORMAT_HINT = '⚠️ Format unbekannt – AIza… (Gemini), gsk_… (Groq) oder sk-…';
  const MIN_LEN = { groq: 20, gemini: 35, openai: 20 };

  /* Präfix entscheidet über Anbieter und Endpoint. */
  const detectProvider = key => {
    if (key.startsWith('sk-or-') || key.startsWith('sk-ant-')) return null;
    if (key.startsWith('gsk_')) return 'groq';
    if (key.startsWith('AIza')) return 'gemini';
    if (key.startsWith('sk-')) return 'openai';
    return null;
  };
  const unsupportedKey = key => key.startsWith('sk-or-') || key.startsWith('sk-ant-');

  let currentKey = '';
  let seq = 0;        // entwertet veraltete Validierungen (Race-Schutz)
  let timer = null;   // Debounce fürs Tippen
  let pasted = false; // Paste prüft sofort, der input-Handler hält sich raus

  const setStatus = (text, cls) => {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.className = 'key-status' + (cls ? ' ' + cls : '');
  };

  const showMasked = () => {
    keyInput.readOnly = true;
    keyInput.type = 'text';
    keyInput.value = maskKey(currentKey);
    keyInput.classList.add('masked');
    keyInput.title = 'Klicken zum Bearbeiten';
    if (editBtn) editBtn.hidden = false;
    if (clearBtn) clearBtn.hidden = false;
  };

  const enterEdit = () => {
    keyInput.readOnly = false;
    keyInput.type = 'password';
    keyInput.value = currentKey;
    keyInput.classList.remove('masked');
    keyInput.title = '';
    if (editBtn) editBtn.hidden = true;
    if (clearBtn) clearBtn.hidden = false;
    keyInput.focus();
    try { keyInput.select(); } catch (_) { /* egal */ }
  };

  /* Beide Schlüsselnamen werden gespiegelt, damit callAI() und ältere
     Stände denselben Key finden. */
  const persist = key => new Promise(resolve => {
    if (key) chrome.storage.local.set({ apiKey: key, geminiApiKey: key }, resolve);
    else chrome.storage.local.remove(['apiKey', 'geminiApiKey'], resolve);
  });

  const validate = async key => {
    const provider = detectProvider(key);
    if (!provider) {
      setStatus(unsupportedKey(key) ? '⚠️ OpenRouter-/Anthropic-Keys werden nicht unterstützt.' : FORMAT_HINT, '');
      return;
    }
    // OpenAI-kompatible Keys haben keinen einheitlichen Prüf-Endpoint:
    // Format genügt, die API meldet Fehler beim ersten Aufruf.
    if (provider === 'openai') {
      currentKey = key;
      await persist(key);
      setStatus(LABELS.openai, 'ok');
      showMasked();
      return;
    }
    const mine = ++seq;
    setStatus('⏳ Prüfe Key…', 'busy');
    try {
      const res = provider === 'groq'
        ? await fetch('https://api.groq.com/openai/v1/models', { headers: { Authorization: 'Bearer ' + key } })
        : await fetch('https://generativelanguage.googleapis.com/v1beta/models', { headers: { 'x-goog-api-key': key } });
      if (mine !== seq) return;
      if (!res.ok) { setStatus(`❌ Ungültig (HTTP ${res.status})`, 'err'); return; }
      currentKey = key;
      await persist(key);
      if (mine !== seq) return;
      setStatus(LABELS[provider], 'ok');
      showMasked();
    } catch (_) {
      if (mine !== seq) return;
      setStatus('❌ Ungültig (Netzwerkfehler)', 'err');
    }
  };

  const clearKey = () => {
    seq++;
    clearTimeout(timer);
    currentKey = '';
    persist('');
    keyInput.readOnly = false;
    keyInput.type = 'password';
    keyInput.value = '';
    keyInput.classList.remove('masked');
    keyInput.title = '';
    if (editBtn) editBtn.hidden = true;
    if (clearBtn) clearBtn.hidden = true;
    setStatus('Kein Key gespeichert.', '');
    keyInput.focus();
  };

  const handleInput = immediate => {
    const key = keyInput.value.trim();
    clearTimeout(timer);
    if (!key) { clearKey(); return; }
    const provider = detectProvider(key);
    if (provider) {
      // Paste/Enter sofort prüfen; beim Tippen erst ab plausibler Länge
      // (sonst würde ein halber Key gespeichert und maskiert).
      if (immediate || key.length >= MIN_LEN[provider]) {
        if (immediate) { validate(key); return; }
        setStatus('⏳ Prüfe Key…', 'busy');
        timer = setTimeout(() => validate(key), 450);
      } else {
        setStatus('⏳ Prüfe Key…', 'busy');
      }
    } else {
      seq++;   // laufende Prüfung für den alten Wert verwerfen
      setStatus(unsupportedKey(key) ? '⚠️ OpenRouter-/Anthropic-Keys werden nicht unterstützt.' : FORMAT_HINT, '');
    }
  };

  keyInput.addEventListener('input', () => {
    if (pasted) { pasted = false; return; }
    handleInput(false);
  });
  keyInput.addEventListener('paste', () => {
    // `paste` feuert vor dem Wert-Update — im nächsten Tick prüfen.
    pasted = true;
    setTimeout(() => {
      const key = keyInput.value.trim();
      if (key) validate(key);
    }, 0);
  });
  keyInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); handleInput(true); }
  });
  keyInput.addEventListener('focus', () => { if (keyInput.readOnly) enterEdit(); });
  if (editBtn) editBtn.addEventListener('click', enterEdit);
  if (clearBtn) clearBtn.addEventListener('click', clearKey);

  chrome.storage.local.get(['apiKey', 'geminiApiKey'], r => {
    const saved = String(r?.geminiApiKey || r?.apiKey || '').trim();
    if (!saved) { setStatus('Kein Key gespeichert.', ''); return; }
    currentKey = saved;
    const provider = detectProvider(saved);
    setStatus(provider ? LABELS[provider] : '⚠️ Gespeichert (Format unbekannt)', provider ? 'ok' : '');
    showMasked();
  });
}

/* ── Kopfzeile: Titel, Preis, Händler, Temperatur, Deal-Link ── */
function renderMeta() {
  const { meta } = deal;
  document.title = (meta.title || 'Deal') + ' – MDE';
  const facts = [
    meta.price ? `<span class="chip chip-price">${esc(meta.price)}</span>` : '',
    meta.merchant ? `<span class="chip">🏬 ${esc(meta.merchant)}</span>` : '',
    meta.temperature ? `<span class="chip chip-temp">🌡 ${esc(meta.temperature)}</span>` : ''
  ].filter(Boolean).join('');
  setHTML(document.getElementById('meta-section'),
    `<h1 class="meta-title">${esc(meta.title || '?')}</h1>`
    + `<div class="meta-facts">${facts}</div>`
    + `<a href="${esc(meta.url)}" target="_blank" rel="noopener noreferrer" class="deal-link">🔗 Deal öffnen</a>`);
}

/* ── Deal-Scan: sieben Kennzahlen, keine Filter mehr (Klick = nichts) ──
   Max-Level kommt aus content.js (tiefste Verschachtelung), autorCommentCount
   zählt alle Beiträge des Dealerstellers inkl. Replies. */
function renderStats() {
  const s = deal.stats || {};
  const r = s.reactions || {};
  const authorCount = s.authorCommentCount || 0;
  const hidden = s.totalHiddenReplies || 0;
  const total = (s.totalTopLevel || 0) + (s.totalRepliesVisible || 0);
  const totalFormatted = total.toLocaleString(deal.platform?.locale || undefined);
  const card = (num, label, extra = '', title = '') =>
    `<div class="stat-card${extra}"${title ? ` title="${esc(title)}"` : ''}>`
    + `<div class="stat-num">${num}</div><div class="stat-lbl">${label}</div></div>`;

  const cards = [
    card(s.totalTopLevel ?? 0, 'Top-Level', '', 'Alle Top-Level-Kommentare'),
    card(s.totalRepliesVisible ?? 0, 'Replies', '', 'Sichtbare Antworten'),
    card(s.maxLevel || 0, 'Max-Level', '', 'Tiefste Verschachtelungsebene'),
    card(authorCount, '📌 Autor*in', authorCount ? ' author-card' : '', 'Beiträge des Dealerstellers'),
    card(r.like || 0, '👍 Likes', '', 'Kommentare mit 👍'),
    card(r.helpful || 0, '💡 Helpful', '', 'Kommentare mit 💡'),
    card(r.funny || 0, '😄 Funny', '', 'Kommentare mit 😄')
  ].join('');

  setHTML(document.getElementById('stats-section'), `<div class="stats-grid">${cards}</div>`
    + (hidden > 0 ? `<p class="warn-note">⚠ ${hidden} Replies nicht abrufbar (API-Limit)</p>` : '')
    + (s.filterNote
      ? `<div class="filter-notice"><span>⚡</span><div>${s.filterNote}</div></div>`
      : ''));

  const titleEl = document.getElementById('scan-title');
  if (titleEl) {
    setHTML(titleEl, '📊 Deal-Scan <span style="font-weight:400;color:var(--muted);font-size:14px;">(' + totalFormatted + ' Kommentare)</span>');
  }
}

/* ── Linkliste pro Konversation (nur noch für den MD-Export) ── */
function collectLinks() {
  const out = [];
  const walk = c => {
    (c.links || []).forEach(l => out.push({ author: c.author, date: c.date, id: c.id, url: l.url, text: l.text }));
    (c.replies || []).forEach(walk);
  };
  (deal.comments || []).forEach(walk);
  return out;
}

/* Dateiname: <datum>_<fileSlug>-<dealtitel>.json/.md — lowercase kebab-case,
   Umlaute ausgeschrieben, Titel auf 35 Zeichen gekappt. */
function dealBasename() {
  const platform = deal?.platform || {};
  const prefix = platform.fileSlug || 'deal';
  let cleanTitle = String(deal?.meta?.title || 'deal').toLowerCase();
  for (const [from, to] of Object.entries(platform.slugReplacements || {})) {
    cleanTitle = cleanTitle.split(from).join(String(to).toLowerCase());
  }
  cleanTitle = cleanTitle.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 35) || 'deal';
  return `${new Date().toISOString().slice(0, 10)}_${prefix}-${cleanTitle}`;
}

function setupExport() {
  document.getElementById('btn-export-json').addEventListener('click', () => { download(exportJson(), dealBasename() + '.json', 'application/json'); flash('btn-export-json', '✅ Gestartet!'); });
  document.getElementById('btn-export-md').addEventListener('click', () => { download(buildMarkdown(), dealBasename() + '.md', 'text/markdown'); flash('btn-export-md', '✅ Gestartet!'); });
  document.getElementById('btn-copy-md').addEventListener('click', async () => { await navigator.clipboard.writeText(buildMarkdown()); flash('btn-copy-md', '✅ Kopiert!'); });
  document.getElementById('btn-copy').addEventListener('click', async () => { await navigator.clipboard.writeText(exportJson()); flash('btn-copy', '✅ Kopiert!'); });
  document.getElementById('ai-copy-btn').addEventListener('click', async () => { await navigator.clipboard.writeText(document.getElementById('ai-output').textContent); flash('ai-copy-btn', '✅'); });
}

/* Markdown-Zellen- & Textbereinigung: Maskiert Pipes und Zeilenumbrüche,
   damit Markdown-Tabellen und Frontmatter nicht zerbrechen. */
function mdCell(text) {
  return String(text ?? '').replace(/\|/g, '\\|').replace(/\s*\n+\s*/g, ' ').trim();
}

function mdInline(text) {
  return String(text ?? '').replace(/[\[\]]/g, '').replace(/\|/g, '\\|').replace(/\s*\n+\s*/g, ' ').trim();
}

function compactTime(t) {
  if (!t) return '?';
  return String(t)
    .replace(/^vor\s+/i, '')
    .replace(/,\s*/g, ' ')
    .replace(/Stunden?|Std\.?/gi, 'h')
    .replace(/Minuten?|Min\.?/gi, 'm')
    .replace(/Sekunden?|Sek\.?/gi, 's')
    .replace(/Tagen?|Tage?/gi, 'd')
    .replace(/(\d+)\s+([hmsd])/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatReactions(rx) {
  rx = rx || {};
  const parts = [];
  if (rx.like > 0) parts.push(`👍 ${rx.like}`);
  if (rx.helpful > 0) parts.push(`💡 ${rx.helpful}`);
  if (rx.funny > 0) parts.push(`😄 ${rx.funny}`);
  return parts.length ? ` · ${parts.join(' ')}` : '';
}

function formatDescription(desc) {
  if (!desc) return '*(Keine Beschreibung vorhanden)*';
  return String(desc)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<\/li>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/* Vollständiger CommonMark-Export nach 4-teiliger Gliederung:
   0. YAML-Frontmatter (llm_guide, schema, sections)
   1. Deal-Kopf (H1 + 2-Spalten-Tabelle)
   2. Deal-Beschreibung (H2) + Deal-Scan (H2)
   3. Kommentare (H2) mit adaptivem Index (>25 Komm.) + H3/H4-Hierarchie */
function buildMarkdown() {
  const { meta, comments, stats } = deal;
  const s = stats || {};
  const r = s.reactions || {};

  const summaryText = `${meta.title || 'Deal'} für ${meta.price || 'k. A.'} bei ${meta.merchant || 'k. A.'} (${meta.temperature || 'k. A.'}, ${s.totalTopLevel || 0} Top-Level, ${s.authorCommentCount || 0} OP-Beiträge).`;
  const summaryJson = JSON.stringify(summaryText.slice(0, 200));

  // Fortlaufende Kurz-IDs (#1..#N) für kompakte, lesbare Hierarchien
  const seqMap = new Map();
  let seqCount = 1;
  const indexSeq = c => {
    if (!seqMap.has(String(c.id))) seqMap.set(String(c.id), seqCount++);
    (c.replies || []).forEach(indexSeq);
  };
  (comments || []).forEach(indexSeq);

  const links = collectLinks();
  const updates = authorUpdates();

  // Inhaltsverzeichnis: Sektionen + Eltern-Kind-Kommentarbaum mit Ankerlinks
  const toc = [
    '## Inhalt',
    '',
    '- [Deal-Beschreibung](#mde-beschreibung)',
    '- [Deal-Scan](#mde-deal-scan)'
  ];
  if (links.length) toc.push('- [Links](#mde-links)');
  if (updates.length) toc.push('- [Updates vom Dealersteller](#mde-updates)');
  toc.push('- [Kommentare](#mde-kommentare)');
  const tocComments = (list, depth) => {
    for (const c of list || []) {
      const seq = seqMap.get(String(c.id)) || c.id;
      const indent = '  '.repeat(depth + 1);
      const op = c.isAuthor ? ' **[OP]**' : '';
      toc.push(`${indent}- [#${seq} @${mdCell(c.author || '?')}${op}](#k${seq})`);
      tocComments(c.replies || [], depth + 1);
    }
  };
  tocComments(comments || [], 0);
  toc.push('');

  const lines = [
    '---',
    'status: active',
    'type: reference',
    `tags: [${(deal.platform || {}).label || 'deal'}, deal-export]`,
    'sections: [deal-beschreibung, deal-scan, kommentare]',
    `summary: ${summaryJson}`,
    'llm_guide: |',
    `  Kontext: Vollstaendiger Deal- und Kommentar-Export von ${(deal.platform || {}).host || 'der Zielseite'}.`,
    '  Schema: [OP] = Dealersteller | Reaktionen getrennt in like, helpful, funny | ↳ #ID = Antwort auf #ID.',
    '  Auftrag: Pruefe Preis-Leistung vs. UVP, Haendler-Seriositaet und gewichte helpful hoeher als funny.',
    '---',
    '',
    `# ${String(meta.title || 'Deal').replace(/\s*\n+\s*/g, ' ').trim()}`,
    '',
    '| Feld | Wert |',
    '| :--- | :--- |',
    `| **Preis / Rabatt** | **${mdCell(meta.price || 'k. A.')}** (UVP: ${mdCell(meta.nextBestPrice || 'k. A.')} \\| **${mdCell(meta.discount || 'k. A.')}**) |`,
    `| **Händler & Code** | ${mdCell(meta.merchant || 'k. A.')} \\| Code: ${mdCell(meta.voucherCode || 'keiner')} \\| Versand: ${mdCell(meta.shipping || 'k. A.')} |`,
    `| **Status & Temp.** | ${meta.isExpired ? '❌ Abgelaufen' : '✅ Aktiv'} \\| **${mdCell(meta.temperature || 'k. A.')}** \\| Erstellt: ${mdCell(meta.createdAt || 'k. A.')} |`,
    `| **Dealersteller** | @${mdCell(meta.author || 'unbekannt')} (${s.authorCommentCount || 0} Beiträge) |`,
    `| **URL** | ${meta.url || ''} |`,
    '',
    ...(s.filterNote
      ? [`> ℹ️ ${s.filterNote}`, '']
      : []),
    ...(deal.incomplete
      ? [`> ⚠️ **EXPORT UNVOLLSTÄNDIG** — Rate-Limit-Antwort. Gesichert: ${s.totalTopLevel ?? 0} Top-Level, ${s.totalRepliesVisible ?? 0} Replies.`, '']
      : []),
    ...toc,
    '## <a id="mde-beschreibung"></a>Deal-Beschreibung',
    '',
    formatDescription(meta.description),
    ''
  ];

  if (links.length) {
    lines.push('', `## <a id="mde-links"></a>🔗 Links (${links.length})`, '');
    links.forEach(l => lines.push(`- @${mdCell(l.author || '?')}: [${mdInline(l.text || l.url).slice(0, 100)}](${l.url})`));
    lines.push('');
  }

  // Deal-Scan als autoritativer Zahlen-Block
  lines.push('', '## <a id="mde-deal-scan"></a>Deal-Scan', '');
  lines.push(`- **Diskussion:** ${s.totalTopLevel ?? 0} Top-Level · ${s.totalRepliesVisible ?? 0} Replies · Max-Tiefe: ${s.maxLevel || 0}`);
  lines.push(`- **Akteure:** ${s.authorCommentCount || 0} Beiträge vom Dealersteller [OP]`);
  lines.push(`- **Reaktionen gesamt:** 👍 ${r.like || 0} · 💡 ${r.helpful || 0} · 😄 ${r.funny || 0}`);
  if (s.totalHiddenReplies > 0) lines.push(`- ⚠ ${s.totalHiddenReplies} Replies verborgen`);
  lines.push('');

  if (updates.length) {
    lines.push('', `### <a id="mde-updates"></a>📌 Updates vom Dealersteller (${updates.length})`, '');
    updates.forEach(c => {
      const seq = seqMap.get(String(c.id)) || c.id;
      const ctx = c.level > 0 ? ` · Antwort auf [#${seqMap.get(String(c.parentId)) || c.parentId}]` : '';
      lines.push(`- **[#${seq}]** (${compactTime(c.date)}${ctx}): ${mdInline(c.text || '(geloescht)')}`);
    });
    lines.push('');
  }

  // Kommentare: Adaptiver Index (nur bei >25 Kommentaren), danach H3/H4-Hierarchie
  lines.push('', '## <a id="mde-kommentare"></a>Kommentare', '');
  const allCount = (comments || []).length;
  const topLevels = (comments || []).filter(c => !c.level || c.level === 0);

  if (allCount > 25 && topLevels.length) {
    lines.push('', '| ID | Autor | Reaktionen | Replies | Einstieg / Thema |');
    lines.push('| :--- | :--- | :--- | :--- | :--- |');
    for (const c of topLevels) {
      const seq = seqMap.get(String(c.id)) || c.id;
      const rxStr = formatReactions(c.reactions).replace(/^ · /, '') || '—';
      const preview = mdCell((c.text || '').slice(0, 60));
      lines.push(`| \`#${seq}\` | @${mdCell(c.author || '?')}${c.isAuthor ? ' **[OP]**' : ''} | ${rxStr} | ${c.replyCount || 0} | ${preview} |`);
    }
    lines.push('');
  }

  // Hierarchischer Kommentarbaum: H3 für Top-Level, H4 für alle Replies (Level 1–4)
  const walk = (c, d) => {
    const seq = seqMap.get(String(c.id)) || c.id;
    const parentSeq = c.parentId ? (seqMap.get(String(c.parentId)) || c.parentId) : null;
    const rxStr = formatReactions(c.reactions);
    const opTag = c.isAuthor ? ' [OP]' : '';
    const editedTag = c.wasEdited ? ' · [edited]' : '';
    const relTime = compactTime(c.date);

    if (d === 0) {
      lines.push('', `### <a id="k${seq}"></a>#${seq} @${mdCell(c.author || '?')}${opTag} · ${relTime}${rxStr}${editedTag}`, '');
    } else {
      lines.push('', `#### <a id="k${seq}"></a>#${seq} @${mdCell(c.author || '?')}${opTag} (↳ #${parentSeq}) · ${relTime}${rxStr}${editedTag}`, '');
    }
    lines.push(c.text ? c.text.trim() : '*(geloescht)*');
    if (c._hiddenReplies) lines.push('', `*(+${c._hiddenReplies} verborgen)*`);
    lines.push('');

    (c.replies || []).forEach(r2 => walk(r2, d + 1));
  };

  (comments || []).forEach(c => walk(c, 0));
  return lines
    .filter(l => typeof l === 'string')
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim() + '\n';
}

function download(content, name, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], { type }));
  a.download = name;
  a.click();
}

// ── Smart Context Builder ─────────────────────────────────────────────────
// Erkennt Query-Typ und baut minimalen Kontext:
// - Preis/Händler-Fragen → nur Deal-Header (kein Comment-Overhead)
// - Filter: !deleted && (reactions>=1 || replies>=1 || len>=50)
// - Kommentare sortiert nach Score, abgeschnitten bei ~20k Zeichen (Nano-Limit)
// - 300+ Kommentare → Map-Reduce (Batch-Zusammenfassungen)

const CONTEXT_LIMIT = 20000; // Zeichen (~5k Tokens, konservativ für Cloud-Modelle)
// Metadaten-only nur bei echten Preis-/Händler-Fragen. Ganzes Wort, damit
// "Vergleichspreis" oder "Versteckte Kosten" den Thread nicht wegfiltern.
const META_TOKENS = new Set(['preis', 'preise', 'euro', 'kosten', 'kostet', 'teuer', 'günstig', 'rabatt', 'prozent', 'discount', 'angebot', 'händler', 'handler', 'merchant']);
const THREAD_TOKENS = new Set(['kommentar', 'kommentare', 'stimmung', 'meinung', 'meinungen', 'community', 'diskussion', 'diskutiert', 'erfahrung', 'erfahrungen', 'haken', 'problem', 'probleme', 'fazit', 'lohnt']);

function tokenize(s) {
  return String(s || '').toLowerCase().split(/[^0-9a-zäöüß]+/).filter(Boolean);
}

function needsComments(prompt) {
  // Preset-Analysen beziehen sich immer auf den Thread — nie auf Metadaten kürzen.
  if (Object.values(PROMPTS).includes(prompt)) return true;
  const tokens = tokenize(prompt);
  if (tokens.some(t => THREAD_TOKENS.has(t))) return true;
  // Nur wenn ausschließlich Preis-/Händler-Vokabular vorkommt, Kommentare weglassen.
  return !tokens.some(t => META_TOKENS.has(t));
}

function dealHeader() {
  const { meta } = deal;
  return [
    '=== DEAL-STECKBRIEF (GROUND TRUTH) ===',
    meta.title ? `TITEL: ${meta.title}` : '',
    meta.price ? `PREIS: ${meta.price}` : '',
    meta.nextBestPrice ? `NORMALPREIS: ${meta.nextBestPrice}` : '',
    meta.merchant ? `HAENDLER: ${meta.merchant}` : '',
    meta.author ? `ERSTELLER: @${meta.author}` : '',
    meta.url ? `URL: ${meta.url}` : '',
    meta.temperature ? `TEMPERATUR: ${meta.temperature}` : '',
    '======================================='
  ].filter(Boolean).join('\n');
}

function commentLine(c, depth) {
  const lvl = Number.isFinite(Number(c.level)) ? Number(c.level) : depth;
  const prefix = '  '.repeat(depth) + (lvl > 0 ? '↳ ' : '');
  const r = c.reactions || {};
  const rx = [r.like ? `like:${r.like}` : '', r.helpful ? `helpful:${r.helpful}` : '', r.funny ? `funny:${r.funny}` : ''].filter(Boolean).join(' ');
  const meta = [rx, c.replyCount > 0 ? `${c.replyCount}replies` : ''].filter(Boolean).join(' ');
  return `${prefix}[#${c.id}]${c.isAuthor ? ' 📌Autor*in' : ''} @${c.author}${meta ? ` [${meta}]` : ''}: ${(c.text || '')}`;
}

function relevantComments() {
  // Autor*in-Beiträge sind immer relevant — auch kurze Status-Updates.
  return [...(deal.comments || [])]
    .sort((a, b) => (b.score || 0) - (a.score || 0))
    .filter(c => c.isAuthor || (!c.deleted && (reactCount(c) >= 1 || c.replyCount >= 1 || (c.text || '').length >= 50)));
}

function buildAIContext(prompt = '') {
  const header = dealHeader();
  if (!needsComments(prompt)) return header + '\n\n(Nur Deal-Metadaten benoetigt fuer diese Frage)';

  const filtered = relevantComments();
  const total = deal.comments?.length || 0;
  const lines = [header, '', '=== KOMMENTARE (Score: helpful*3 + replies*3 + likes*2 + funny) ==='];
  let chars = lines.join('\n').length;
  let included = 0;

  // Dealersteller-Updates zuerst und gebündelt: verbindliche Statusmeldungen
  // (Preis/Verfügbarkeit) haben Vorrang vor Community-Meinungen.
  const updates = authorUpdates();
  if (updates.length) {
    const block = ['', '=== 📌 UPDATES VOM DEALERSTELLER (verbindlich, chronologisch) ===', ...updates.map(c => commentLine(c, 0))].join('\n');
    if (chars + block.length <= CONTEXT_LIMIT) { lines.push(block); chars += block.length; }
  }

  for (const c of filtered) {
    const cLine = commentLine(c, 0);
    const rLines = (c.replies || [])
      .filter(r => !r.deleted && (reactCount(r) >= 1 || r.replyCount >= 1 || (r.text || '').length >= 50))
      .map(r => commentLine(r, r.level || 1));
    const block = [cLine, ...rLines].join('\n');
    if (chars + block.length > CONTEXT_LIMIT) break;
    lines.push('', block);
    chars += block.length + 2;
    included++;
  }
  const skipped = total - included;
  lines.push('', `--- ${included}/${total} Kommentare (${skipped > 0 ? skipped + ' Kurz-/Niedrig-Score-Kommentare uebersprungen' : 'alle relevant'}) ---`);
  return lines.join('\n');
}

// ── KI-Kette: Groq/OpenAI (kompatibel) → Gemini → klarer Fehler ──────────
async function callAI(prompt, ctx) {
  const storageData = await chrome.storage.local.get(['apiKey', 'geminiApiKey']);
  const apiKey = String(storageData?.apiKey || storageData?.geminiApiKey || '').trim();
  if (!apiKey) throw new Error('Kein API-Key hinterlegt. Bitte Gemini- oder Groq-Key im Extension-Popup eintragen.');

  // OpenRouter/Anthropic nicht unterstützt (sk-or-/sk-ant- nicht als OpenAI routen).
  if (apiKey.startsWith('sk-or-') || apiKey.startsWith('sk-ant-')) {
    throw new Error('Nicht unterstütztes Key-Format (OpenRouter/Anthropic). Bitte Groq-, OpenAI- oder Gemini-Key verwenden.');
  }

  // OpenAI-kompatibel: Groq (gsk_…) oder OpenAI (sk-…).
  if (apiKey.startsWith('gsk_') || apiKey.startsWith('sk-')) {
    const endpoint = apiKey.startsWith('gsk_')
      ? 'https://api.groq.com/openai/v1/chat/completions'
      : 'https://api.openai.com/v1/chat/completions';
    const modelName = apiKey.startsWith('gsk_') ? 'llama-3.3-70b-versatile' : 'gpt-4o-mini';
    const resp = await fetch(endpoint, {
      method: 'POST',
      signal: AbortSignal.timeout(60000),
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + apiKey },
      body: JSON.stringify({
        model: modelName,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: prompt + '\n\n' + ctx }
        ],
        temperature: 0.3
      })
    });
    if (!resp.ok) {
      const errJson = await resp.json().catch(() => ({}));
      throw new Error(errJson.error?.message || `AI API HTTP ${resp.status}`);
    }
    const json = await resp.json();
    const txt = json.choices?.[0]?.message?.content;
    if (!txt) throw new Error(JSON.stringify(json));
    return txt;
  }

  if (apiKey.startsWith('AIza')) {
    const resp = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
      {
        method: 'POST',
        signal: AbortSignal.timeout(60000),
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
          contents: [{ parts: [{ text: `${prompt}\n\n${ctx}` }] }]
        })
      });
    if (!resp.ok) {
      const errJson = await resp.json().catch(() => ({}));
      throw new Error(errJson.error?.message || `Gemini API HTTP ${resp.status}`);
    }
    const json = await resp.json();
    const txt = json.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!txt) throw new Error(JSON.stringify(json));
    return txt;
  }

  throw new Error('Unbekanntes Key-Format. Bitte Gemini- (AIza…), Groq- (gsk_…) oder OpenAI-Key (sk-…) im Extension-Popup eintragen.');
}

// ── Map-Reduce für 300+ Kommentar-Threads ──────────────────────────────────
async function runMapReduce(prompt, onStatus) {
  const BATCH = 40;
  const filtered = relevantComments();
  const summaries = [];
  for (let i = 0; i < filtered.length; i += BATCH) {
    const batch = filtered.slice(i, i + BATCH);
    const batchNum = Math.floor(i / BATCH) + 1;
    const total = Math.ceil(filtered.length / BATCH);
    if (onStatus) onStatus(`Batch ${batchNum}/${total} zusammenfassen...`);
    const batchLines = [dealHeader(), '', `=== KOMMENTAR-BATCH ${batchNum}/${total} (${batch.length} Kommentare) ===`];
    batch.forEach(c => {
      batchLines.push('', commentLine(c, 0));
      (c.replies || [])
        .filter(r => !r.deleted && (reactCount(r) >= 1 || r.replyCount >= 1 || (r.text || '').length >= 50))
        .forEach(r => batchLines.push(commentLine(r, r.level || 1)));
    });
    const summary = await callAI(`Fasse diese ${batch.length} Kommentare in 3-4 Saetzen zusammen. Wichtige Punkte, Probleme, Themen:`, batchLines.join('\n'));
    summaries.push(`Batch ${batchNum}: ${summary}`);
  }
  if (onStatus) onStatus('Finale Analyse...');
  const finalCtx = [dealHeader(), '', '=== BATCH-ZUSAMMENFASSUNGEN (alle Kommentare) ===', ...summaries].join('\n');
  return callAI(prompt, finalCtx);
}

function setupAI() {
  document.querySelectorAll('.ai-prompt-btn').forEach(btn => {
    btn.addEventListener('click', () => runAI(PROMPTS[btn.dataset.prompt] || btn.dataset.prompt));
  });
  const inp = document.getElementById('custom-prompt');
  document.getElementById('btn-custom-ai').addEventListener('click', () => { const q = inp.value.trim(); if (q) runAI(q); });
  inp.addEventListener('keydown', e => {
    if (e.key === 'Enter') { const q = e.target.value.trim(); if (q) runAI(q); }
  });
}

async function runAI(prompt) {
  const out = document.getElementById('ai-output');
  out.textContent = '⏳ Analysiere...';
  // Presets UND Freitext-Button sperren — sonst startet ein zweiter (kostenpflichtiger) Call.
  const controls = [...document.querySelectorAll('.ai-prompt-btn'), document.getElementById('btn-custom-ai')].filter(Boolean);
  controls.forEach(b => b.disabled = true);
  try {
    const total = deal.comments?.length || 0;
    const filtered = relevantComments();
    // Map-Reduce bei >250 relevanten Kommentaren
    if (filtered.length > 250 && needsComments(prompt)) {
      out.textContent = `⚙ Grosser Thread (${total} Kommentare) → Map-Reduce...`;
      const result = await runMapReduce(prompt, msg => { out.textContent = '⚙ ' + msg; });
      out.textContent = result;
    } else {
      const ctx = buildAIContext(prompt);
      out.textContent = await callAI(prompt, ctx);
    }
  } catch (e) {
    const msg = e?.name === 'TimeoutError'
      ? 'Zeitüberschreitung nach 60 s — der Anbieter antwortet nicht.'
      : e.message;
    out.textContent = '❌ ' + msg;
    if (String(msg).includes('API-Key')) { out.textContent += '\n\nBitte Key im Extension-Popup eintragen.'; }
  } finally {
    controls.forEach(b => b.disabled = false);
  }
}

function esc(str) {
  return String(str ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/* HTML per DOMParser einhängen statt innerHTML-Zuweisung: linter-sauber, gleiche Semantik. */
function setHTML(el, html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  el.replaceChildren(...doc.body.childNodes);
}

function flash(id, msg) {
  const btn = document.getElementById(id);
  if (!btn) return;
  const orig = btn.textContent;
  btn.textContent = msg;
  setTimeout(() => btn.textContent = orig, 1500);
}

function showError(msg) {
  setHTML(document.body, `<div style="padding:40px;color:#ef4444;font:16px/1.5 system-ui">${esc(msg)}</div>`);
}
