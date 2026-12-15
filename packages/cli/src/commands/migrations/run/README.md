# Migrations Run Command

The `migrations run` command allows you to execute migrations on stories in your Storyblok space. It
runs two kinds of migration files from the same directory:

- **Migration functions:** `.js` files that default-export a function called for each block of one
  component.
- **Content migrations:** `.ts`, `.js`, or `.mjs` files named `<number>-<name>` that default-export
  `defineMigration()` from `@storyblok/schema`. A `.js` file is told apart by its default export.
  The command warns about files such as `hello.ts` whose names don't match the pattern, since they
  never run.

Migration functions run first, then content migrations in the order of their numeric prefix.

> [!NOTE] Before running migrations, you must create them by running the `migrations generate`
> command. See [migrations generate](./generate/README.md) for more details.

> [!NOTE] When running a migration, a snapshot of the story's content will be automatically created
> in the `.storyblok/migrations/{spaceId}/rollbacks` directory with a timestamp. These can be used
> to rollback changes if needed.

## Basic Usage

```bash
storyblok migrations run --space YOUR_SPACE_ID
```

This will run all migrations found in:

```
.storyblok/
└── migrations/
    └── YOUR_SPACE_ID/
        ├── hero.js
        ├── feature.js
        └── ...
```

## Run a Single Component Migration

```bash
storyblok migrations run COMPONENT_NAME --space YOUR_SPACE_ID
```

This will run migrations for the specified component:

```
.storyblok/
└── migrations/
    └── YOUR_SPACE_ID/
        └── COMPONENT_NAME.js
```

## Options

| Option                     | Description                                                                                                                                                                                     | Default                 |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| `-s, --space <space>`      | (Required) The ID of the space to run migrations on                                                                                                                                             | -                       |
| `-f, --from <from>`        | Source space ID to read migration files from (useful for multi-space workflows where migrations are created in one space and applied to others)                                                 | Same as `--space`       |
| `--fi, --filter <filter>`  | Glob pattern to filter migrations by file name or component name (e.g., "hero*" will match all migrations for components starting with "hero")                                                  | -                       |
| `-d, --dry-run`            | Preview changes without applying them to Storyblok                                                                                                                                              | `false`                 |
| `-q, --query <query>`      | Filter stories by content attributes using Storyblok filter query syntax (e.g., `--query="[highlighted][in]=true"`)                                                                             | -                       |
| `--starts-with <path>`     | Filter stories by path (e.g., `--starts-with="/en/blog/"`)                                                                                                                                      | -                       |
| `--schema <entry-file>`    | Check the named content migration against this schema entry file instead of its `.before.ts` snapshot                                                                                           | -                       |
| `--no-validate`            | Skip checking content migrations against their `.before.ts` snapshots                                                                                                                           | -                       |
| `--releases <releases>`    | Also migrate the content of pending releases: `all`, or a comma-separated list of release IDs. Release content is never published                                                               | -                       |
| `--allow-pending-releases` | Run while releases are pending that `--releases` doesn't select; the command refuses otherwise                                                                                                  | `false`                 |
| `--publish <publish>`      | Publication mode: `all` (publish all stories), `published` (only publish stories that were already published), or `published-with-changes` (only publish stories that have unpublished changes) | -                       |
| `-p, --path <path>`        | Custom path to read migration files from                                                                                                                                                        | `.storyblok/migrations` |

## Examples

1. Run all migrations:

```bash
storyblok migrations run --space 12345
```

2. Run migrations for a specific component:

```bash
storyblok migrations run hero --space 12345
```

3. Run migrations with a filter:

```bash
storyblok migrations run --space 12345 --filter "hero*"
```

4. Preview changes without applying them:

```bash
storyblok migrations run --space 12345 --dry-run
```

5. Run migrations and publish all stories:

```bash
storyblok migrations run --space 12345 --publish all
```

6. Run migrations and only publish stories that were already published:

```bash
storyblok migrations run --space 12345 --publish published
```

7. Run migrations and only publish stories that have unpublished changes:

```bash
storyblok migrations run --space 12345 --publish published-with-changes
```

8. Run migrations on stories in a specific path:

```bash
storyblok migrations run --space 12345 --starts-with "/en/blog/"
```

9. Run migrations on stories matching a query:

```bash
storyblok migrations run --space 12345 --query "[highlighted][in]=true"
```

10. Run migrations on the main content and the content of every pending release:

```bash
storyblok migrations run --space 12345 --releases all
```

11. Run migrations from a different space (cross-space workflow):

```bash
# Generate migrations against your DEV space
storyblok migrations generate hero --space 11111

# Apply those same migrations to STAGING
storyblok migrations run hero --space 22222 --from 11111

# Apply to PRODUCTION
storyblok migrations run hero --space 33333 --from 11111
```

## File Structure

The command reads from the following file structure:

```
{path}/
└── migrations/
    └── {spaceId}/
        ├── {componentName1}.js
        ├── {componentName2}.js
        └── ...
```

Where:

- `{path}` is the base path (default: `.storyblok`)
- `{spaceId}` is your Storyblok space ID
- `{componentName}` is the name of the component

A component whose name is not a valid, unambiguous file name is stored under a rewritten name with a
short digest appended, for example `hero:v2` as `hero_v2-c07e5b.js`. See the `migrations generate`
README for the mapping. Both the component argument and `--filter` accept the component name, so
`--filter "hero:v2*"` selects that file without you having to know its generated name.

Files generated before component names were mapped to file names carry the component name verbatim.
They are still applied, and the command names them so you can regenerate them.

## Notes

- The space ID is required
- The command will:
  - Read all migration files (or filtered by component/filter)
  - Find stories that use the components
  - Apply the migrations to the stories
  - Update the stories in Storyblok (unless `--dry-run` is used)
  - Create a snapshot of each story's content in `.storyblok/migrations/{spaceId}/rollbacks` with a
    timestamp for potential rollbacks
- Use `--from` to read migration files from a different space's directory — this is useful for
  DEV/STAGING/PRODUCTION workflows where you create migrations once and apply them across spaces
- Use `--dry-run` to preview changes before applying them
- Use `--publish` to control which stories are affected
- Use `--starts-with` and `--query` to filter which stories are affected
- The component argument also selects the content migration with that name, and `--filter` also
  matches content migration names
- A content migration run is recorded as block patches in
  `.storyblok/migrations/{spaceId}/rollbacks`, so `migrations rollback` can restore the changed
  blocks only
- Every run reruns every content migration. The command first checks each op against the space's
  blocks and skips, with a warning, an op a later schema push superseded
- A content migration stays pending until a run covers every story it matches. A run scoped with
  `--starts-with` or `--query`, or one that left stories refused, unread, or unwritten, is recorded
  as partial
- The command refuses to run while a release is pending, since deploying the release overwrites the
  migrated stories. Pass `--releases` to migrate the content of pending releases in the same run. It
  writes a release's content only for stories the release holds, never publishes it, and records it
  for `migrations rollback`. `--query` matches the main content of a story, not its release content
