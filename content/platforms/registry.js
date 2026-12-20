'use strict';
/* content/platforms/registry.js — domainfreie Plugin-Registry für
   Host-/Plattformprofile. Der Core kennt keine konkreten Domains;
   Plattform-Plugins unter content/platforms/*.js rufen
   PlatformRegistry.register(profile) auf und werden per manifest.json
   vor content/shared.js geladen (siehe docs/porting-pepper.md).
   Gate: tools/repo-map-check.mjs prüft die Ladereihenfolge. */

const PlatformRegistry = (() => {
  const _profiles = new Map();

  function _normalizeHost(hostname) {
    return String(hostname || '').trim().toLowerCase().replace(/^www\./, '');
  }

  function _slugify(value) {
    const slug = String(value || '').trim().toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    return slug || 'site';
  }

  function _fallback(host) {
    const key = _normalizeHost(host);
    const label = key || 'site';
    return {
      host: key,
      isFallback: true,
      id: label,
      label,
      displayName: label,
      fileSlug: _slugify(label),
      locale: undefined,
      currency: '',
      currencySymbol: '',
      slugReplacements: {},
      routes: {
        listing: [],
        group: '',
        detailId: '',
        visit: '',
        visitThreadPrefix: '',
        dealPrefix: '',
        defaultTopic: 'deals'
      },
      params: {
        search: '',
        page: 'page',
        ajax: 'ajax',
        layout: 'layout',
        layoutValue: 'horizontal',
        reserved: ['ajax', 'layout', 'page']
      },
      endpoints: { graphql: '/graphql' },
      media: { staticOrigin: '' }
    };
  }

  /** Registriert ein Plattformprofil (Plugin-Aufruf). Pflichtfeld: host. */
  function register(profile) {
    if (!profile || typeof profile !== 'object') {
      throw new Error('PlatformRegistry.register: Profil fehlt');
    }
    const key = _normalizeHost(profile.host);
    if (!key) throw new Error('PlatformRegistry.register: profile.host fehlt');
    _profiles.set(key, Object.assign({}, profile, { host: key }));
  }

  /** Bekanntes Profil für einen Hostname (ohne www.); sonst null. */
  function get(hostname) {
    const key = _normalizeHost(hostname);
    if (!key) return null;
    const p = _profiles.get(key);
    return p ? Object.assign({}, p) : null;
  }

  /** Aktives Profil für die aktuelle Seite; unbekannte Hosts → Minimal-Fallback. */
  function current() {
    const rawHost = (typeof location !== 'undefined' && location && location.hostname)
      ? location.hostname
      : '';
    const key = _normalizeHost(rawHost);
    const configured = key ? get(key) : null;
    if (configured) return Object.assign({ isFallback: false }, configured);
    return _fallback(key);
  }

  function listHosts() {
    return Array.from(_profiles.keys());
  }

  return { register, get, current, listHosts };
})();
