<!-- Staged docs for `types generate --target schema` (DX-728). Move to the docs platform and delete before merge. -->
<!-- The badge version assumes the next CLI minor release; confirm it at release time. -->

<!-- target: src/content/docs/docs/tooling/cli/types/generate.mdx#flags -->
<!-- Add the import below the frontmatter: import { Aside, Badge } from "@astrojs/starlight/components"; -->
<!-- Add these rows to the flags table, and replace the `--filename` row. -->

| Flag              | Type   | Description                                                                                                                                                                                                                                                                                                         |
| ----------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--filename`      | string | _Optional._ Specify a custom filename. Defaults to `storyblok-components.d.ts`, or `storyblok-schema.d.ts` with `--target schema`. Ignored when `--separate-files` is used, except with `--target schema`, where it names the main file.                                                                            |
| `--target`        | string | _Optional._ Specify what to generate types for: `classic` (default) or `schema`. Use `schema` to generate types for the new SDK architecture from the space’s blocks. Refer to [Types for the new SDK architecture](#types-for-the-new-sdk-architecture). _Introduced in_ <Badge text="4.29.0" variant="success" /> |
| `--field-plugins` | string | _Optional._ With `--target schema`, specify a path to a module that exports your `defineFieldPlugin()` declarations. Defaults to `<path>/schema/schema.ts`. _Introduced in_ <Badge text="4.29.0" variant="success" />                                                                                               |

<!-- target: src/content/docs/docs/tooling/cli/types/generate.mdx#types-for-the-new-sdk-architecture -->
<!-- New section, after "Examples". -->

## Types for the new SDK architecture

_Introduced in_ <Badge text="4.29.0" variant="success" />

The `--target schema` option generates types for
[`@storyblok/api-client`](/docs/libraries/js/content-delivery-api-client),
[`@storyblok/schema`](/docs/libraries/js/schema), and the framework SDKs built on them, such as
`@storyblok/react` v8. The generated types narrow `story.content` by block and reject unknown
fields, wrong values, and blocks a field doesn’t allow.

```bash
storyblok types generate --target schema --space 12345
```

Unlike `--target classic`, `--target schema` reads the blocks directly from the space through the
Management API, so the command requires a login and doesn’t need `components pull` first. The
command writes `.storyblok/types/<space-id>/storyblok-schema.d.ts` and leaves the `classic` target’s
files untouched.

The generated file imports from `@storyblok/schema`. Install the package as a development
dependency:

```bash
npm install --save-dev @storyblok/schema
```

### Generated types

The generated file exports the following types:

| Type            | Description                                                                                   |
| --------------- | --------------------------------------------------------------------------------------------- |
| `Schema`        | The project schema. Pass it to `withTypes<Schema>()`.                                         |
| `Block<'name'>` | The content of one block, for example `Block<'hero'>`.                                        |
| `AnyBlock`      | The content of any block in the space.                                                        |
| `Story`         | A Content Delivery API story whose content is one of the space’s content types.               |
| `StoryMapi`     | A Management API story whose content is one of the space’s content types.                     |
| `Blocks`        | The union of every block definition type. `<Name>BlockDefinition` types back the other types. |
| `FieldPlugins`  | The field plugin value types, taken from the module that `--field-plugins` points to.         |

Pass `Schema` to the API client to type every story it returns:

```ts title="src/lib/storyblok.ts"
import { createApiClient } from "@storyblok/api-client";
import type { Schema } from "../../.storyblok/types/12345/storyblok-schema.d.ts";

export const client = createApiClient({
  accessToken: import.meta.env.STORYBLOK_TOKEN,
}).withTypes<Schema>();
```

Use `Block<'name'>` to type a block component’s props:

```tsx title="src/components/Hero.tsx"
import type { StoryblokBlockComponentProps } from "@storyblok/react";
import type { Block } from "../../.storyblok/types/12345/storyblok-schema.d.ts";

export function Hero({ block }: StoryblokBlockComponentProps<Block<"hero">>) {
  return <h1>{block.title}</h1>;
}
```

The `--separate-files`, `--path`, `--filename`, `--type-prefix`, and `--type-suffix` flags also
apply in this mode. With `--separate-files`, the command writes one file per block to a `blocks/`
folder and removes files for blocks that no longer exist. A `filename` set in the config file
applies only if the config also sets `target: "schema"`. Otherwise, the command ignores it and
writes `storyblok-schema.d.ts`, so the two targets don’t overwrite each other’s files. If the config
sets both `filename` and `target: "schema"`, running `--target classic` writes to the same file and
overwrites the schema types. The command warns about this. Pass `--filename` to write the classic
types elsewhere. The `--strict`, `--suffix`, `--compiler-options`, and `--custom-fields-parser`
flags only apply to `--target classic`. With `--target schema`, the command rejects them on the
command line and ignores them with a warning when they come from the config file.

### Custom field types

A custom field stores a value that a field plugin defines, so the space’s blocks don’t describe its
shape. To type custom fields, declare each field plugin with `defineFieldPlugin()` and export the
declarations from a module. The module exports either a `schema` created with `defineSchema()` or a
`fieldPlugins` record:

```ts title=".storyblok/schema/schema.ts"
import { defineFieldPlugin } from "@storyblok/schema";
import { z } from "zod";

export const fieldPlugins = {
  colorPicker: defineFieldPlugin({
    fieldType: "my-color-picker",
    value: z.object({ color: z.string() }),
  }),
};
```

By default, the command reads `.storyblok/schema/schema.ts`, the entry file that `schema init`
writes. Use `--field-plugins` to point to another module:

```bash
storyblok types generate --target schema --space 12345 --field-plugins ./src/field-plugins.ts
```

The command loads the default module only when the space has custom fields. If the default module is
missing or fails to load, the command still generates types and reports which custom fields fall
back to an untyped value. A module passed with `--field-plugins` must exist and load.
