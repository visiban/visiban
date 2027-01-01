// docs.visiban.com: Astro + Starlight (#2019; spike #1271, findings in SPIKE-FINDINGS.md).
//
// docs/ at the repo root is the authoring source. Nothing in src/content/docs/
// is the current tree: scripts/build-site.mjs converts docs/ into a staging
// srcDir and builds this config twice (DOCS_TARGET):
//
//   ga    served at /        the newest GA release: its archived snapshot
//                            (src/content/docs/<slug>/) becomes the root, and
//                            every archived version is in the version dropdown
//   next  served at /next/   unreleased docs, converted from main's docs/
//
// Both builds show one version dropdown listing /next/ and every release
// (scripts/version-menu.mjs), so a reader can move between them.
//
// A docs fix between releases is a commit to the snapshot under
// src/content/docs/<slug>/ (the GA docs) or to docs/ (main); every main
// pipeline republishes both builds. See docs/maintainers/docs-site.md.
import { defineConfig } from 'astro/config'
import starlight from '@astrojs/starlight'
import starlightVersions from 'starlight-versions'
import { readFileSync } from 'node:fs'
import { assertVersions, newestGA } from './scripts/version-slugs.mjs'
import { versions } from './docs-versions.mjs'
import { builtVersions } from './scripts/version-menu.mjs'
import { sidebar as currentSidebar } from './sidebar.mjs'

// Archived versions live in docs-versions.mjs (newest first, with the tag
// each was cut from). The dropdown shows them in exactly that order: nothing
// sorts them, which removes the string-sort half of #1270.
//
// The other half of #1270: mike accepted any string as a version, so one
// un-prefixed DOCS_VERSION created a duplicate entry. Refuse a malformed,
// duplicate, or out-of-order slug at config load, before anything is written.
// Tested, with negative controls, by `npm run test:versions`.
assertVersions(versions)

// scripts/build-site.mjs passes the versions it built (DOCS_VERSIONS): on main
// it leaves out a release whose tag has not been published yet (#1997).
const built = builtVersions(versions)

const target = process.env.DOCS_TARGET === 'ga' ? 'ga' : 'next'
const srcDir = process.env.DOCS_SRC_DIR ?? `./.stage/${target}/src`
const ga = newestGA(built)
// The GA build's root is the newest GA snapshot, so its sidebar is the one
// recorded when that version was cut.
const sidebar =
  target === 'ga' ? JSON.parse(readFileSync(new URL(`./src/content/versions/${ga.slug}.json`, import.meta.url), 'utf8')).sidebar : currentSidebar

export default defineConfig({
  site: 'https://docs.visiban.com',
  base: target === 'ga' ? '/' : '/next/',
  srcDir,
  outDir: `./dist-${target}`,
  trailingSlash: 'always',
  integrations: [
    starlight({
      title: 'Visiban',
      tagline: 'Self-hosted Kanban with swimlanes and a full movement history.',
      description:
        'Open-source Kanban board where every row is an entity, the thing the work is about (a customer, project or workstream), and every move is on record.',
      logo: { src: './src/assets/visiban-icon.png', alt: 'Visiban' },
      favicon: '/favicon.ico',
      social: [{ icon: 'gitlab', label: 'GitLab', href: 'https://gitlab.com/visiban/visiban' }],
      // Every page carries its own editUrl (its docs/ source, or its snapshot
      // file), written by scripts/build-site.mjs; this is the fallback.
      editLink: { baseUrl: 'https://gitlab.com/visiban/visiban/-/edit/main/docs-site/' },
      // Dates come from each page's front matter (the docs/ source's last
      // commit), because the staged copies are not tracked by git.
      lastUpdated: true,
      tableOfContents: { minHeadingLevel: 2, maxHeadingLevel: 3 },
      // Fence languages the docs use that the highlighter does not ship (#3428).
      // Archived snapshots use them too, so the alias is here, not in the pages.
      expressiveCode: { shiki: { langAlias: { env: 'dotenv', pycon: 'python', cron: 'txt' } } },
      // custom.css: the Visiban accent on Starlight's tokens. .vb-version: the
      // inline "added in" badge (a plain <span>, so pages stay .md).
      customCss: ['./src/styles/custom.css', './src/styles/version-badge.css'],
      // Makes wide tables keyboard-scrollable (#3428). A module script, so it
      // runs after the page is parsed.
      head: [{ tag: 'script', attrs: { type: 'module' }, content: readFileSync(new URL('./src/scripts/table-scroll.js', import.meta.url), 'utf8') }],
      // The version dropdown (src/components/VersionSelect.astro) lists /next/
      // and every release in both builds; starlight-versions' own dropdown can
      // list only the versions inside its build. /next/ also gets a banner
      // saying its pages document unreleased changes.
      components: {
        ThemeSelect: './src/overrides/ThemeSelect.astro',
        ...(target === 'next' ? { Banner: './src/overrides/NextBanner.astro' } : {}),
      },
      plugins:
        target === 'ga'
          ? [
              starlightVersions({
                versions: built.map(({ slug, label }) => ({ slug, label })),
                current: { label: `${ga.label} (latest)` },
              }),
            ]
          : [],
      sidebar,
    }),
  ],
})
