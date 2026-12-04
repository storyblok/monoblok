# Release Process

This document details the release process for Storyblok packages in the monorepo.

## Overview

The release process is split into two main steps:

1. **Versioning**: Increment versions and create version commits
2. **Publishing**: Build and publish packages to npm with appropriate distribution tags

This separation allows for better control and review of version changes before they are published.

## Version Plans

Versions and release notes come from **version plans**, not from commit messages. A version plan is
a Markdown file in `.nx/version-plans/` that names the packages a change releases, the bump for each
one, and the changelog entry. Add one in the same PR as the change:

```bash
pnpm nx release plan
```

The command asks which packages and which bump, and writes a file like this, which you can edit:

```markdown
---
"@storyblok/react": patch
"storyblok": minor
---

Fix `StoryblokPreview` re-rendering twice on the first bridge event.

The bridge now subscribes once per page. If you worked around this by memoizing the story yourself,
you can remove that code.
```

- The first line becomes the changelog entry. The rest is indented under it, so it can explain
  migrations, breaking changes and examples in full.
- Quote scoped package names. YAML does not accept a key that starts with `@`.
- `patch`, `minor` and `major` set the bump on stable branches (`main` and maintenance branches).
  `major` entries are listed under breaking changes.
- On prerelease branches (`alpha`, `beta`, `next`, `rc`) use `prerelease`, `prepatch`, `preminor` or
  `premajor`. nx does not combine `--preid` with a plan's bump, so a `patch` plan on `rc` would
  release a stable version. See [Prerelease bumps](#prerelease-bumps).
- One plan can cover several packages, and a package can appear in several plans. The largest bump
  wins, and every plan adds its own entry.
- `pnpm release` deletes the plans it used in the release commit.

Changes that consumers can't observe (tests, docs, playgrounds, tooling, CI, internal refactors)
need no plan. CI enforces this with the **Version plans** workflow:

- `nx release plan:check` fails when a PR changes a published package without a plan. Files matching
  `release.versionPlans.ignorePatternsForPlanCheck` in `nx.json` (tests, Markdown, playgrounds) do
  not count as changes.
- `tools/version-plans-guard.mjs` fails when a plan's bump does not fit the PR's target branch.
- For a source change that should not be released, such as an internal refactor, add the
  `no-version-plan` label to the PR.

Commit messages still follow conventional commits (commitlint enforces them), but they no longer
decide versions or release notes.

### Prerelease Bumps

With version plans, nx applies the plan's bump as written and ignores `--preid`:

| Current version | Plan bump    | Branch | Result       |
| --------------- | ------------ | ------ | ------------ |
| `8.0.0`         | `patch`      | `rc`   | `8.0.1` ⚠️   |
| `8.0.0`         | `prepatch`   | `rc`   | `8.0.1-rc.0` |
| `8.0.0-rc.2`    | `prerelease` | `rc`   | `8.0.0-rc.3` |
| `8.0.0-rc.2`    | `patch`      | `rc`   | `8.0.0` ⚠️   |
| `8.0.0-rc.2`    | `major`      | `main` | `8.0.0`      |

`pnpm release` and the **Version plans** workflow both reject the ⚠️ cases. `pnpm release` checks
before running nx, because nx commits, tags, pushes and creates the GitHub release in one step.

## Prerequisites

### GitHub Personal Access Token Setup

To perform releases that create GitHub releases, you need to configure a GitHub personal access
token locally:

1. **Create a Personal Access Token**:
   - Go to
     [GitHub Settings > Developer settings > Personal access tokens > Tokens (classic)](https://github.com/settings/tokens)
   - Click "Generate new token" → "Generate new token (classic)"
   - Give it a descriptive name (e.g., "Monoblok Releases")
   - Set an expiration date
   - Select the following scopes:
     - `repo` (Full control of private repositories)
     - `write:packages` (Upload packages to GitHub Package Registry)
   - Click "Generate token"
   - **Copy the token immediately** (you won't be able to see it again)

2. **Configure the Token Locally**:

   Add the token to your shell environment. Choose one of these methods:

   **Option A: Add to your shell profile** (recommended for permanent setup):

   ```bash
   # For bash (~/.bashrc or ~/.bash_profile)
   echo 'export GITHUB_TOKEN="your_token_here"' >> ~/.bashrc
   source ~/.bashrc

   # For zsh (~/.zshrc)
   echo 'export GITHUB_TOKEN="your_token_here"' >> ~/.zshrc
   source ~/.zshrc
   ```

   **Option B: Set for current session only**:

   ```bash
   export GITHUB_TOKEN="your_token_here"
   ```

3. **Verify the Token**:
   ```bash
   echo $GITHUB_TOKEN
   ```

**Note**: Never commit your token to the repository. The token is only needed locally when running
`nx release` commands that create GitHub releases.

## Versioning

There are two ways to handle versioning, depending on your needs:

### Full Release (with GitHub Release)

To create a release with automatic version increments and a GitHub release, use the dedicated
release script:

```bash
pnpm release
```

This script will:

- Check that you're on a release branch (`main`, `alpha`, `beta`, `next`, or `rc`)
- Check for uncommitted changes
- Fetch the latest changes from remote
- Verify you're up to date with the remote branch
- Run `nx release --skip-publish` to:
  - Read the version plans in `.nx/version-plans/`
  - Determine version bumps from them
  - Delete the used plans and create version commits
  - Create git tags
  - Push changes to the repository
  - Generate changelogs
  - Create a GitHub release

**Important**: The script enforces these prerequisites automatically. If any check fails, it will
provide clear instructions on how to fix the issue before proceeding.

### Pre-release Versions (alpha, beta, next)

To release a pre-release version (e.g., for testing before stable release):

1. **Create or switch to a pre-release branch**:

   ```bash
   git checkout -b alpha   # or beta, next, rc
   # Or if branch exists:
   git checkout alpha
   ```

2. **Make your changes with a version plan** that uses a prerelease bump (`prerelease`, `prepatch`,
   `preminor` or `premajor`):

   ```bash
   pnpm nx release plan prerelease --projects=@storyblok/astro
   git add .
   git commit -m "feat(astro): add new feature"
   git push origin alpha
   ```

3. **Run the release script**:

   ```bash
   pnpm release
   ```

   This will bump versions with the pre-release suffix (e.g., `1.0.0-alpha.0`, `1.0.0-rc.0`).

4. **Publish via GitHub Actions**:
   - Go to **Actions** → **Publish** workflow
   - Click **Run workflow** and select your pre-release branch
   - Packages will be published with the branch name as the npm tag

#### Supported Pre-release Channels by Package

Each package's `release.branches` in its `package.json` is the source of truth for which branches it
may release from. Packages without a `release.branches` field release from every release branch
(`main`, `alpha`, `beta`, `next`).

The gate is enforced in three places:

1. `pnpm release` skips ineligible packages when creating version commits and tags.
2. `pnpm release` also **aborts after the `nx release` step** if an ineligible package's `version`
   was bumped anyway. This guards against a regression where nx release version would silently bump
   alpha-only packages, leaving downstream `workspace:^` references resolving against versions that
   would never be published (see the "Alpha-only packages and downstream consumers" note below).
3. The **Publish** workflow re-computes the eligible list from `release.branches` before running
   `nx release publish`. This means raw flows like `pnpm nx release version` — which bypass
   `pnpm release` — still cannot accidentally publish an ineligible package to npm, because the
   workflow will filter them out.

To keep a package out of stable releases, omit `"main"` from its `release.branches`. To promote an
alpha-only package to stable, add `"main"` back.

| Package                 | Channels                                      |
| ----------------------- | --------------------------------------------- |
| `@storyblok/astro`      | `main`, `alpha`, `next`                       |
| `@storyblok/nuxt`       | `main`, `next`                                |
| `@storyblok/react`      | `main`, `rc`                                  |
| `storyblok-js-client`   | `main`, `beta`, `next`                        |
| `@storyblok/migrations` | `alpha` only — stable disabled until promoted |

#### Alpha-only packages and downstream consumers

Marking a package alpha-only (`release.branches: [{ name: "alpha", prerelease: true }]`) freezes its
stable version on npm, but does **not** prevent nx from bumping the package's `version` field on
`main` if a version plan on `main` names it. Downstream consumers that reference the alpha-only
package via `workspace:^` will then publish tarballs carrying a caret range built from the bumped
version, which was never published. If nothing on npm satisfies that range, anyone installing the
consumer gets an `ETARGET` failure.

The caret changes how this fails, not whether it fails. An exact pin broke loudly on a version that
did not exist. A range breaks the same way when no published version satisfies it, but resolves
quietly to some _other_ version when one happens to be in range, which is harder to spot. Both
outcomes are wrong, so the guard below still matters.

Two mitigations are in place:

1. **Keep breaking changes on the `alpha` branch.** If an alpha-only package is undergoing a
   breaking rewrite, do the rewrite work on `alpha` and keep `main` at the last stable state until
   it is ready to promote. Don't let main accumulate changes to an alpha-only package's source.
2. **The `pnpm release` guard** (see item 2 above) catches the case where main has accidentally
   accumulated bump-worthy commits for an alpha-only package and aborts before the release is
   pushed. If the guard fires, follow the recovery instructions it prints (typically
   `git reset --hard <base-sha>` and removing the package from the offending version plans).

The original incident that motivated this guard is commit `f824b398e` (April 2026), which produced
broken `@storyblok/angular@0.1.6` and `storyblok@4.16.9` tarballs on npm latest.

#### Promoting Pre-release to Stable

Once a pre-release is ready:

```bash
git checkout main
git merge alpha   # or beta, next
pnpm nx release plan major --projects=@storyblok/astro   # any stable bump graduates the prerelease
git push origin main
pnpm release
# Then run Publish workflow on main
```

The merge brings the prerelease version (e.g. `8.0.0-rc.2`) to `main`. A stable bump on a prerelease
version drops the suffix, so `patch`, `minor` and `major` all give `8.0.0`. Use `major` for a new
major version so the entry is listed under breaking changes.

Plans used on the prerelease branch were deleted there, so the stable release notes contain only
this plan. Write it as the summary of the release, or link to the prerelease notes.

### Silent Versioning (without GitHub Release)

For release candidates or silent releases, use the version command:

```bash
pnpm nx release version
```

This will:

- Read the version plans in `.nx/version-plans/`
- Determine version bumps from them
- Create version commits
- Create git tags
- Push changes to the repository
- Generate changelogs
- Skip creating a GitHub release

### Manual Versioning

To create a release with a specific version:

````bash
# With GitHub release
pnpm nx release 1.2.3 --skip-publish

# Without GitHub release
pnpm nx release version 1.2.3

### Advanced Release Options

The release script (`pnpm release`) supports several advanced options for more granular control:

#### Usage Examples

```bash
# Specify a version explicitly
pnpm release --version=0.1.0

# Filter to specific projects
pnpm release --projects=@storyblok/astro

# Mark as first release
pnpm release --first-release

# Combine options (order does not matter)
pnpm release --version=0.1.0 --projects=@storyblok/astro --first-release --dry-run
````

#### Option Reference

| Option             | Description                                                       | Example                                |
| ------------------ | ----------------------------------------------------------------- | -------------------------------------- |
| `--version`        | Set the release version (e.g., 1.2.3). Takes priority if present. | `--version=1.2.3` or `--version 1.2.3` |
| positional version | Version as first argument (if `--version` not used).              | `pnpm release 1.2.3`                   |
| `--projects`       | Only release the specified project(s).                            | `--projects=@storyblok/astro`          |
| `--first-release`  | Mark this as the first release for the project(s).                | `--first-release`                      |
| `--dry-run`, `-d`  | Run the release in dry-run mode (no changes made).                | `--dry-run` or `-d`                    |

You can combine these options as needed. The script will always place the version (if specified)
immediately after `pnpm nx release` in the underlying command.

````

### Version Bumps

Version increments come from version plans. See [Version Plans](#version-plans).

## Publishing

After versioning and pushing your changes:

1. Go to the GitHub Actions tab
2. Select the "Publish" workflow
3. Click "Run workflow"
4. Select the branch where you pushed your version commit
5. Click "Run workflow"

The publish workflow will:
- Build all packages
- Handle workspace dependencies
- Publish to npm with the appropriate distribution tag:
  - `main` branch → `latest` tag
  - `next` branch → `next` tag
  - `beta` branch → `beta` tag
  - `alpha` branch → `alpha` tag
  - `rc` branch → `rc` tag

## Workspace Dependencies

Published packages reference each other with the `workspace:^` protocol:

```json
"dependencies": {
  "@storyblok/js": "workspace:^"
}
```

Locally, pnpm links these to the package in the monorepo. At pack time, `pnpm publish` replaces the
protocol with a caret range built from the dependency's current version, so a tarball built while
`@storyblok/js` sits at 6.3.1 carries `"@storyblok/js": "^6.3.1"`. Consumers then receive patches
and minors of that dependency on their next install.

nx never rewrites the specifier in the source manifest, because `release.version` sets
`preserveLocalDependencyProtocols: true` in `nx.json`. Keep that setting. Without it,
`nx release version` replaces every `workspace:^` with a literal resolved version inside the release
commit, and consumers are back to exact pins that only refresh when the dependent is released again.

Two rules follow:

- **Runtime sections** (`dependencies`, `peerDependencies`, `optionalDependencies`) of published
  packages use `workspace:^`.
- **`devDependencies`** keep `workspace:*`. Consumers never install them, so the range never reaches
  anyone, and `*` stays the clearest way to say "whatever is in the workspace".

Run `pnpm check:workspace-protocol` to verify both rules. CI runs it on every build.

### Caret Ranges on Pre-release Channels

A caret range is resolved at install time against whatever npm offers, which interacts awkwardly with
pre-release versions. When a package is packed while its workspace dependency sits at a pre-release
version, the published range looks like `^7.8.0-next.0`, and semver reads that as
`>=7.8.0-next.0 <8.0.0`. Stable `7.8.0` and `7.9.0` both satisfy it.

An artifact published from `next` can therefore resolve a **stable** dependency rather than the
pre-release it was built against, and two installs of the same artifact on different days can end up
with different trees.

This affects any edge where a package **and** its workspace dependency both release from the same
pre-release channel, because only then is the dependency at a pre-release version when the dependent
is packed. `storyblok` (the CLI), `@storyblok/angular`, `@storyblok/migrations`, and
`@storyblok/astro` all have such edges today. A dependency that releases from `main` only is never at
a pre-release version, so its published range is an ordinary caret and this does not apply, which is
why `@storyblok/nuxt` and its `@storyblok/vue` dependency are unaffected.

This is accepted rather than solved. Pre-release consumers are already opted into instability, and
the alternatives (per-branch specifier overrides, publish-time channel checks) cost more than the
risk. If a pre-release branch genuinely needs a dependency version that stable does not have, pin
that single edge to an exact version on that branch instead of relying on the caret.

## Distribution Tags

Users can install specific versions using the appropriate tag:

```bash
# Latest stable version
npm install @storyblok/package

# Next version
npm install @storyblok/package@next

# Beta version
npm install @storyblok/package@beta

# Alpha version
npm install @storyblok/package@alpha

# RC version
npm install @storyblok/package@rc
````

## Release Branches

The repository uses different branches for different types of releases:

- `main`: Stable releases
- `next`: Next version releases
- `beta`: Beta releases
- `alpha`: Alpha releases
- `rc`: Release candidate releases

Each branch corresponds to a specific npm distribution tag, ensuring users can install the
appropriate version for their needs.

## Best Practices

1. Always use `pnpm release` to ensure you're on a release branch with the latest changes
2. Review version commits before pushing
3. Ensure all tests pass before publishing
4. Add a version plan to every PR that changes a published package
5. Document breaking changes and migrations in full in the version plan
6. Test the published package before announcing the release
7. Use `nx release version` for release candidates or when you don't want to create a GitHub release
8. Use `pnpm release` for full releases that should be announced via GitHub

## Troubleshooting

### Failed GitHub Release Creation

If the release process fails to create a GitHub release, you can create it manually:

#### Option 1: Using GitHub CLI

```bash
# List recent tags to find your release tag
git tag --sort=-creatordate | head -5

# Create a GitHub release for a specific tag
gh release create v1.2.3 --title "v1.2.3" --notes "Release notes here"

# Or generate notes automatically from commits
gh release create v1.2.3 --generate-notes
```

#### Option 2: Using GitHub Web Interface

1. Go to your repository on GitHub
2. Click on "Releases" in the right sidebar
3. Click "Draft a new release"
4. Click "Choose a tag" and select the tag created by the release process (e.g., `v1.2.3`)
5. Set the release title (usually the version number, e.g., `v1.2.3`)
6. **Generate release notes**:
   - Click "Generate release notes" button to automatically create notes from commits between tags
   - Or manually add release notes by copying from CHANGELOG.md
   - Edit the generated notes as needed to highlight important changes
7. Select "Set as the latest release" if this is a stable release
8. Click "Publish release"

**Tip**: The "Generate release notes" feature automatically categorizes commits and credits
contributors, which can save time compared to manually writing notes.

### Failed Version Commit/Tag Push

If versioning succeeded locally but failed to push:

```bash
# Check what tags exist locally but not on remote
git tag -l | while read tag; do
  if ! git ls-remote --tags origin | grep -q "refs/tags/$tag"; then
    echo "$tag (not pushed)"
  fi
done

# Push tags manually
git push origin --tags

# Push version commits
git push origin main  # or your target branch
```

### Failed Versioning Process

If `pnpm release` or `nx release version` fails partway through:

1. **Check what was completed**:

   ```bash
   # Check if version commits were created
   git log --oneline -5

   # Check if tags were created locally
   git tag --sort=-creatordate | head -5

   # Check if changes were pushed
   git status
   ```

2. **Complete the process manually**:

   ```bash
   # If versions were bumped but not committed
   git add .
   git commit -m "chore(release): publish"

   # If commits exist but tags weren't created
   # Check package.json files for new versions, then create tags
   git tag v1.2.3

   # If tags exist but weren't pushed
   git push origin main --tags
   ```

3. **If the release process partially completed**:
   - Check CHANGELOG.md files to see if they were updated
   - Verify package.json versions were incremented
   - Complete any missing steps manually using the commands above

### Rollback a Failed Release

If you need to undo a release:

```bash
# Delete the local tag
git tag -d v1.2.3

# Delete the remote tag
git push origin :refs/tags/v1.2.3

# Delete the GitHub release (using gh CLI)
gh release delete v1.2.3

# Revert the version commits
git revert HEAD~1  # adjust the number based on commits to revert
git push origin main
```

### Common Error Messages

- **"You must be on a release branch"**: Switch to `main`, `alpha`, `beta`, `next`, or `rc` branch
- **"GITHUB_TOKEN not found"**: Set up your GitHub token as described in Prerequisites
- **"No changes were detected within version plans"**: There is no version plan for that package in
  `.nx/version-plans/`. Add one with `pnpm nx release plan`
- **"Version plans do not match the release branch"**: A plan uses a stable bump on a prerelease
  branch, or the other way round. See [Prerelease Bumps](#prerelease-bumps)
- **"Authentication failed"**: Check your NPM_TOKEN and GITHUB_TOKEN credentials
- **"Tag already exists"**: The version has already been tagged. Use `git tag -d <tag>` to delete if
  needed
