<!-- target: src/content/docs/docs/tooling/cli/migrations/run.mdx#flags -->

Add these rows to the flags table, after `--publish`:

| Flag                       | Type    | Description                                                                                                                                                                                                   |
| -------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--releases`               | string  | _Optional._ Also migrate the content of pending releases: `all`, or a comma-separated list of release IDs. See [Migrate release content](#migrate-release-content). <Badge text="4.33.0" variant="success" /> |
| `--allow-pending-releases` | boolean | _Optional._ Run while releases are pending that `--releases` doesn't select. Their content isn't migrated.                                                                                                    |

<!-- target: src/content/docs/docs/tooling/cli/migrations/run.mdx#migrate-release-content (new section after Flags) -->

## Migrate release content

_Introduced in_ <Badge text="4.33.0" variant="success" />

A release holds its own version of each story added to it. Deploying the release replaces the
story's content with that version. A migration that changes only the main content is undone when the
release deploys, so `migrations run` refuses to run while a release is pending.

To migrate the main content and the content of pending releases in one run, pass `--releases`:

```bash
# Migrate the main content and the content of every pending release
storyblok migrations run --releases all

# Migrate the main content and the content of two releases
storyblok migrations run --releases 1234,5678
```

The command handles release content as follows:

- It migrates a release's version of a story only if the release holds that story.
- It never publishes release content. Deploying the release publishes it, so `--publish` applies to
  the main content only.
- `--query` filters stories by their main content, not their release content.
- `--dry-run` reports the changes for the main content and for each release.
- `migrations rollback` restores the release content the run changed.

If another release is pending that `--releases` doesn't select, the command refuses to run. Select
that release too, or pass `--allow-pending-releases` to leave its content as it is.

<!-- target: src/content/docs/docs/tooling/cli/migrations/rollback.mdx (paragraph after the description) -->

A rollback of a run made with `--releases` also restores the content of those releases. The command
skips a release deployed or deleted since the run, and a story a release no longer holds. Deploying
a release replaces the content of the stories it holds, so the command doesn't overwrite that
content with the content from before the run. <Badge text="4.33.0" variant="success" />
