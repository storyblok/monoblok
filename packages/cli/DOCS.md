<!-- target: src/content/docs/docs/tooling/cli/plugins/index.mdx (new page) -->
<!-- navigation: src/config/navigation/tooling.ts, under "Commands" after "migrations":
{
  collapsed: true,
  items: [
    { label: "Overview", link: "docs/tooling/cli/plugins" },
    { label: "get", link: "docs/tooling/cli/plugins/get" },
    { label: "install", link: "docs/tooling/cli/plugins/install" },
    { label: "list", link: "docs/tooling/cli/plugins/list" },
    { label: "uninstall", link: "docs/tooling/cli/plugins/uninstall" },
    { label: "update", link: "docs/tooling/cli/plugins/update" },
  ],
  label: "plugins",
},
-->

````mdx
---
title: "plugins"
description: "Access, plugin types, output, errors, and exit codes shared by the plugins commands."
---

The `plugins` commands list, print, install, configure, and uninstall the plugins of a Storyblok
space: [`list`](/docs/tooling/cli/plugins/list), [`get`](/docs/tooling/cli/plugins/get),
[`install`](/docs/tooling/cli/plugins/install), [`update`](/docs/tooling/cli/plugins/update), and
[`uninstall`](/docs/tooling/cli/plugins/uninstall). This page describes what they share.

## Plugin types

The commands handle two types of plugins, set with `--type`:

- `space` (the default): a space or tool plugin, or a built-in app such as the Task Manager. It’s
  addressed by its ID or its slug, for example `tasks`. Run `storyblok plugins list --available` for
  the slugs of the public and lab plugins a space can install. A custom plugin’s developer finds its
  slug in the plugin’s settings in Storyblok.
- `field`: a field plugin, which belongs to a user, an organization, or a partner and is assigned to
  spaces. It’s addressed by its ID or its name. Installing a field plugin assigns it to the space;
  uninstalling removes it from the space and keeps its other spaces. Storyblok calls this
  [distributing a field plugin](/docs/plugins/field-plugins#distribute).

## Access

The commands need a personal access token with **Full user permission**, from a user who can install
plugins in the space. The Management API refuses OAuth logins and scoped personal access tokens for
these endpoints with `403`. Assigning a field plugin also needs the right to edit it: you own it, or
you’re an admin of the organization or a member of the partner that owns it.

## What `install` can’t do

Some plugins need a step in Storyblok after the install. The result line lists it in `_pending`:

- `accept_terms`: a Storyblok Labs plugin, such as AI translation, works once the space has accepted
  its terms, by any user. The result line lists `accept_terms` only when the space still lacks terms
  and you didn’t pass `--accept-terms`, including on `--if-not-exists` skip lines. Pass
  `--accept-terms` to accept the missing terms with the install, or accept them in Storyblok.
- `grant_access`: a plugin hosted outside Storyblok asks for access to the space when someone first
  opens it in Storyblok. The result line lists it only when the command installed the plugin: for an
  installed plugin, the CLI can’t tell whether access was granted.

A plugin the space’s plan doesn’t include fails with the Management API’s error. Storyblok Labs
plugins install only in spaces that may use them.

Built-in plugins that keep their configuration elsewhere, such as the S3 Backups schedule, the
parent space of Shared components, or the Dimensions folders, are configured in Storyblok.

## Output and errors

Every write prints one line per plugin it handled:

```text
{"id":1,"name":"tasks","type":"space","action":"skip","_skipped":true,"_reason":"exists"}
{"id":9,"name":"ai_translation","type":"space","action":"install","_pending":["accept_terms"]}
```

`id` is the plugin’s ID, and `name` its slug, or a field plugin’s name. `install` and `uninstall`
lines also carry the plugin’s `type`. `action` is `install`, `update`, `uninstall`, or `skip`. A
skipped plugin has `_skipped: true` and a `_reason`: `exists` (with `install --if-not-exists`),
`unchanged` (with `update`), or `not_found` (with `uninstall --if-exists`). A dry run adds
`_dry_run: true`. In a terminal, the commands print a table instead.

When stderr isn’t a terminal, it holds only errors, each as one line of JSON, with the same fields
and exit codes as the [webhooks commands](/docs/tooling/cli/webhooks#output-and-errors).

## Input from stdin

`install`, `update`, and `uninstall` read plugins from stdin when passed `-`. A record addresses its
plugin by `id`, or by `slug` (space plugins) or `name` (field plugins) when it has no `id`. For
`install` and `uninstall`, its `type` overrides `--type`; `update` takes only space plugins. The
output of `plugins list` works as input, so `plugins list | plugins install --if-not-exists -`
installs the plugins of one space in another.
````

<!-- target: src/content/docs/docs/tooling/cli/plugins/list.mdx (new page) -->

````mdx
---
title: "plugins list"
description: "Lists the plugins of a Storyblok space, or the plugins it can install."
---

Lists the space plugins installed in a Storyblok space and the field plugins assigned to it, one
JSON object per line. With `--available`, it lists the public plugins and the space’s Storyblok Labs
plugins (`"lab": true`) the space can install instead, plus the field plugins you can assign to the
space that it doesn’t have yet. It doesn’t list your own, your organization’s, or your partner’s
custom space plugins, but `install <slug>` works for them. A custom plugin’s developer finds its
slug in the plugin’s settings in Storyblok.

Field plugins are listed only when you, your organization, or your partner own them, and your
organization’s only when you’re an admin of it: otherwise, the command says so in the terminal. The
command reads each of them once, so it takes longer the more field plugins you own. Settings are
left out: [`plugins get`](/docs/tooling/cli/plugins/get) prints them.

For access, output, errors, and exit codes, refer to the
[plugins overview](/docs/tooling/cli/plugins).

## Usage

```bash
storyblok plugins list [flags]
```

## Flags

| Flag            | Type    | Description                                                                                                                                   |
| --------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `--space`, `-s` | integer | _Required._ The ID of the Storyblok space.                                                                                                    |
| `--available`   | boolean | _Optional._ List the public and lab plugins the space can install, and the field plugins you can assign to it, instead of the installed ones. |
| `--type`        | string  | _Optional._ List only `space` or only `field` plugins.                                                                                        |

## Examples

```bash
# List the plugins installed in a space
storyblok plugins list --space 12345

# Find the slug of a public or lab plugin to install
storyblok plugins list --available --type space --space 12345 | jq -r '"\(.slug)\t\(.name)"'
```
````

<!-- target: src/content/docs/docs/tooling/cli/plugins/get.mdx (new page) -->

````mdx
---
title: "plugins get"
description: "Prints one plugin of a Storyblok space."
---

Prints a space plugin installed in the space, with its `space_level_settings` and its
`public_config`. With `--type field`, prints a field plugin assigned to the space, with the spaces
it’s assigned to.

For access, output, errors, and exit codes, refer to the
[plugins overview](/docs/tooling/cli/plugins).

## Usage

```bash
storyblok plugins get <plugin> [flags]
```

## Arguments

| Argument | Type   | Description                                                                                                                        |
| -------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| Plugin   | string | _Required._ The ID, or a space plugin’s slug or a field plugin’s name. A value of only digits is an ID first, then a slug or name. |

## Flags

| Flag            | Type    | Description                                |
| --------------- | ------- | ------------------------------------------ |
| `--space`, `-s` | integer | _Required._ The ID of the Storyblok space. |
| `--type`        | string  | _Optional._ `space` (default) or `field`.  |
````

<!-- target: src/content/docs/docs/tooling/cli/plugins/install.mdx (new page) -->

````mdx
---
title: "plugins install"
description: "Installs plugins in a Storyblok space."
---

Installs a space plugin in a Storyblok space, or assigns a field plugin to it with `--type field`.
Reads one plugin per JSON object from stdin with `-`.

The command fails on a plugin the space already has. Pass `--if-not-exists` to skip the plugin
instead, so the command can run again, for example in CI.

Some plugins need a step in Storyblok after the install, listed in the result line’s `_pending`.
Refer to [what install can’t do](/docs/tooling/cli/plugins#what-install-cant-do).

For access, output, errors, and exit codes, refer to the
[plugins overview](/docs/tooling/cli/plugins).

## Usage

```bash
storyblok plugins install <plugin> [flags]
storyblok plugins install - [flags]
```

## Arguments

| Argument | Type   | Description                                                                                               |
| -------- | ------ | --------------------------------------------------------------------------------------------------------- |
| Plugin   | string | _Required._ The ID, or a space plugin’s slug or a field plugin’s name, or `-` to read plugins from stdin. |

## Flags

| Flag              | Type    | Description                                                                                                                                                                                                                                                                  |
| ----------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--space`, `-s`   | integer | _Required._ The ID of the Storyblok space.                                                                                                                                                                                                                                   |
| `--type`          | string  | _Optional._ `space` (default) or `field`. A record from stdin can set its own `type`.                                                                                                                                                                                        |
| `--if-not-exists` | boolean | _Optional._ Skip a plugin the space already has, so the command can run again without failing. Still accepts missing terms with `--accept-terms`.                                                                                                                            |
| `--accept-terms`  | boolean | _Optional._ Accept the terms of a Storyblok Labs plugin that the space hasn’t accepted yet, as accepting them in Storyblok does. In a terminal, the command names each accepted term (name and URL). With `--dry-run`, it names the terms it would accept without accepting. |
| `--dry-run`, `-d` | boolean | _Optional._ Print what the command would install without installing it.                                                                                                                                                                                                      |

## Examples

```bash
# Install the Task Manager in CI, succeeding if an earlier run installed it
storyblok plugins install tasks --if-not-exists --space 12345

# Install AI translation and accept its terms
storyblok plugins install ai_translation --accept-terms --space 12345

# Install the plugins of one space in another
storyblok plugins list --space 12345 | storyblok plugins install --if-not-exists --space 67890 -
```
````

<!-- target: src/content/docs/docs/tooling/cli/plugins/update.mdx (new page) -->

````mdx
---
title: "plugins update"
description: "Updates the settings of plugins installed in a Storyblok space."
---

Updates the `space_level_settings` of a custom space plugin, or the `public_config` of Content
locking. A plugin takes space-level settings only when its developer enabled them
(`enable_space_settings`). Space-level settings are for non-sensitive data: don’t store secrets in
them.

`--data` merges into the settings as a JSON Merge Patch, so it changes only the keys it names, and
`null` removes a key. `--set space_level_settings=<json>` replaces all settings. A dotted path
changes or removes one key of existing settings, such as `--set space_level_settings.region=eu` or
`--unset space_level_settings.region`. With a path, `--set` writes a string: use `--data` for
numbers and booleans. The command sends only what changed, and skips a plugin without a change as
`unchanged`.

For access, output, errors, and exit codes, refer to the
[plugins overview](/docs/tooling/cli/plugins).

## Usage

```bash
storyblok plugins update <plugin> [flags]
storyblok plugins update - [flags]
```

## Arguments

| Argument | Type   | Description                                                                           |
| -------- | ------ | ------------------------------------------------------------------------------------- |
| Plugin   | string | _Required._ The ID or slug of an installed plugin, or `-` to read plugins from stdin. |

## Flags

| Flag              | Type    | Description                                                                                                                         |
| ----------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `--space`, `-s`   | integer | _Required._ The ID of the Storyblok space.                                                                                          |
| `--data`          | string  | _Optional._ The fields as a JSON object, merged as a JSON Merge Patch.                                                              |
| `--set`           | string  | _Optional._ `<field>=<json>`, replacing the field: `space_level_settings` or `public_config`. `<field>.<key>=<value>` sets one key. |
| `--unset`         | string  | _Optional._ Clear a field, or remove one key with `<field>.<key>`.                                                                  |
| `--dry-run`, `-d` | boolean | _Optional._ Print what the command would change without writing it.                                                                 |

## Examples

```bash
# Set one space-level setting
storyblok plugins update my-plugin --data '{"space_level_settings":{"region":"eu"}}' --space 12345

# Copy a plugin's settings to another space
storyblok plugins get my-plugin --space 12345 | storyblok plugins update --space 67890 -
```
````

<!-- target: src/content/docs/docs/tooling/cli/plugins/uninstall.mdx (new page) -->

````mdx
---
title: "plugins uninstall"
description: "Uninstalls plugins from a Storyblok space."
---

Uninstalls a space plugin from a Storyblok space, or removes a field plugin from the space with
`--type field`. The command asks for confirmation when both stdin and stderr are terminals.
Otherwise, including with `-`, pass `--yes`.

The command fails on a plugin the space doesn’t have. Pass `--if-exists` to skip it instead, so the
command can run again.

Uninstalling a space plugin deletes its space-level settings and unassigns its field plugins from
the space. Task Manager tasks stay. Some built-in plugins have more effects:

| Plugin            | Effect                                                                                                                    |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Algolia           | Deletes the Algolia credentials and index syncs stored in Storyblok, so syncing stops. Nothing changes on Algolia’s side. |
| Shared components | Unlinks the space from its parent space. Nothing is deleted.                                                              |
| Dimensions        | Clears the Dimensions folder setup. The folders and stories stay.                                                         |
| Advanced paths    | Deletes the real paths of all folders.                                                                                    |
| S3 Backups        | Keeps the backup schedule, but no scheduled backups run until you install the plugin again.                               |

With `--type field`, other developers can’t pick the field plugin for the space’s blocks anymore.
Fields that already use it keep loading it. Nothing is deleted.

For access, output, errors, and exit codes, refer to the
[plugins overview](/docs/tooling/cli/plugins).

## Usage

```bash
storyblok plugins uninstall <plugin> [flags]
storyblok plugins uninstall - --yes [flags]
```

## Arguments

| Argument | Type   | Description                                                                                               |
| -------- | ------ | --------------------------------------------------------------------------------------------------------- |
| Plugin   | string | _Required._ The ID, or a space plugin’s slug or a field plugin’s name, or `-` to read plugins from stdin. |

## Flags

| Flag              | Type    | Description                                                                                     |
| ----------------- | ------- | ----------------------------------------------------------------------------------------------- |
| `--space`, `-s`   | integer | _Required._ The ID of the Storyblok space.                                                      |
| `--type`          | string  | _Optional._ `space` (default) or `field`. A record from stdin can set its own `type`.           |
| `--yes`           | boolean | _Optional._ Uninstall without asking for confirmation. Required with `-`.                       |
| `--if-exists`     | boolean | _Optional._ Skip a plugin the space doesn’t have, so the command can run again without failing. |
| `--dry-run`, `-d` | boolean | _Optional._ Print what the command would uninstall without uninstalling it.                     |

## Examples

```bash
# Uninstall a plugin, after confirming
storyblok plugins uninstall tasks --space 12345

# Remove a field plugin from a space in CI
storyblok plugins uninstall my-color-picker --type field --yes --if-exists --space 12345
```
````
