# Storyblok Docs Platform

Astro + Starlight docs site. MDX files for API/package reference, Storyblok CMS for guides/manuals.

## Key conventions

- **Library docs:** `src/content/docs/docs/libraries/js/<name>-sdk/` for framework SDKs,
  `js/<name>/` for other packages
- **Versioning:** `index.mdx` = current major, `v<N>.mdx` = previous. Only version when the major
  has actual content/API changes
- **Badge tags:** `<Badge text="X.Y.Z" variant="success" />` with `_Introduced in_` for new minor
  features, `variant="note"` with `_Updated in_` for changes. Remove all badges on new major release
- **Contributing:** navigation, workflows, and linters are in the docs platform's
  `editorial/CONTRIBUTING.md`
- **Storyblok space IDs:** dev `286748359290148`, prod `212319`

## Stage docs in a PR

Internal contributors draft user-facing docs next to the code they describe, so reviewers see both
in one PR:

- **Location:** `packages/<pkg>/DOCS.md`, or `DOCS.md` at the repo root when the docs span packages.
  Never draft them in a README.
- **Content:** Final docs-site content, ready to paste into the target `.mdx`, including Starlight
  components and badges.
- **Target:** Start each section with a marker naming the page and heading it belongs to, for
  example `<!-- target: src/content/docs/docs/libraries/js/richtext/index.mdx#options -->`. Moving
  the docs over is then copy and paste. For a new page, also note the `libraries.ts` navigation
  entry.
- **Before merge:** Open the docs platform PR from `DOCS.md` and link it in the monoblok PR. Only
  then delete `DOCS.md`, since it's the only copy of the docs until that PR exists. The
  `staged-docs` CI check fails while any `DOCS.md` exists. A red check is expected while docs are
  staged. It doesn't skip draft PRs, because a skipped required check counts as passing.

## Docs in the npm package

The Publish workflow bundles each package's docs page into the package, so coding agents can read
the docs for the installed version at `node_modules/<pkg>/dist/docs/reference.md`. The page on the
docs platform is the only source. There's no copy to keep in sync in this repo.

`@storyblok/live-preview` is the exception. It isn't opted in, and its build copies
`packages/live-preview/docs/reference.md` into `dist/docs`.

- **Opt in:** Add the page's path to `package.json`, for example
  `"docs": { "path": "/docs/libraries/js/react-sdk" }`. The package's `files` must cover
  `dist/docs`.
- **Version check:** `tools/docs-fetch.mjs` reads the page's `.md` from storyblok.com and stops the
  publish when it documents another major.minor than the release. Merge the docs PR for the new
  minor, wait for the deploy, then publish. Patches don't need a docs change.
- **Skip:** One failing page stops the publish for every package. If an urgent release can't wait,
  run the Publish workflow with `skip_docs` checked. Every opted-in package in that run then
  publishes without bundled docs.
- **RCs:** An RC reads the major's RC page (`<path>/v<major>rc`), which must name the exact RC
  version. Alpha, beta and `next` releases publish without bundled docs.
