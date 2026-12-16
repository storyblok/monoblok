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

A rollback of a run made with `--releases` also rolls back the content of those releases, whether
you roll back a content migration run or a rollback file. The command never publishes release
content. What it does depends on what became of each release since the run:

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
nothing in it. <Badge text="4.33.0" variant="success" />
