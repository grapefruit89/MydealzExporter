/**
 * tools/tests/content-pure.test.mjs
 * Regressionstests für reine Content-Logik in Zero-Build-Ladereihenfolge:
 * Plattformprofil, Preisformat/Slug, data-vue3-Parser, Thread-ID-Fallback,
 * Columnar-Exporte, Markdown und Thread-State. Kein Browser, kein Login, kein Export.
 */

import { loadBundle, makeAsserts } from './harness.mjs';

const { assert, count } = makeAsserts();
console.log('content-pure.test.mjs — Zero-Build Content-Logik');

// ── 1. Listing-Bundle: Registry → mydealz-Plugin → shared → listing ────────
{
  const vue3Els = [];
  const articles = [];
  const docVue3 = [];

  const { parseVue3Threads, getThreadIds, isListingPage, serializeDealsColumnar, buildListMarkdown, DEAL_COLUMNS, commentScore } = loadBundle(
    [
      'content/platforms/registry.js',
      'content/platforms/mydealz.js',
      'content/shared.js',
      'content/listing.js'
    ],
    {
      expose: [
        'parseVue3Threads', 'getThreadIds', 'isListingPage',
        'serializeDealsColumnar', 'buildListMarkdown', 'DEAL_COLUMNS', 'commentScore'
      ],
      sandbox: {
        location: {
          origin: 'https://www.mydealz.de',
          hostname: 'www.mydealz.de',
          pathname: '/search',
          search: '?q=test',
          href: 'https://www.mydealz.de/search?q=test'
        },
        DOMParser: class {
          parseFromString() {
            return { querySelectorAll: sel => (sel === '[data-vue3]' ? vue3Els : []) };
          }
        },
        document: {
          readyState: 'loading',
          addEventListener: () => {},
          querySelectorAll: sel => {
            if (sel === 'article[id^="thread_"]') return articles;
            if (sel === '[data-vue3]') return docVue3;
            return [];
          },
          querySelector: () => null,
          getElementById: () => null,
          documentElement: {},
          body: {}
        }
      }
    }
  );

  const mkEl = data => ({ getAttribute: name => (name === 'data-vue3' ? JSON.stringify(data) : null) });

  // data-vue3-Payloads: Normalizer + Card-Link-Fallback (Live-Drift 2026-12-20)
  vue3Els.push(
    mkEl({ name: 'ThreadMainListItemNormalizer', props: { thread: { threadId: '123', linkHost: 'www.amazon.de' } } }),
    mkEl({ name: 'ThreadMainListItemNormalizer', props: { thread: { threadId: '456', linkHost: null } } }),
    mkEl({ name: 'ThreadListCardDeal', props: { threadId: '123', link: 'https://www.mydealz.de/visit/dealshot/123' } })
  );
  const threads = parseVue3Threads('<html></html>');
  assert(threads.length === 2, 'parseVue3Threads: 2 Threads aus 3 Payloads');
  assert(threads[0].id === '123' && threads[0].link === 'https://www.mydealz.de/visit/dealshot/123', 'parseVue3Threads: Card-Link hat Vorrang');
  assert(threads[0].linkHost === 'www.amazon.de', 'parseVue3Threads: linkHost übernommen');
  assert(threads[1].id === '456' && threads[1].link === 'https://www.mydealz.de/visit/threadmain/456', 'parseVue3Threads: Visit-Fallback aus Plattformprofil');

  // getThreadIds: hydrierte DOM-Artikel + data-vue3-Fallback, dedupliziert
  articles.push({ id: 'thread_111' });
  docVue3.push(
    mkEl({ props: { thread: { threadId: '123' } } }),
    mkEl({ props: { thread: { threadId: '123' } } }),
    mkEl({ props: { thread: { threadId: '456' } } })
  );
  assert(getThreadIds().join(',') === '111,123,456', 'getThreadIds: DOM-Artikel + data-vue3 dedupliziert');

  // isListingPage über Plattformprofil-Routen
  assert(isListingPage() === true, 'isListingPage: /search wird über Profil-Route erkannt');

  // Columnar-Export: valides JSON, Zeile passt exakt zu Spalten
  const deals = [{
    id: 123, url: 'https://www.mydealz.de/deals/test-123', title: 'Test Deal',
    price: 35.9, displayPrice: null, originalPrice: 59.99, discountPct: 40,
    shippingFree: true, descriptionHtml: '', description: 'Text', links: []
  }];
  const col = JSON.parse(serializeDealsColumnar({ source: 'https://www.mydealz.de/search' }, deals));
  assert(col.deals.length === 1 && col.deals[0].length === DEAL_COLUMNS.length, 'serializeDealsColumnar: Zeile = Spaltenzahl');
  assert(col._llm.columns.includes('title') && col._llm.columns.includes('outboundLink'), '_llm-Columnar-Vertrag vollständig');

  // Markdown: Preisformat aus Profil, kein DOM nötig bei leerer Beschreibung
  const md = buildListMarkdown({
    _meta: { query: 'ssd', exportedAt: '2026-12-20T00:00:00.000Z', source: 'https://www.mydealz.de/search?q=ssd', dealCount: 1 },
    deals
  });
  assert(md.includes('# MyDealz Export: Suche "ssd"'), 'Markdown-Überschrift aus Plattformprofil');
  assert(md.includes('35,90 €') && md.includes('UVP: ~~59,99 €~~ · -40%'), 'Markdown: Preis/UVP aus Profil-Locale');

  // Shared-Score-Formel
  assert(commentScore({ isNoteworthy: true, replyCount: 2, reactions: { helpful: 1, like: 2, funny: 3 } }) === 4 + 6 + 3 + 4 + 3, 'commentScore: gewichtete Formel');
}

// ── 2. Thread-Bundle: Registry → mydealz-Plugin → shared → content ─────────
{
  const mainEl = { dataset: { tD: '{"threadId":2867793}' } };
  const { serializeColumnar, flattenToColumnar, getThreadId, toIsoDate } = loadBundle(
    [
      'content/platforms/registry.js',
      'content/platforms/mydealz.js',
      'content/shared.js',
      'content/content.js'
    ],
    {
      expose: ['serializeColumnar', 'flattenToColumnar', 'getThreadId', 'toIsoDate'],
      sandbox: {
        document: {
          readyState: 'loading',
          addEventListener: () => {},
          getElementById: id => (id === 'main' ? mainEl : null),
          querySelector: () => null,
          querySelectorAll: () => [],
          documentElement: {},
          body: {}
        }
      }
    }
  );

  assert(getThreadId() === '2867793', 'getThreadId: #main[data-t-d] liefert Thread-ID');

  const comments = [{
    id: 'c1', parentId: null, level: 0, author: 'op', isAuthor: true, date: '2026-12-20',
    score: 14, reactions: { like: 1, helpful: 2, funny: 0 }, wasEdited: false, text: 'Root',
    replies: [{
      id: 'r1', parentId: 'c1', level: 1, author: 'user', isAuthor: false, date: '2026-12-20',
      reactions: { like: 0, helpful: 0, funny: 0 }, wasEdited: true, text: 'Reply'
    }]
  }];
  assert(flattenToColumnar(comments).map(r => r[0]).join(',') === 'c1,r1', 'flattenToColumnar: Pre-order Eltern vor Kind');

  const serialized = JSON.parse(serializeColumnar(
    { threadId: '2867793', title: 'Test' },
    { totalTopLevel: 1, totalRepliesVisible: 1, empty: '', nested: { keep: 1, drop: null } },
    comments
  ));
  assert(serialized.comments.length === 2 && serialized.comments[0].length === 10, 'serializeColumnar: 2 Zeilen mit 10 Spalten');
  assert(serialized.stats.nested.keep === 1 && !('drop' in serialized.stats.nested), 'pruneEmpty: null-Felder entfernt');
  assert(toIsoDate(1725148800) === '2024-09-01T00:00:00.000Z', 'toIsoDate: Unix-Sekunden → ISO');
}

console.log(`content-pure.test.mjs PASSED (${count()} Checks)`);
