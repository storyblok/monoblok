# Migrations Rollback Command

The `migrations rollback` command allows you to revert migrations that were previously applied to
stories in your Storyblok space.

> [!NOTE] Before rolling back migrations, you need to have run migrations first using the
> `migrations run` command. This ensures that rollback snapshots are available in the
> `.storyblok/migrations/{spaceId}/rollbacks` directory. See [migrations run](./run/README.md) for
> more details.

## Basic Usage

```bash
# Roll back the most recent content migration run
storyblok migrations rollback --space YOUR_SPACE_ID

# Roll back a content migration run or a rollback file, as `migrations list` prints it
storyblok migrations rollback RUN --space YOUR_SPACE_ID
```

A content migration run is rolled back block by block: blocks with fields changed since the run are
left as they are unless you pass `--force`. A rollback file of migration functions restores whole
stories. A content migration run that changed no stories has nothing to roll back: the command
passes over it by default and says so when you name it.

Before it writes, a content migration rollback warns about restored blocks and fields the space's
schema no longer defines, such as a block a later schema push renamed, and restores the stories
anyway. Run `storyblok schema rollback` or push the schema as it was before the run to define them
again.

This will rollback the specified migration file:

```
.storyblok/
└── migrations/
    └── YOUR_SPACE_ID/
        └── rollbacks/
            └── MIGRATION_FILE.json
```

## Options

| Option                     | Description                                                      | Default                 |
| -------------------------- | ---------------------------------------------------------------- | ----------------------- |
| `-s, --space <space>`      | (Required) The ID of the space to rollback migrations in         | -                       |
| `--force`                  | Overwrite blocks changed since a content migration run           | `false`                 |
| `--allow-pending-releases` | Roll back while releases are pending that the run didn't migrate | `false`                 |
| `-p, --path <path>`        | Custom path to read migration files from                         | `.storyblok/migrations` |

A run made with `--releases` also restores the content of those releases. The command skips a
release that was deployed or deleted since the run, and a story the release no longer holds. A
deployed release replaced the content of the stories it held, so the command doesn't restore those
stories either: a recorded run reports their blocks as changed since the run, and a rollback file
skips them and exits with an error.

## Examples

1. Rollback a specific migration:

```bash
storyblok migrations rollback migration-component.1746452866186.json --space 12345
```

## File Structure

The command reads from the following file structure:

```
{path}/
└── migrations/
    └── {spaceId}/
        └── rollbacks/
            └── {migrationFile}.json
```

Where:

- `{path}` is the base path (default: `.storyblok`)
- `{spaceId}` is your Storyblok space ID
- `{migrationFile}` is the name of the migration file to rollback

## Notes

- The space ID is required
- The migration file name is required
- The command will:
  - Read the rollback data from the specified file
  - Restore each story to its original state
  - Update the stories in Storyblok
