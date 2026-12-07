# Architecture Decision Records

Earlier ADRs are named `NNNN-slug.md`. With that scheme, parallel PRs could take the same number
without a conflict, which is why ADR-0017 and ADR-0022 each exist twice.

- [ADR-0001](0001-no-shared-dependency-between-api-clients.md): API clients duplicate shared code
  instead of sharing a dependency.
- [ADR-0002](0002-use-delete-as-method-name-for-delete-operations.md): Delete operations are named
  `delete`, generated as `delete_`.
- [ADR-0003](0003-remove-change-detection-from-assets-push.md): `assets push` uploads every asset
  without change detection.
- [ADR-0004](0004-openapi-specs-pulled-on-demand.md): OpenAPI specs are fetched on demand; each
  consumer commits its generated code.
- [ADR-0005](0005-components-selective-pull-dependency-semantics.md): Which groups, tags, and
  presets a selective component pull and push includes.
- [ADR-0006](0006-datasource-per-dimension-entry-values.md): Datasource dimension values are keyed
  by dimension code, not ID.
- [ADR-0007](0007-rename-define-component-to-define-block.md): The schema package uses block
  terminology (`defineBlock`).
- [ADR-0008](0008-schema-command-for-code-driven-workflows.md): A dedicated `schema` command treats
  schema files as the source of truth.
- [ADR-0009](0009-schema-push-migration-generation.md): `schema push` detects breaking changes and
  offers migration files.
- [ADR-0010](0010-block-folder-identity-by-name-path.md): Block folders are identified by their name
  path.
- [ADR-0011](0011-workers-safe-per-second-request-throttle.md): The request throttle is a per-second
  sliding window that is safe in Workers.
- [ADR-0012](0012-experiments-factory-is-a-stateless-config-binding.md): The experiments factory is
  stateless; operations take `visitorId`.
- [ADR-0013](0013-adopt-viteplus.md): Vite+ is the toolchain for bundling, testing, linting, and
  formatting.
- [ADR-0014](0014-publish-workspace-dependencies-as-caret-ranges.md): Published runtime dependencies
  use `workspace:^`.
- [ADR-0015](0015-pnpm-supply-chain-hardening.md): pnpm supply chain controls: strict builds and a
  minimum release age.
- [ADR-0016](0016-adaptive-and-pluggable-rate-limiting.md): API clients use an adaptive, pluggable
  rate limiter.
- [ADR-0017](0017-block-tag-identity-by-name.md): Block tags are identified by their exact name.
- [ADR-0017](0017-cache-aware-rate-limit-ceiling.md): The Content API client raises its rate-limit
  ceiling by cache hit share.
- [ADR-0018](0018-content-cache-invalidation-by-version-watermarks.md): The content cache
  invalidates entries by version watermarks.
- [ADR-0019](0019-even-pacing-for-origin-bound-traffic.md): Requests are paced evenly while most
  traffic reaches the origin.
- [ADR-0020](0020-cli-stories-find-command.md): `stories find` queries the Management API, with the
  Content API as an opt-in accelerator.
- [ADR-0021](0021-cli-jsonl-pipe-contract.md): CLI commands pipe complete stories as JSONL.
- [ADR-0022](0022-bundle-size-compared-with-the-base-branch.md): CI compares bundle sizes with the
  base branch.
- [ADR-0022](0022-fix-cjs-node-mode-interop.md): A shared plugin fixes CJS node-mode interop for
  external imports.
- [ADR-0023](0023-sync-blueprints-from-the-monorepo.md): Blueprints live in the monorepo and sync to
  their own repositories.
- [ADR-0024](0024-deprecate-cjs.md): CJS is deprecated and gets fixes only until the next major
  versions drop it.
- [ADR-0025](0025-astro-drop-v4-peer-support.md): `@storyblok/astro` drops Astro 3 and 4 from its
  peer range.
- [ADR-0026](0026-sync-blueprints-without-approval.md): The blueprint sync runs without an approval.
- [ADR-0027](0027-cli-live-ui-follows-both-streams.md): CLI progress bars and spinners draw only
  when stderr is a terminal and stdout is not a pipe.
- [ADR-0028](adr-0028.md): New ADRs are named by number only, so a reused number causes a merge
  conflict.
- [ADR-0029](adr-0029.md): Inlined links only go as deep as the API resolves them and are never
  circular.
- [ADR-0030](adr-0030.md): Inlined relations are never circular from 1.0; until then, a
  `circularRelations` option opts into the two-level behavior of `storyblok-js-client`.
- [ADR-0031](adr-0031.md): Framework SDKs render blocks through scoped `defineStoryblokBlocks()`
  registries, and rich text stays a standalone component.
- [ADR-0032](adr-0032.md): `@storyblok/react` has one `StoryblokPreview` API with a client and a
  Server Component implementation, and the root import resolves to the Server Component one in RSC.
- [ADR-0033](adr-0033.md): `migrations run` and `rollback` handle both migration functions and
  content migrations.
- [ADR-0034](adr-0034.md): `schema push --migration-format typed` generates typed content migrations
  against committed schema snapshots; `.js` migrations are deprecated.
- [ADR-0035](adr-0035.md): CLI CRUD commands share one layer: verbs and targets, strict payload
  flags, buffered stdin, a stale-record check, dry runs that run the CLI's own checks, and JSON
  errors on a non-terminal stderr.
