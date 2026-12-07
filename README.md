<div align="center">
  <a href="https://www.storyblok.com?utm_source=github.com&utm_medium=readme&utm_campaign=monoblok" align="center">
    <img src="https://raw.githubusercontent.com/storyblok/.github/refs/heads/main/profile/public/github-banner.png" alt="Storyblok Logo">
  </a>
  <h1 align="center">Monoblok</h1>
  <p align="center">
    A monorepo that consolidates all JavaScript projects from the Storyblok organization. This project aims to centralize the development, maintenance, and contribution to Storyblok's ecosystem of SDKs and tools.
  </p>
</div>

<p align="center">
  <a href="https://storyblok.com/join-discord">
    <img src="https://img.shields.io/discord/700316478792138842?label=Join%20Our%20Discord%20Community&style=appveyor&logo=discord&color=8d60ff">
  </a>
  <a href="https://twitter.com/intent/follow?screen_name=storyblok">
    <img src="https://img.shields.io/badge/Follow-%40storyblok-8d60ff?style=appveyor&logo=twitter" alt="Follow @Storyblok" />
  </a>
  <a href="https://app.storyblok.com/#!/signup?utm_source=github.com&utm_medium=readme&utm_campaign=monoblok">
    <img src="https://img.shields.io/badge/Try%20Storyblok-Free-8d60ff?style=appveyor&logo=data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAB4AAAAeCAYAAAA7MK6iAAAABGdBTUEAALGPC/xhBQAAADhlWElmTU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAAqACAAQAAAABAAAAHqADAAQAAAABAAAAHgAAAADpiRU/AAACRElEQVRIDWNgGGmAEd3D3Js3LPrP8D8WXZwSPiMjw6qvPoHhyGYwIXNAbGpbCjbzP0MYuj0YFqMroBV/wCxmIeSju64eDNzMBJUxvP/9i2Hnq5cM1devMnz984eQsQwETeRhYWHgIcJiXqC6VHlFBjUeXgav40cIWkz1oLYXFmGwFBImaDFBHyObcOzdW4aSq5eRhRiE2dgYlpuYoYSKJi8vw3GgWnyAJIs/AuPu4scPGObd/fqVQZ+PHy7+6udPOBsXgySLDfn5GRYYmaKYJcXBgWLpsx8/GPa8foWiBhuHJIsl2DkYQqWksZkDFgP5PObcKYYff//iVAOTIDlx/QPqRMb/YSYBaWlOToZIaVkGZmAZSQiQ5OPtwHwacuo4iplMQEu6tXUZMhSUGDiYmBjylFQYvv/7x9B04xqKOnQOyT5GN+Df//8M59ASXKyMHLoyDD5JPtbj42OYrm+EYgg70JfuYuIoYmLs7AwMjIzA+uY/zjAnyWJpDk6GOFnCvrn86SOwmsNtKciVFAc1ileBHFDC67lzG10Yg0+SjzF0ownsf/OaofvOLYaDQJoQIGix94ljv1gIZI8Pv38zPvj2lQWYf3HGKbpDCFp85v07NnRN1OBTPY6JdRSGxcCw2k6sZuLVMZ5AV4s1TozPnGGFKbz+/PE7IJsHmC//MDMyhXBw8e6FyRFLv3Z0/IKuFqvFyIqAzd1PwBzJw8jAGPfVx38JshwlbIygxmYY43/GQmpais0ODDHuzevLMARHBcgIAQAbOJHZW0/EyQAAAABJRU5ErkJggg==" alt="Follow @Storyblok" />
  </a>
</p>

## 📦 Packages

This monorepo contains the following official Storyblok SDKs and integrations:

### Core SDKs

| Package                                                  | Description                                            | Version                                                                                                                                                                | Downloads                                                                                                                                                                 |
| -------------------------------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [@storyblok/js](packages/js)                             | Core JavaScript SDK for Storyblok                      | [![npm version](https://img.shields.io/npm/v/@storyblok/js?color=8d60ff&label=%20)](https://www.npmjs.com/package/@storyblok/js)                                       | [![npm downloads](https://img.shields.io/npm/dm/@storyblok/js?color=8d60ff&label=%20)](https://www.npmjs.com/package/@storyblok/js)                                       |
| [storyblok-js-client](packages/js-client)                | JavaScript client for Storyblok's Content Delivery API | [![npm version](https://img.shields.io/npm/v/storyblok-js-client?color=8d60ff&label=%20)](https://www.npmjs.com/package/storyblok-js-client)                           | [![npm downloads](https://img.shields.io/npm/dm/storyblok-js-client?color=8d60ff&label=%20)](https://www.npmjs.com/package/storyblok-js-client)                           |
| [@storyblok/api-client](packages/capi-client)            | Content Delivery API client                            | [![npm version](https://img.shields.io/npm/v/@storyblok/api-client?color=8d60ff&label=%20)](https://www.npmjs.com/package/@storyblok/api-client)                       | [![npm downloads](https://img.shields.io/npm/dm/@storyblok/api-client?color=8d60ff&label=%20)](https://www.npmjs.com/package/@storyblok/api-client)                       |
| [@storyblok/management-api-client](packages/mapi-client) | Management API client                                  | [![npm version](https://img.shields.io/npm/v/@storyblok/management-api-client?color=8d60ff&label=%20)](https://www.npmjs.com/package/@storyblok/management-api-client) | [![npm downloads](https://img.shields.io/npm/dm/@storyblok/management-api-client?color=8d60ff&label=%20)](https://www.npmjs.com/package/@storyblok/management-api-client) |
| [@storyblok/schema](packages/schema)                     | Schema types and helpers                               | [![npm version](https://img.shields.io/npm/v/@storyblok/schema?color=8d60ff&label=%20)](https://www.npmjs.com/package/@storyblok/schema)                               | [![npm downloads](https://img.shields.io/npm/dm/@storyblok/schema?color=8d60ff&label=%20)](https://www.npmjs.com/package/@storyblok/schema)                               |
| [@storyblok/migrations](packages/migrations)             | Migration utilities                                    | [![npm version](https://img.shields.io/npm/v/@storyblok/migrations?color=8d60ff&label=%20)](https://www.npmjs.com/package/@storyblok/migrations)                       | [![npm downloads](https://img.shields.io/npm/dm/@storyblok/migrations?color=8d60ff&label=%20)](https://www.npmjs.com/package/@storyblok/migrations)                       |

### Framework Integrations

| Package                                | Description               | Version                                                                                                                                    | Downloads                                                                                                                                     |
| -------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| [@storyblok/react](packages/react)     | React SDK for Storyblok   | [![npm version](https://img.shields.io/npm/v/@storyblok/react?color=8d60ff&label=%20)](https://www.npmjs.com/package/@storyblok/react)     | [![npm downloads](https://img.shields.io/npm/dm/@storyblok/react?color=8d60ff&label=%20)](https://www.npmjs.com/package/@storyblok/react)     |
| [@storyblok/vue](packages/vue)         | Vue SDK for Storyblok     | [![npm version](https://img.shields.io/npm/v/@storyblok/vue?color=8d60ff&label=%20)](https://www.npmjs.com/package/@storyblok/vue)         | [![npm downloads](https://img.shields.io/npm/dm/@storyblok/vue?color=8d60ff&label=%20)](https://www.npmjs.com/package/@storyblok/vue)         |
| [@storyblok/nuxt](packages/nuxt)       | Nuxt SDK for Storyblok    | [![npm version](https://img.shields.io/npm/v/@storyblok/nuxt?color=8d60ff&label=%20)](https://www.npmjs.com/package/@storyblok/nuxt)       | [![npm downloads](https://img.shields.io/npm/dm/@storyblok/nuxt?color=8d60ff&label=%20)](https://www.npmjs.com/package/@storyblok/nuxt)       |
| [@storyblok/svelte](packages/svelte)   | Svelte SDK for Storyblok  | [![npm version](https://img.shields.io/npm/v/@storyblok/svelte?color=8d60ff&label=%20)](https://www.npmjs.com/package/@storyblok/svelte)   | [![npm downloads](https://img.shields.io/npm/dm/@storyblok/svelte?color=8d60ff&label=%20)](https://www.npmjs.com/package/@storyblok/svelte)   |
| [@storyblok/astro](packages/astro)     | Astro SDK for Storyblok   | [![npm version](https://img.shields.io/npm/v/@storyblok/astro?color=8d60ff&label=%20)](https://www.npmjs.com/package/@storyblok/astro)     | [![npm downloads](https://img.shields.io/npm/dm/@storyblok/astro?color=8d60ff&label=%20)](https://www.npmjs.com/package/@storyblok/astro)     |
| [@storyblok/angular](packages/angular) | Angular SDK for Storyblok | [![npm version](https://img.shields.io/npm/v/@storyblok/angular?color=8d60ff&label=%20)](https://www.npmjs.com/package/@storyblok/angular) | [![npm downloads](https://img.shields.io/npm/dm/@storyblok/angular?color=8d60ff&label=%20)](https://www.npmjs.com/package/@storyblok/angular) |

### Utilities

| Package                                                            | Description                                                     | Version                                                                                                                                                                | Downloads                                                                                                                                                                 |
| ------------------------------------------------------------------ | --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [@storyblok/richtext](packages/richtext)                           | Rich Text Renderer for Storyblok                                | [![npm version](https://img.shields.io/npm/v/@storyblok/richtext?color=8d60ff&label=%20)](https://www.npmjs.com/package/@storyblok/richtext)                           | [![npm downloads](https://img.shields.io/npm/dm/@storyblok/richtext?color=8d60ff&label=%20)](https://www.npmjs.com/package/@storyblok/richtext)                           |
| [@storyblok/live-preview](packages/live-preview)                   | Live preview integration                                        | [![npm version](https://img.shields.io/npm/v/@storyblok/live-preview?color=8d60ff&label=%20)](https://www.npmjs.com/package/@storyblok/live-preview)                   | [![npm downloads](https://img.shields.io/npm/dm/@storyblok/live-preview?color=8d60ff&label=%20)](https://www.npmjs.com/package/@storyblok/live-preview)                   |
| [@storyblok/experiments](packages/experiments)                     | A/B testing utilities for the experiments API                   | [![npm version](https://img.shields.io/npm/v/@storyblok/experiments?color=8d60ff&label=%20)](https://www.npmjs.com/package/@storyblok/experiments)                     | [![npm downloads](https://img.shields.io/npm/dm/@storyblok/experiments?color=8d60ff&label=%20)](https://www.npmjs.com/package/@storyblok/experiments)                     |
| [@storyblok/accessibility-checker](packages/accessibility-checker) | Accessibility checks for the Visual Editor                      | [![npm version](https://img.shields.io/npm/v/@storyblok/accessibility-checker?color=8d60ff&label=%20)](https://www.npmjs.com/package/@storyblok/accessibility-checker) | [![npm downloads](https://img.shields.io/npm/dm/@storyblok/accessibility-checker?color=8d60ff&label=%20)](https://www.npmjs.com/package/@storyblok/accessibility-checker) |
| [@storyblok/region-helper](packages/region-helper)                 | A helper package to handle Storyblok APIs in different regions. | [![npm version](https://img.shields.io/npm/v/@storyblok/region-helper?color=8d60ff&label=%20)](https://www.npmjs.com/package/@storyblok/region-helper)                 | [![npm downloads](https://img.shields.io/npm/dm/@storyblok/region-helper?color=8d60ff&label=%20)](https://www.npmjs.com/package/@storyblok/region-helper)                 |

### Tools

| Package                                        | Description                                                       | Version                                                                                                                                            | Downloads                                                                                                                                             |
| ---------------------------------------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| [storyblok](packages/cli)                      | A powerful CLI tool to improve the DX of your Storyblok projects. | [![npm version](https://img.shields.io/npm/v/storyblok?color=8d60ff&label=%20)](https://www.npmjs.com/package/storyblok)                           | [![npm downloads](https://img.shields.io/npm/dm/storyblok?color=8d60ff&label=%20)](https://www.npmjs.com/package/storyblok)                           |
| [@storyblok/lint-config](packages/lint-config) | Shared Oxlint configuration                                       | [![npm version](https://img.shields.io/npm/v/@storyblok/lint-config?color=8d60ff&label=%20)](https://www.npmjs.com/package/@storyblok/lint-config) | [![npm downloads](https://img.shields.io/npm/dm/@storyblok/lint-config?color=8d60ff&label=%20)](https://www.npmjs.com/package/@storyblok/lint-config) |

## 🛠️ Development

### Prerequisites

- Node.js (version in [`.nvmrc`](.nvmrc))
- pnpm (v10 or later)
- Git

### Setup

1. Clone the repository:

   ```bash
   git clone https://github.com/storyblok/monoblok.git
   cd monoblok
   ```

2. Install dependencies:
   ```bash
   pnpm install
   ```

### Package management

This repository uses pnpm workspaces (configured in the root `package.json`) for dependency
management.

```bash
# Install dependencies
pnpm install

# Add a dependency to a specific package
pnpm add <package> --filter @storyblok/react

# Run a script in a specific package
pnpm --filter @storyblok/react <script>
```

### Tooling

Packages share a unified toolchain via [Vite+](https://viteplus.dev) (`vp` CLI):

- `vp pack` / `vp build` for bundling (tsdown / Vite under the hood)
- `vp test` for testing (Vitest)
- `vp lint` for linting (Oxlint via `@storyblok/lint-config`)
- `vp fmt` for formatting (Oxfmt)

Framework-specific builders (Angular CLI, Nuxt module builder, svelte-package) are kept where Vite+
doesn't apply.

### Common commands

NX orchestrates tasks across the monorepo with caching and affected-only execution:

```bash
# Build all packages (the blueprints are left out, CI builds the affected ones)
pnpm build

# Build a specific package
pnpm nx build @storyblok/react

# Run all tests (or affected only)
pnpm test
pnpm nx affected --target=test

# Lint, format, type-check the whole repo
pnpm lint
pnpm format
pnpm test:types

# Watch-build a single package while developing
pnpm --filter @storyblok/react dev

# Re-run a package's tests on change
pnpm --filter @storyblok/migrations test:watch

# Show the dependency graph
pnpm nx graph
```

For more advanced NX usage:

- [NX Documentation](https://nx.dev/docs)
- [NX Cache](https://nx.dev/concepts/how-caching-works)
- [NX Affected](https://nx.dev/concepts/affected)
- [NX Project Configuration](https://nx.dev/concepts/project-configuration)

### Repository administration

For repository administrators, the internal `monoblok` CLI helps manage the monorepo (license
checks, migration helpers, etc.). See [`tools/monoblok`](tools/monoblok) for details.

## 📄 Versioning

The packages in this repository follow [Semantic Versioning](https://semver.org/). Before you
upgrade a package to a new major version, read its migration guide in the
[Storyblok documentation](https://www.storyblok.com/docs).

## 📄 Contributing

We welcome contributions! Please see our [Contributing Guide](CONTRIBUTING.md) for details on:

- Code style and standards
- Pull request process
- Development workflow
- Testing requirements

## 📄 License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

## 🔗 Links

- [Storyblok Documentation](https://www.storyblok.com/docs)
- [Storyblok Website](https://www.storyblok.com)
- [Storyblok Status](https://status.storyblok.com)
- [Storyblok GitHub Organization](https://github.com/storyblok)
