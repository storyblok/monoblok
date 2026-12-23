# Benchmarks

Scripts that run against the built package (`dist/`), so build first:
`pnpm nx build @storyblok/richtext`.

- `pnpm bench [dist...]`: throughput of `renderRichText`, `normalizeNodes` and
  `htmlToStoryblokRichtext` on generated documents (`corpus.mjs`). Pass several builds to compare
  them in one process.
- `pnpm bench:golden <baseline-dist> [dist]`: runs the same corpus, the `test-utils` fixtures and
  malformed input through two builds and fails if any output (or thrown error) differs. Use it to
  show that a performance change keeps the output byte-identical.

To get a baseline build, build `main` in a separate worktree and copy its `dist/` inside this
package, such as to `node_modules/.baseline-dist`, so its dependencies still resolve. If `main`
still depends on a package this branch removed, link that package into
`node_modules/.baseline-dist/node_modules/`.

```sh
# in a worktree of main
pnpm nx build @storyblok/richtext
cp -R packages/richtext/dist <this-package>/node_modules/.baseline-dist

# here
pnpm nx build @storyblok/richtext
pnpm bench node_modules/.baseline-dist dist
pnpm bench:golden node_modules/.baseline-dist dist
```
