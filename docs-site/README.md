# docs-site

Astro + Starlight build of [docs.visiban.com](https://docs.visiban.com). The content source is `../docs/`; it is converted at build time, so write and edit pages there, not here.

Requires Node 22.12+.

```bash
npm ci          # install dependencies
npm run dev     # preview at http://localhost:4321/next/
npm run build   # production build
npm run check   # needs a prior build: archive, MDX, sidebar, links, version anchors, last-updated, banners, SEO
```

Full runbook (where to write, adding pages, versioned snapshots): [`../docs/maintainers/docs-site.md`](../docs/maintainers/docs-site.md).

`SPIKE-FINDINGS.md` is the historical record of the #1271 spike.
