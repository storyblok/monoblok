# Plugins Command

The `plugins` command lists, prints, installs, configures, and uninstalls the plugins of a Storyblok
space: space plugins (`app_provisions` in the Management API) and, with `--type field`, the space
assignment of field plugins.

```bash
storyblok plugins list --space 12345
storyblok plugins list --available --space 12345
storyblok plugins get <plugin> --space 12345
storyblok plugins install tasks --if-not-exists --space 12345
storyblok plugins update <plugin> --data '{"space_level_settings":{"region":"eu"}}' --space 12345
storyblok plugins uninstall <plugin> --space 12345
storyblok plugins install my-color-picker --type field --space 12345
```

A space plugin is addressed by its app ID or slug, a field plugin by its ID or name. `install`,
`update`, and `uninstall` take `-` to read plugins from stdin, so `plugins list` output installs the
same plugins in another space.

`update` is the shared CRUD verb (`spacePluginsResource` in `resource.ts`). `list`, `get`,
`install`, and `uninstall` are built in `index.ts` from the verb helpers of `src/lib/crud/`, because
they span two kinds of plugins and install by reference rather than from fields.

Run `storyblok plugins <command> --help` for every flag.
