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

| Option                     | Description                                                                                                | Default                 |
| -------------------------- | ---------------------------------------------------------------------------------------------------------- | ----------------------- |
| `-s, --space <space>`      | (Required) The ID of the space to rollback migrations in                                                   | -                       |
| `--force`                  | Overwrite blocks changed since a content migration run                                                     | `false`                 |
| `--allow-pending-releases` | Roll back while releases are pending that the run didn't migrate, or that now hold stories the run changed | `false`                 |
| `-p, --path <path>`        | Custom path to read migration files from                                                                   | `.storyblok/migrations` |

## Releases

A run made with `--releases` also rolls back the content of those releases, whether you roll back a
content migration run or a rollback file. The command never publishes release content. What it does
depends on what became of each release since the run:

- **Pending:** The command restores the release's version of each story in the release. It skips a
  story the release no longer holds, since writing it would add the story back to the release.
- **Deployed:** Deploying replaced the content of each story the release held with the release's
  version. The command restores the main content (draft) of those stories from what the release held
  before the run, not from their main content before the run, and warns about it. It leaves stories
  whose release version the run didn't change as the release deployed them. The command doesn't
  publish the restored stories, so their published version keeps the deployed content until you
  publish them. If more than one deployed release held the same story, the command doesn't roll that
  story back and warns with the story IDs.
- **Deleted:** The command doesn't restore the release's versions and warns with the story IDs. The
  API can't tell whether the release was deployed before it was deleted. When rolling back a
  rollback file, the command restores the main content (draft) of the stories the release held but
  doesn't publish them, since a deploy may have made other content live, and warns with the story
  IDs. Stories the release didn't hold are restored and published as usual. When rolling back a
  content migration run, the command restores the main content as usual; values a deploy changed
  show as changed since the run and are left as they are.
- **Unknown:** If the release check fails, the command doesn't roll back the stories the release
  held, since it may have been deployed. It warns, exits with an error, and keeps the run open, so
  running the command again rolls them back.

The command refuses to roll back (exit code 2) when a covered release that is still pending now
holds a story whose main content the run changed but that the release didn't hold at the run. An
editor may have added the story to the release with the migrated content, which deploying the
release would bring back. The message names the release and the story slugs. Pass
`--allow-pending-releases` to roll back anyway; the command then warns.

Pending releases the run didn't cover also make the command refuse unless you pass
`--allow-pending-releases`. A release the run selected counts as covered even if the run changed
nothing in it.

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
