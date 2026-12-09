# Staged docs: `stories get`

<!-- target: src/content/docs/docs/tooling/cli/stories/get.mdx (new page) -->
<!-- navigation: src/config/navigation/tooling.ts, under "stories", before "pull":
     { label: "get", link: "docs/tooling/cli/stories/get" }, -->

````mdx
---
title: "stories get"
description: "Prints one story of a Storyblok space, by ID, UUID, or full slug."
---

`stories get` prints one story of a Storyblok space. The command only reads data and leaves the
space unchanged.

When a program reads the output, such as a pipe or a file, the command prints the story as one line
of JSON, with its `content`. The line follows the same format as a line of
[`stories find`](/docs/tooling/cli/stories/find), so scripts and other `stories` commands can read
it. In a terminal, the command prints a summary of the story instead: its name, full slug, ID, UUID,
content type, publish status per language, and last update, followed by a hint to pipe the output
for the whole story. The terminal summary can change between releases. Scripts should read the JSON.

To print the story's content in a terminal, pipe the output to `jq`:

```bash
storyblok stories get blog/hello-world --space 12345 | jq .content
```

## Usage

```bash
storyblok stories get <story> [flags]
```

## Arguments

| Argument | Type   | Description                                                                      |
| -------- | ------ | -------------------------------------------------------------------------------- |
| Story    | string | _Required._ The story's ID, UUID, or full slug. For example, `blog/hello-world`. |

The command reads the argument as follows:

- An argument of only digits is a story ID or a full slug. If it matches one story's ID and another
  story's full slug, the command fails and lists the UUIDs of both stories. Pass the UUID of the
  story you need instead.
- An argument in UUID format is a story UUID.
- Any other argument is a full slug, without a leading or trailing slash.

## Flags

| Flag            | Type    | Description                                             |
| --------------- | ------- | ------------------------------------------------------- |
| `--space`, `-s` | integer | _Required._ The ID of the Storyblok space to read from. |

## Examples

```bash
# Print a story
storyblok stories get blog/hello-world --space 12345

# Print a few fields of a story
storyblok stories get 456 --space 12345 | jq '{id, full_slug, published_at}'

# Save a story to a file
storyblok stories get 3f4a1c2e-8b7d-4e5f-9a0b-1c2d3e4f5a6b --space 12345 > story.json
```

## Exit codes

| Exit code | Meaning                                                                                                            |
| --------- | ------------------------------------------------------------------------------------------------------------------ |
| `0`       | The command printed the story.                                                                                     |
| `1`       | No story matches the argument, the argument matches two stories, or the Management API rejected the request.       |
| `2`       | The command can't run as called. For example, the story argument or `--space` is missing, or you aren't logged in. |

When a program reads the error output, the command writes each error as one line of JSON with an
`error` message and, for a failed request, the `status` of the response.
````
