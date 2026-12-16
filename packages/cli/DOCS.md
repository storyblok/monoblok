Docs-site content for the `storyblok languages list|get|create|update|delete` commands. Each section
below is one page, ready to paste. `languages/pull.mdx` stays as it is.

Navigation: in `src/config/navigation/tooling.ts`, replace the `items` of the `languages` group,
which holds only `pull`, with the following. The order matches the `webhooks` group: Overview first,
then the commands alphabetically.

```ts
items: [
  { label: "Overview", link: "docs/tooling/cli/languages" },
  { label: "create", link: "docs/tooling/cli/languages/create" },
  { label: "delete", link: "docs/tooling/cli/languages/delete" },
  { label: "get", link: "docs/tooling/cli/languages/get" },
  { label: "list", link: "docs/tooling/cli/languages/list" },
  { label: "pull", link: "docs/tooling/cli/languages/pull" },
  { label: "update", link: "docs/tooling/cli/languages/update" },
],
```

---

<!-- target: src/content/docs/docs/tooling/cli/languages/index.mdx -->

````mdx
---
title: "languages"
description:
  "Access, writes, output, errors, exit codes, and stdin rules shared by the languages commands."
---

The `languages` commands list, print, create, update, and delete the languages of a Storyblok space:
[`list`](/docs/tooling/cli/languages/list), [`get`](/docs/tooling/cli/languages/get),
[`create`](/docs/tooling/cli/languages/create), [`update`](/docs/tooling/cli/languages/update), and
[`delete`](/docs/tooling/cli/languages/delete). This page describes what they share.
[`languages pull`](/docs/tooling/cli/languages/pull) downloads the languages to local files and has
its own page.

## Access

`list` and `get` need read access to the space. `create`, `update`, and `delete` need permission to
change the space settings.

## How the commands write

A space stores its languages as entries of its `languages` setting. A language has no ID: its
`code`, such as `de` or `de-at`, identifies it, and every command takes the code as its target.

The default language of the space has no entry in `languages`, so `languages list` doesn’t print it,
and the commands don’t change it. The `default_lang_name` setting of the space holds its name.

Each write reads the space, changes one language, and writes the whole `languages` array back. The
other languages stay as they are, except that a deleted language is cleared as the fallback of the
others. The command sends no other space settings. A change to other space settings doesn’t stop the
write.

A write fails when its own language changed or was removed since the run last read the space, with
the error `The language changed or was removed since this run last read it. Run the command again.`
The command writes nothing for that language. Changes someone else makes to other languages during
the run are kept.

A language without a name blocks writes to the other languages. The Management API accepts such a
language, but the Storyblok app requires a name. The error names the incomplete language, for
example
``The language "de" in the space is incomplete, so no language can be written: The language lacks a required field. Fix it with `update` or in the Storyblok app.``
`languages update de --set name=German` fixes it.

A change that lands between a write’s read and its write is lost, so writes to one space from
parallel jobs can overwrite each other, and each still reports success. Run them one after another.

## Output and errors

Every write prints one line per language it handled:

```text
{"code":"de","action":"create"}
{"code":"fr","action":"skip","_skipped":true,"_reason":"unchanged"}
```

`action` is `create`, `update`, `delete`, or `skip`. A skipped language has `_skipped: true` and a
`_reason`: `exists` (with `--if-not-exists`), `unchanged`, or `not_found` (with
`delete --if-exists`). A `not_found` line shows the code:

```text
{"code":"fr","action":"skip","_skipped":true,"_reason":"not_found"}
```

A dry run adds `_dry_run: true` and `_diff` to each line. `list` and `get` print the languages
themselves, as in `{"code":"de","name":"German","ai_translation_code":"de"}`. In a terminal, `list`
prints a table with the columns **Code**, **Name**, **Fallback**, and **AI language**, and `get`
prints one field per row.

A language that fails gets an error on stderr instead of a result line, and the command continues
with the next one. A rejected or under-scoped access token, or a Management API out of reach, stops
the run.

When stderr isn’t a terminal, it holds only errors, each as one line of JSON.

The fields of an error line:

- `error`: the message.
- `status`: the HTTP status of the Management API. Errors the CLI finds itself, such as the checks
  of a dry run, have none.
- `details`: the error body of the Management API.
- `line`: the line on stdin where the record starts.
- `code`: the language's code, when known.
- `stack`: the stack trace, with `--verbose`.

Errors in the configuration file and other setup errors are JSON lines too. Errors the CLI raises
before it reaches the command stay text and fall outside the exit codes below. These errors are an
unknown top-level command, an unknown option placed before the command, and an invalid value of a
global option. With `--log-console-enabled`, the CLI also writes log lines to stderr, as text.

The exit codes:

| Code | Meaning                                                                                                                                                                                         |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`  | The command wrote or skipped every language, or you canceled the confirmation prompt.                                                                                                           |
| `1`  | At least one language failed, or the Management API rejected the request. A record from stdin that lacks a required field fails with `1`.                                                       |
| `2`  | The command can’t run as called. Causes: a missing login or `--space`, an invalid flag or flag value, a required field missing from the flags, malformed stdin, or a missing target or `--yes`. |

## Input from stdin

The commands read stdin only when passed `-`, and fail if stdin is a terminal. Without `-`, a
command ignores stdin, and says so in a terminal. Stdin takes JSON Lines, a single JSON object, or
objects written back to back, so the output of `languages list` works as input. Send a JSON array as
one object per line, for example with `jq -c '.[]'`.
````

---

<!-- target: src/content/docs/docs/tooling/cli/languages/list.mdx -->

````mdx
---
title: "languages list"
description: "Lists the languages of a Storyblok space."
---

Lists the languages of a Storyblok space. In a terminal, the command prints a table. Piped or
redirected, it prints one language per line as [JSON Lines](https://jsonlines.org), ready for `jq`
or for `languages create`, `languages update`, and `languages delete`.

The list doesn’t include the default language of the space. The `default_lang_name` setting of the
space holds its name.

For access, output, errors, and exit codes, refer to the
[languages overview](/docs/tooling/cli/languages).

## Usage

```bash
storyblok languages list [flags]
```

## Flags

| Flag            | Type    | Description                                                        |
| --------------- | ------- | ------------------------------------------------------------------ |
| `--space`, `-s` | integer | _Required._ The ID of the Storyblok space whose languages to list. |

## Examples

The examples assume a configuration file that sets `space`.

```bash
# List languages as a table
storyblok languages list

# Save every language as JSONL
storyblok languages list > languages.jsonl

# Print the language codes
storyblok languages list | jq -r .code
```
````

---

<!-- target: src/content/docs/docs/tooling/cli/languages/get.mdx -->

````mdx
---
title: "languages get"
description: "Prints one language of a Storyblok space."
---

Prints one language of a Storyblok space. In a terminal, the command prints one field per row. Piped
or redirected, it prints the language as one line of JSON.

For access, output, errors, and exit codes, refer to the
[languages overview](/docs/tooling/cli/languages).

## Usage

```bash
storyblok languages get <language> [flags]
```

## Arguments

| Argument | Type   | Description                                                        |
| -------- | ------ | ------------------------------------------------------------------ |
| Language | string | _Required._ The code of the language, for example `de` or `de-at`. |

## Flags

| Flag            | Type    | Description                                                   |
| --------------- | ------- | ------------------------------------------------------------- |
| `--space`, `-s` | integer | _Required._ The ID of the Storyblok space the language is in. |

## Examples

The examples assume a configuration file that sets `space`.

```bash
# Print a language
storyblok languages get de

# Print a language's fallback
storyblok languages get de-at | jq -r .fallback_lang
```
````

---

<!-- target: src/content/docs/docs/tooling/cli/languages/create.mdx -->

````mdx
---
title: "languages create"
description: "Creates languages in a Storyblok space from flags or from JSON on stdin."
---

Creates a language in a Storyblok space from flags, or one language per JSON object read from stdin.
The command prints one result line per language.

A language has the following fields:

| Field                 | Type   | Description                                                                                                                                                                                                                                                   |
| --------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `code`                | string | _Required._ The code, unique in the space. The Management API accepts letters and digits in groups of up to eight, joined by hyphens, such as `de` or `de-at`. `default` is reserved.                                                                         |
| `name`                | string | _Required._ The name of the language.                                                                                                                                                                                                                         |
| `ai_translation_code` | string | _Optional._ The language AI translation uses, shown as **AI translation language** in the space settings. Without one, the Management API derives it from `code`, such as `de` for `de-at`.                                                                   |
| `fallback_lang`       | string | _Optional._ The code of another language of the space. This language shows the values of the fallback language when it has no value of its own. The fallback language can’t have a fallback itself, and a language can’t use itself as its fallback language. |

The command fails without writing on a code the space has, with the error
`A language with this code exists.` Pass `--if-not-exists` to skip that language instead.

The number of languages a space can have depends on the plan, and the default language counts as
one. A space has at most 200 languages. Past the plan’s limit, the Management API rejects the write
with `422`, unless the plan allows additional languages.

For access, output, errors, and exit codes, refer to the
[languages overview](/docs/tooling/cli/languages).

## Usage

```bash
storyblok languages create [flags]
storyblok languages create - [flags]
```

## Arguments

| Argument | Type | Description                                                                                                 |
| -------- | ---- | ----------------------------------------------------------------------------------------------------------- |
| `-`      | –    | _Optional._ Read languages from stdin as JSON Lines, a single JSON object, or objects written back to back. |

## Flags

| Flag              | Type    | Description                                                                                                                                                                                     |
| ----------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--space`, `-s`   | integer | _Required._ The ID of the Storyblok space to create languages in.                                                                                                                               |
| `--set`           | string  | _Optional._ Set a field as `<field>=<value>`. Repeat the flag for each field. The fields are `code`, `name`, `ai_translation_code`, and `fallback_lang`.                                        |
| `--data`          | string  | _Optional._ Fields as a JSON object. With `-`, the command applies them to each language from stdin. `--set` takes precedence over `--data`.                                                    |
| `--if-not-exists` | boolean | _Optional._ Skip a language whose code exists in the space, so the command can run again without failing. The existing language keeps its settings.                                             |
| `--dry-run`, `-d` | boolean | _Optional._ Check required fields and existing codes and print the result lines, without creating anything. The Management API’s own checks, such as the code format, run only on a real write. |

## Examples

The examples assume a configuration file that sets `space`.

```bash
# Create a language
storyblok languages create --set code=de --set name=German

# Create a language unless its code exists, for example in CI
storyblok languages create --if-not-exists \
  --set code=de --set name=German

# Create a language that falls back to German
storyblok languages create \
  --set code=de-at --set name="Austrian German" --set fallback_lang=de

# Show what creating a language would do
storyblok languages create --dry-run --set code=fr --set name=French

# Copy every language to another space
storyblok languages list --space 12345 \
  | storyblok languages create --if-not-exists --space 67890 -
```

A language listed before its fallback fails with `422`. Run the same command again:
`--if-not-exists` skips the languages already copied and creates the rest.

`--if-not-exists` leaves an existing language unchanged, even if its name differs. To bring
languages to the same settings on every run, follow it with `languages update`:

```bash
storyblok languages create --if-not-exists - < languages.jsonl
storyblok languages update - < languages.jsonl
```
````

---

<!-- target: src/content/docs/docs/tooling/cli/languages/update.mdx -->

````mdx
---
title: "languages update"
description: "Updates languages in a Storyblok space from flags or from JSON on stdin."
---

Updates a language in a Storyblok space, or one language per JSON object read from stdin. The
command skips a language when nothing would change and prints one result line per language. Fields a
record leaves out stay as they are.

A record from stdin addresses its language by `code`. The fields are the same as in
[`languages create`](/docs/tooling/cli/languages/create), except that `code` is read-only: the
stories’ translated values would stay under the old code, so change a code in the space settings in
the Storyblok app. `--set code=…` or `--data '{"code":…}'` fails before any request, also in a dry
run, with a usage error (exit code `2`):
`--set: "code" is read-only. Writable fields: name, ai_translation_code, fallback_lang.` A line from
stdin still carries its `code` to name the language it updates.

If you save the languages with `languages list > languages.jsonl`, edit a language in the Storyblok
app, and then run `languages update - < languages.jsonl`, the command undoes that edit. Run
`languages update --dry-run - < languages.jsonl` first: the diff shows changes the file would undo.

For access, output, errors, and exit codes, refer to the
[languages overview](/docs/tooling/cli/languages).

## Usage

```bash
storyblok languages update <language> [flags]
storyblok languages update - [flags]
```

## Arguments

| Argument | Type   | Description                                                                                                                                     |
| -------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Language | string | _Required._ The code of the language, or `-` to read languages from stdin as JSON Lines, a single JSON object, or objects written back to back. |

## Flags

| Flag              | Type    | Description                                                                                                                                                                              |
| ----------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--space`, `-s`   | integer | _Required._ The ID of the Storyblok space the languages are in.                                                                                                                          |
| `--set`           | string  | _Optional._ Set a field as `<field>=<value>`. Repeat the flag for each field. The fields are `name`, `ai_translation_code`, and `fallback_lang`: `code` can’t be changed.                |
| `--unset`         | string  | _Optional._ Clear a field. Repeat the flag for each field. You can clear `fallback_lang`. `--unset ai_translation_code` resets it to the value the Management API derives from the code. |
| `--data`          | string  | _Optional._ Fields as a JSON object, merged into the language as a JSON Merge Patch. `--set` and `--unset` take precedence.                                                              |
| `--dry-run`, `-d` | boolean | _Optional._ Check required fields and print what would change, as `_diff`, without writing the changes. The Management API’s own checks run only on a real write.                        |

## Examples

The examples assume a configuration file that sets `space`.

```bash
# Change a language's name
storyblok languages update de --set name=Deutsch

# Let Austrian German fall back to German
storyblok languages update de-at --set fallback_lang=de

# Remove the fallback of Austrian German
storyblok languages update de-at --unset fallback_lang

# Preview the changes a file of languages would make
storyblok languages update --dry-run - < languages.jsonl
```
````

---

<!-- target: src/content/docs/docs/tooling/cli/languages/delete.mdx -->

````mdx
---
title: "languages delete"
description: "Deletes languages from a Storyblok space."
---

Deletes a language from a Storyblok space, or one language per JSON object read from stdin. In a
terminal, the command asks for confirmation. Without a terminal, and with `-`, pass `--yes`.

Deleting a language doesn’t delete its translated values from the stories. Languages that fall back
to the deleted language lose their fallback.

Pass `--if-exists` to skip a language the space doesn’t have, so the command can run again without
failing.

For access, output, errors, and exit codes, refer to the
[languages overview](/docs/tooling/cli/languages).

## Usage

```bash
storyblok languages delete <language> [flags]
storyblok languages delete - --yes [flags]
```

## Arguments

| Argument | Type   | Description                                                                                                                                     |
| -------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Language | string | _Required._ The code of the language, or `-` to read languages from stdin as JSON Lines, a single JSON object, or objects written back to back. |

## Flags

| Flag              | Type    | Description                                                                                       |
| ----------------- | ------- | ------------------------------------------------------------------------------------------------- |
| `--space`, `-s`   | integer | _Required._ The ID of the Storyblok space to delete languages from.                               |
| `--yes`           | boolean | _Optional._ Delete without asking for confirmation. Required with `-`.                            |
| `--if-exists`     | boolean | _Optional._ Skip a language the space doesn’t have, so the command can run again without failing. |
| `--dry-run`, `-d` | boolean | _Optional._ Print what the command would delete without deleting it.                              |

## Examples

The examples assume a configuration file that sets `space`.

```bash
# Delete a language, after a prompt
storyblok languages delete de

# Delete a language if it exists, so reruns pass
storyblok languages delete de --yes --if-exists

# Delete every language in a file
storyblok languages delete --yes - < languages.jsonl

# Preview the deletion of a language
storyblok languages delete de --dry-run
```
````
