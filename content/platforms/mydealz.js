'use strict';
/* content/platforms/mydealz.js — Plattform-Plugin für mydealz.de
   (einziges vom Maintainer aktiv gepflegtes Profil).

   Weitere Pepper-/Atolls-Domains werden als eigene Datei
   content/platforms/<domain>.js angelegt, in manifest.json vor
   content/shared.js geladen und vorher live geprüft
   (siehe docs/porting-pepper.md). */
(() => {
  PlatformRegistry.register({
    host: 'mydealz.de',
    id: 'mydealz',
    label: 'mydealz',
    displayName: 'MyDealz',
    fileSlug: 'mydealz',
    locale: 'de-DE',
    currency: 'EUR',
    currencySymbol: '€',
    slugReplacements: { 'ä': 'ae', 'ö': 'oe', 'ü': 'ue', 'ß': 'ss' },
    routes: {
      listing: ['^/search', '^/gruppe/', '^/group/'],
      group: '/(?:gruppe|group)/([^/]+)',
      detailId: '(?:deals|gutscheine|diskussion)/[a-zA-Z0-9-]+-(\\d+)',
      visit: '/visit/',
      visitThreadPrefix: '/visit/threadmain/',
      dealPrefix: '/deals/',
      defaultTopic: 'deals'
    },
    params: {
      search: 'q',
      page: 'page',
      ajax: 'ajax',
      layout: 'layout',
      layoutValue: 'horizontal',
      reserved: ['ajax', 'layout', 'page']
    },
    endpoints: {
      graphql: '/graphql'
    },
    media: {
      staticOrigin: 'https://static.mydealz.de'
    }
  });
})();
