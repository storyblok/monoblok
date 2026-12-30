# CLI Command Conventions

Rules for a command's verbs, targets, flags, stdin, stdout, and safety behavior. Resource commands
built on `src/lib/crud/` follow them where the resource supports the verb or flag. `adr/adr-0035.md`
records why; `adr/0021-cli-jsonl-pipe-contract.md` defines the JSONL pipe contract.

- Build a new resource command on `src/lib/crud/`. Change a convention there, for every resource,
  never in one command.
- When an existing command moves to the layer, the layer's rules replace the command's own: a
  positional target instead of `--id`, and `--yes`, not `--force`, to skip the prompt.

```bash
storyblok webhooks list --space 12345 > webhooks.jsonl
storyblok webhooks update Deploy --set activated=false --data '{"actions":["story.published"]}' --space 12345
jq -c 'select(.activated == false)' webhooks.jsonl | storyblok webhooks delete --yes --space 12345 -
```

## Verbs

A resource gets these subcommands, all or a subset (`addCrudVerbs`):

| Verb     | Does                                                              |
| -------- | ----------------------------------------------------------------- |
| `list`   | Prints every record of the space.                                 |
| `get`    | Prints one record.                                                |
| `create` | Creates a record from flags, or one per record on stdin with `-`. |
| `update` | Updates a record, or one per record on stdin with `-`.            |
| `delete` | Deletes a record, or one per record on stdin with `-`.            |

Every verb takes `--space`, `-s` with a numeric space ID.

A resource whose writes aren't field edits adds domain verbs, such as `plugins install` and
`plugins uninstall`, built from the layer's verb helpers (`addVerbCommand`, `runBatch`,
`confirmWrite`). They follow the rules below as `create` and `delete` do: `--if-not-exists` and
`--if-exists`, `--dry-run`, `--yes`, `-` and result lines.

## Targets

The rules for addressing a record:

- `get`, `update`, and `delete` take the record as a positional argument: its ID or the resource's
  unique identifier (`nameField`, such as a webhook's `name` or a slug).
- An all-digit target is an ID first, then a name.
- When several records share a name, the command fails and lists their IDs. It never picks one.
- A target that matches nothing fails, for `update` and `delete` alike. `delete --if-exists` skips
  it instead.
- A resource without a unique identifier takes IDs only and has no `--if-not-exists`.
- `delete` takes several targets and handles each on its own: one that matches nothing fails only
  itself.
- `create` takes no target, only `-`, unless the resource declares a create target (`createTarget`),
  such as a story's full slug: then it takes that target or `-`, and a piped record gives the target
  in the resource's `lineKey`. The fields the target decides are a usage error in the flags and are
  dropped from a piped record.
- `update` and `delete` take `-` in place of the target to read records from stdin. A piped record
  addresses its record by `id`, or by the unique identifier when its `id` is missing or `null`.
- Errors never repeat the target: it may be a misplaced secret. One exception: a `create` whose
  target names its parent, such as a story's full slug, names a missing parent.
- Records without an `id`, such as a space's languages, have a `keyField`, such as a language's
  `code`, in place of the ID and name: targets, piped records, and result lines all use it, and an
  all-digit target is a key like any other. Entries that share a key fail with the entries listed,
  to fix in the Storyblok app.

## Write input

Field names, types, and whether a field is required or can be cleared come from the field descriptor
that `generate:openapi` writes to `src/generated/mapi/resource-fields.gen.ts`.

| Input                   | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--set <field>=<value>` | One top-level field, repeatable. The command coerces the value to the field's type: `true` or `false`, a number, a comma-separated list, or JSON for a `json` field. A dotted path after a `json` field (`content.body.0.title`) sets one value inside it, typed by the resource's `pathType` once every path applied, so a later path that changes a block's `component` types the fields before it. Without a type, a path that holds an object or an array takes JSON, and any other a string. A numeric segment is an array index.     |
| `--unset <field>`       | `update` only. Clears a nullable field, or removes the value at a path inside a `json` field, repeatable. Paths name places in the record before any of them applies, so removals from one array don't shift each other; a path inside a removed one is a usage error. Present only when the resource has a nullable field.                                                                                                                                                                                                                |
| `--data <json>`         | One JSON object, given once. A JSON Merge Patch (RFC 7386) over the record's fields, with two differences: every top-level key must be a writable field of the right type, and a top-level `null` sends `null` to clear the field. With `-`, it applies to every record.                                                                                                                                                                                                                                                                   |
| `--replace`             | `update` only. Sends the whole record with `PUT` instead of the changed fields with `PATCH`.                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `-`                     | Records from stdin. The command reads stdin only when passed `-`, never by detection; `< file` works only together with `-`. Without `-`, a pipe or file on stdin is ignored, with a notice on a terminal. Accepts JSONL, one JSON object, or objects back to back. Stdin is read in full before the first write. A JSON array, a malformed record, or a terminal on stdin fails the run. A resource with `find` streams stdin instead: each record is read just before its write, and a malformed one stops the run there, with exit `2`. |

- Flags are strict: an unknown or read-only field, a wrong type, or a field given twice is a usage
  error.
- Piped records are lenient: the command keeps writable fields and drops the rest without a warning,
  including `_`-prefixed sidecar keys and `has_<field>` flags, so `list` output is valid input. A
  wrong type fails that record, and so does a `--set` path value that doesn't fit the type the
  record gives the path.
- Precedence, lowest first: the server record (`update`), the piped record, `--data`, then `--set`
  and `--unset`.
- `update` sends only the fields that differ from the server record. A record without a change is
  skipped as `unchanged`, before its staleness check, so a rerun of an applied update passes. A list
  of strings in another order, or a time without milliseconds, is no change.
- The command checks required fields before the request. One missing from the flags is a usage
  error; one missing from a piped record fails that record.
- A piped `updated_at` must be the string `list` printed. Leave it out to skip the staleness check.
- A record without an `id` is an entry of an array on a parent, such as the space's `languages`.
  Each write reads the parent, changes that one entry, and writes the whole array back. It fails the
  record when its own entry changed or was removed since the run last read the parent. A change that
  lands between a write's read and its write is lost, so parallel writers to one parent can
  overwrite each other. Such resources have no `updated_at` and no `--force`. Their `connect`
  returns `embeddedCollection()` from `embedded.ts`; `adr/adr-0045.md` records why.

## Safety

The flags that guard writes:

| Flag              | Verbs                        | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--dry-run`, `-d` | `create`, `update`, `delete` | Writes nothing to the space, but still writes log and report files. Prints the result lines a real run would, with `_dry_run: true` and, for `create` and `update`, the changed fields in `_diff`. Checks required fields, name conflicts, stale records, and allowed values. Each record sees the changes of the records before it. One exception: `update` of a resource with `find`, such as stories, fetches each record again, so a second line for the same record can report something else than a real run. |
| `--yes`           | `delete`                     | Skips the confirmation prompt. Without it, `delete` asks when stdin and stderr are both terminals, and otherwise fails before any request. Required with `-`, since stdin carries the data. A dry run never asks. Canceling the prompt writes nothing and exits 0.                                                                                                                                                                                                                                                  |
| `--force`         | `update`, `delete`           | Writes piped records whose `updated_at` differs from the server's. Without it, such a record fails. Only with `-`.                                                                                                                                                                                                                                                                                                                                                                                                  |
| `--if-not-exists` | `create`                     | Skips a record whose unique identifier, or create target, exists, as `exists`, so reruns pass. Not safe for concurrent runs: the API's uniqueness check races.                                                                                                                                                                                                                                                                                                                                                      |
| `--if-exists`     | `delete`                     | Skips a record the space doesn't have, as `not_found`, so reruns pass. The skip line carries the target as `id` only when it is all digits.                                                                                                                                                                                                                                                                                                                                                                         |

## Output and errors

The rules for stdout, stderr, and exit codes:

- Stdout carries data only. Piped or redirected, `list` prints one record per line (JSONL), `get`
  one JSON object, and writes one result line per record. On a terminal, `list` and writes print a
  table and `get` prints the fields, through the pager. JSONL is the contract; the table can change.
- A result line holds `id`, `name`, and `action` (`create`, `update`, `delete`, a domain verb such
  as `install`, or `skip`), or the `keyField` in place of `id` and `name` for a record without an
  `id`. A command that handles several kinds of records adds `type`, so the line pipes into the next
  command as the same kind. A skip adds `_skipped: true` and `_reason` (`exists`, `unchanged`,
  `not_found`, or, for stories, `deleted_with_folder` or `referenced`). A write that leaves a step
  to the Storyblok UI adds `_pending` (`accept_terms`, `grant_access`). Writes never print the full
  record.
- Secret fields (`secretFields`) never reach output: `list` and `get` replace each with a read-only
  `has_<field>` flag, `_diff` shows `"[changed]"`, and errors are scrubbed of secret values.
- When stderr isn't a terminal, it holds only errors, each as one JSON line: `error`, plus `status`,
  `details` (the API's error body as sent), `allowed_values`, `line` (where the record starts on
  stdin), `name` and `id` when known, and `stack` with `--verbose`. Commander's errors for the
  command's flags and arguments, and setup errors, such as a failing configuration file, take the
  same path. Errors raised before the CLI reaches the command stay text and are outside the exit
  codes below: an unknown top-level command, an unknown option placed before the command, and an
  invalid value of a global option. On a terminal, errors are text, and notices and the summary
  print too.
- The log file holds the stack of every unexpected error after setup, with or without `--verbose`.
- `update`, `delete`, and a `create` with `--if-not-exists`, `--dry-run`, or several records list
  the space before the first write. A resource with `find` fetches each record instead, and checks
  the space only once a lookup first finds nothing. When that fails, the run reports that one error
  and writes nothing more. Records that a streamed run wrote before it stay written.
- A failing record doesn't stop the run. A rejected token (`401`, `403`) or an unreachable API does,
  and the report counts the remaining records as `unprocessed`. Streamed stdin is closed instead,
  and the report leaves `unprocessed` out.

| Exit code | Meaning                                                                                                                                                                                    |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `0`       | Every record was written or skipped, or the prompt was canceled.                                                                                                                           |
| `1`       | At least one record failed, including a piped record without a required field, or the API rejected the request.                                                                            |
| `2`       | The command can't run as called: a missing login or `--space`, an invalid flag or value, a required field missing from the flags, malformed stdin, a missing target, or a missing `--yes`. |

## Help

The rules for `--help`, after [clig.dev](https://clig.dev/#help):

- Every command and verb has a one-line description, starting with a capital letter and without a
  period. Every argument and flag has a description that names its allowed values or fields.
- Help fits 80 columns. An example longer than that continues on the next line after ` \`.
- Every verb's help ends with two or three examples, the most common first, each under a `#` line
  that says what it does. Examples are complete commands with `--space`, ready to paste, and at
  least one per write verb shows `-`. A resource supplies them in `help.examples`.
- After the examples, a verb's help links to its docs page, `<help.docsUrl>/<verb>`.
- The resource command's help (`storyblok webhooks --help`) shows two or three examples across
  verbs, the line
  `Run "storyblok <resource> <command> --help" for a command's options and examples.`, and the docs
  link. Run without a verb on a terminal, the command prints this help.
- After a usage error on a terminal, the command prints `Run "<command> --help" for usage.` JSON
  error lines never carry it.
- Help holds what a caller needs to run the command. Field meanings, the pipe contract, and exit
  codes belong on the docs page.

## Shared implementation

Everything but a resource's own `CrudResource` lives in `src/lib/crud/`:

| File          | Owns                                                     |
| ------------- | -------------------------------------------------------- |
| `commands.ts` | Verbs, flags, and `createCrudCommand` and `addCrudVerbs` |
| `fields.ts`   | `--set`, `--unset`, `--data`, piped records, precedence  |
| `request.ts`  | Typed request bodies from the field descriptor           |
| `target.ts`   | Targets by ID or unique identifier                       |
| `confirm.ts`  | The confirmation prompt and `--yes`                      |
| `run.ts`      | The write loop, result lines, and the summary            |
| `help.ts`     | Examples, docs links, and the hint after a usage error   |
| `errors.ts`   | Error lines and exit codes                               |
| `redact.ts`   | Secrets in output, log and report files, and errors      |
| `embedded.ts` | Operations for entries of an array on a parent           |

Stdin, JSONL and table output, and the `ResultLine` type live in `src/lib/pipe/`.
