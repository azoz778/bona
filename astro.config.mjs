// @ts-check
import { readFileSync } from 'node:fs';
import { copyFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import tailwindcss from '@tailwindcss/vite';
import { pruneUnpublishedAssets } from './scripts/curate/published-assets.mjs';
import { listingPictures } from './scripts/media/pictures-integration.mjs';
import { emptyPagePaths } from './src/lib/districts.ts';
import { movedRedirects } from './src/lib/moved-listings.mjs';
import { sitemapLastmod, withLastmod } from './src/lib/sitemap-lastmod.mjs';

/**
 * @astrojs/sitemap emits `sitemap-index.xml` (+ `sitemap-0.xml`), and robots.txt points there —
 * that is how Google and Bing actually discover it, and that already works.
 *
 * This alias is a compatibility measure, not a ranking one: plenty of SEO auditors, link
 * checkers and AI crawlers probe the conventional `/sitemap.xml` directly, and on GitHub Pages
 * there is no server to redirect them, so they get a 404 that reads as "this site has no
 * sitemap". Publishing the same index under that name removes the false negative. Both files
 * are byte-identical <sitemapindex> documents pointing at the same absolute /sitemap-0.xml,
 * so no page URL is duplicated and no canonical signal changes.
 */
/** @type {import('astro').AstroIntegration} */
const sitemapAlias = {
  name: 'bona:sitemap-alias',
  hooks: {
    'astro:build:done': async ({ dir, logger }) => {
      const src = fileURLToPath(new URL('./sitemap-index.xml', dir));
      const dest = fileURLToPath(new URL('./sitemap.xml', dir));
      // Deliberately uncaught: swallowing a failure here would ship a deploy whose /sitemap.xml
      // 404s again, silently undoing the fix. Fail the build instead so CI catches it.
      await copyFile(src, dest);
      logger.info('sitemap.xml written as an alias of sitemap-index.xml');
    },
  },
};

/**
 * public/ is copied into dist/ whole, so the map drawings of every curated plot (public/land/map/), published or not,
 * the social cards of a listing the deploy's TK sync took off (public/social/property/<id>/) and the photos and brochure
 * of a hidden listing (public/listings/<slug>/) went out to GitHub Pages, where anyone with the URL could fetch them
 * (Codex review of PR #108). This removes from dist/ every such file of a listing that is not in the listings.json the
 * build read (scripts/curate/published-assets.mjs); they stay in public/. test/published-assets.test.mjs checks dist/
 * before the deploy uploads it.
 */
/** The project root (astro:config:done), where src/data/listings.json is. */
let projectRoot = /** @type {URL | null} */ (null);
/** @type {import('astro').AstroIntegration} */
const publishedAssetsOnly = {
  name: 'bona:published-assets-only',
  hooks: {
    'astro:config:done': ({ config }) => { projectRoot = config.root; },
    'astro:build:done': async ({ dir, logger }) => {
      // Deliberately uncaught, like the alias above: a build that cannot read its listings or remove a file fails.
      if (!projectRoot) throw new Error('bona:published-assets-only: no project root');
      const listings = JSON.parse(readFileSync(new URL('./src/data/listings.json', projectRoot), 'utf8'));
      const gone = pruneUnpublishedAssets(fileURLToPath(dir), listings);
      logger.info(`${gone.length} file(s) of listings not on the site left out of dist/${gone.length ? `: ${gone.join(', ')}` : ''}`);
    },
  },
};

/** pathname -> YYYY-MM-DD for the sitemap, built once per build from src/data/ (projectRoot is set at astro:config:done,
    long before the sitemap's build:done). Deliberately uncaught, like the hooks above: unreadable data fails the build. */
let lastmodCache = /** @type {Map<string, string> | null} */ (null);
function lastmodByPath() {
  if (lastmodCache) return lastmodCache;
  if (!projectRoot) throw new Error('sitemap lastmod: no project root');
  // A const keeps the checked, non-null type inside the arrow function (astro check: ts 2345 on the `let` above).
  const root = projectRoot;
  const read = (/** @type {string} */ f) => JSON.parse(readFileSync(new URL(`./src/data/${f}`, root), 'utf8'));
  lastmodCache = sitemapLastmod({ listings: read('listings.json'), unitsData: read('units.json'), privacy: read('privacy.json') });
  return lastmodCache;
}

/** A data file of the site, next to this config. */
const data = (/** @type {string} */ f) => JSON.parse(readFileSync(new URL(`./src/data/${f}`, import.meta.url), 'utf8'));

/** A district without a home and the rentals page without a rental: noindex, so not in the sitemap either. */
const emptyPages = new Set(emptyPagePaths(data('districts.json'), data('listings.json')));

export default defineConfig({
  site: 'https://bona-real-estate.com',
  output: 'static',
  trailingSlash: 'always',
  build: { format: 'directory' },
  i18n: {
    defaultLocale: 'en',
    locales: ['en', 'ar'],
    routing: { prefixDefaultLocale: false },
  },
  redirects: movedRedirects(data('moved-listings.json'), data('listings.json')),
  image: {
    domains: ['tk-storage.azoz.uk', 'le-de.cdn-website.com', 'files.tk-estates.com'],
  },
  integrations: [
    sitemap({
      // `/dashboard/` is private; `/ig/` is a redirect, not a destination. Submitting a
      // noindex URL in the sitemap is a contradictory signal — it asks Google to crawl a
      // page that then tells it not to index — and risks /ig/ being surfaced in place of
      // the homepage.
      filter: (page) => !page.includes('/dashboard/') && !page.includes('/ig/') && !emptyPages.has(new URL(page).pathname),
      i18n: { defaultLocale: 'en', locales: { en: 'en', ar: 'ar' } },
      // <lastmod> only where the data has a date (listing pages, the privacy notice): src/lib/sitemap-lastmod.mjs.
      // Read at build:done from the files the pages were built from (the deploy's TK sync rewrites listings.json first).
      serialize: (item) => withLastmod(item, lastmodByPath()),
    }),
    sitemapAlias,
    publishedAssetsOnly,
    listingPictures(),
  ],
  vite: {
    plugins: [tailwindcss()],
    // Hoisted scripts are emitted as files, never inlined: the site ships a Content-Security-Policy <meta>, and the
    // ClientRouter's "inline module scripts have run" probe (an empty data: module script) would be refused by it
    // on every navigation. Files also cache across the 100+ pages instead of repeating in each one.
    build: { assetsInlineLimit: 0 },
  },
});
