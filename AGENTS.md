# Storyblok monoblok

We use `nx` and `pnpm` workspaces. Use commands like `pnpm nx build <package>` and
`pnpm nx run-many` to build, test, lint, and run parallel CI checks across projects. E.g.,
`pnpm nx build storyblok` or `pnpm nx lint:fix @storyblok/migrations`. `pnpm build` and the CI build
job skip the `blueprints/*` projects (tag `blueprint`); build one with
`pnpm nx build blueprint-core-<framework>` (ADR-0023).

- `packages/`: Public packages and integrations.
- `tools/`: Internal development tools and scripts. `tools/agent-evals/` measures skills against
  baselines; read `tools/agent-evals/README.md` before changing skills or running evals.
- Packages use the `@storyblok/` scope (with the exception of: `storyblok` (the CLI) and
  `storyblok-js-client`). Note that some folder names differ from their package names: `capi-client`
  → `@storyblok/api-client`, `mapi-client` → `@storyblok/management-api-client`, `cli` →
  `storyblok`, `js-client` → `storyblok-js-client`.
- Packages use Vite+ (`vp` CLI) as the unified toolchain: `vp pack`/`vp build` for bundling (tsdown
  / Vite under the hood), `vp test` for testing (Vitest), `vp lint` for linting (Oxlint via
  `@storyblok/lint-config`), and `vp fmt` for formatting (Oxfmt). Formatting is run from the repo
  root (`pnpm format`), not per package.

## Rules

- **Verify always** - Run `lint:fix`, `test`, and `test:types` on affected packages, e.g.
  `pnpm nx test:types storyblok`, and fix remaining issues.
- **Check versions** - Look up the latest version before installing a new npm package.
- **IMPORTANT:** The Management API validates a component schema field's `type` against a closed
  list and rejects an unknown one outright. Everything else it treats as an opaque blob: the rest of
  the schema unconditionally, and story content unless the space has field constraints enabled. So a
  successful round trip proves storage, not shape. Never treat "I pushed it and read it back" as
  evidence that a shape is real: you authored the input, so the check could not have failed. Only
  two things can ground a shape:
  1. **Editor and backend source**, when available - the editor for what it writes and reads, the
     backend for what it normalizes and enforces.
  2. **Operator-authored data** - ask the user to create it by hand in the Storyblok UI, then read
     it back via MAPI. You cannot produce this yourself, so treat it as the last resort, for when
     the source does not settle it.

  Whatever the API actively enforces, it can prove: push a field with a bogus `type` and the 422
  names the permitted values, which is cheaper than reading either source. The same goes for
  normalization and server-set defaults. What it cannot prove is that a shape it merely stored is
  one any real space holds.

## Conventions

- **Naming:** Files `kebab-case.ts`, functions/variables `camelCase`, classes/types `PascalCase`,
  constants `UPPER_SNAKE_CASE`
- **Product terms:** Use Storyblok terms as defined in
  `../storyblok-docs-platform/editorial/glossary.md` in code, messages, and docs.
- **Types:** Use `type` for object shapes, `interface` for extendable contracts. Avoid `as` type
  casts. Explicit return types on public APIs.
- **Imports:** Group as external deps → workspace deps (`@storyblok/...`) → local (relative paths).
  Prefer named imports.
- **Next major:** Mark code to remove in the next major version with
  `@todo(next-major): <what to remove>`. Deprecations also get `@deprecated`, which names the
  replacement and the planned removal.

## OpenAPI codegen

`tools/openapi-codegen/` owns OpenAPI spec fetching, the committed overlay specs in
`tools/openapi-codegen/specs/`, and the shared generator. Consumer packages commit their
`src/generated/` output so external contributors can build without spec access and so type-relevant
spec changes surface as reviewable diffs. The commit-generated-code rule applies to OpenAPI codegen
output specifically, not all generated code in the repo! Read `tools/openapi-codegen/README.md` when
working with OpenAPI specs.

- **IMPORTANT:** After changing anything under `tools/openapi-codegen/`, including the committed
  specs in `specs/`, regenerate **every** consumer with `pnpm nx run-many -t generate:openapi` and
  commit the resulting `packages/*/src/generated/` diff. Never regenerate only the package you are
  working on: the consumers export the same public types, so a partial regeneration makes them
  disagree, and nothing in CI catches it.
- Editing `specs/` does not move `spec.lock`, so there is no lock diff to hint that regeneration is
  due.

## Architecture Decision Records

When a significant architectural decision is made, add a concise new ADR as `adr/adr-NNNN.md`,
numbered after the highest ADR on `main` (in a stack, on the base branch), and list it in
`adr/INDEX.md`. Numbers in other open PRs don't count: the first to merge keeps it; the others
renumber on rebase (file, `INDEX.md` row, references). Cite an ADR to explain why something was
built a certain way, not as a reference for how it works now; point to the code or docs for that.

## Git

- **IMPORTANT:** On `main`, only stage or commit when explicitly asked to.
- **IMPORTANT:** Never use `git push --force`; if a force push is explicitly required, use
  `git push --force-with-lease` instead.
- **Branch naming:** `[fix|feat|chore]/DX-XXX-[title]` e.g. `feat/DX-351-type-safe-schema-support`,
  `fix/DX-391-push-stories-missing-story-identification`, or `chore/update-eslint-config`.
- **Commit types:** `fix` and `feat` release the package, so use them only for changes its consumers
  can observe. Tests, playgrounds, tooling, CI, and repo docs are `chore`.
- **Commits:** If information is available, add `Fixes DX-*` and `Fixes #*` as footer lines at the
  end of commit messages for Linear and GitHub tracking.

**Worktrees:**

```bash
bash .agents/skills/blitz/scripts/monotree.sh add <branch-name>     # Create worktree
bash .agents/skills/blitz/scripts/monotree.sh remove <branch-name>  # Remove worktree
bash .agents/skills/blitz/scripts/monotree.sh list                  # List worktrees
```

Worktrees live in `.worktrees/<prefix>-<branch-name>` e.g., `.worktrees/fix-pulling-stories`.

## Docs

When writing or editing documentation pages, `DOCS.md`, READMEs, guides, or announcement posts, read
`../storyblok-docs-platform/editorial/style-guide.md` first and apply every rule.

In docs meant for human readers (READMEs, `CONTRIBUTING.md`, `RELEASING.md`, `DOCS.md`), link files
with Markdown links relative to the file. Elsewhere, use backtick paths relative to the repo root
(or the package, in its own docs), without `./` or `/`.

For more context, read relevant files in `docs/`:

- `announcements.md` - announcement article format and tone. Load when drafting a
  release/announcement post.
- `docs-platform.md` - Docs site conventions. User-facing documentation lives on the docs site, not
  here: package READMEs stay minimal and link to it. While a PR is open, draft docs in a `DOCS.md`
  (package or repo root). Delete it before merge, and only once a docs platform PR has been created
  from it. Load when changes need reference docs, when versioning docs for a major release, or when
  adding a package to the site navigation.
- `testing-patterns.md` - Test principles, stack, file layout, mocking, and Windows gotchas. Load
  before changing behavior or fixing a bug, and when writing, debugging, or reviewing tests.
