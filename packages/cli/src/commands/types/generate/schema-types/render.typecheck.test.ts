import { dirname, join } from "pathe";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import type { Component } from "../../../../types";
import type { FieldPluginsSource } from "./field-plugins";
import { renderSchemaTypes, renderSeparateFiles } from "./render";
import { serializeBlockDefinition } from "./serialize";

/**
 * Compiles the generated declaration file together with consumer code against
 * the real `@storyblok/schema` and `@storyblok/api-client` declarations.
 *
 * Snapshot-style tests of the emitted text cannot catch the output failing a
 * library constraint, and with `skipLibCheck` a failing constraint does not even
 * error: the content type silently collapses to `never`. So this asserts on what
 * a consumer actually sees.
 */
function typecheck(
  generated: string | Map<string, string>,
  consumer: string,
  { checkGenerated = false }: { checkGenerated?: boolean } = {},
): string[] {
  // Virtual files live inside this package so `@storyblok/*` resolve through its node_modules.
  const root = join(dirname(new URL(import.meta.url).pathname), "__typecheck__");
  const generatedFiles =
    typeof generated === "string" ? new Map([["storyblok-schema.d.ts", generated]]) : generated;
  const files = new Map([
    ...[...generatedFiles].map(([path, content]): [string, string] => [join(root, path), content]),
    [join(root, "consumer.ts"), consumer],
  ]);
  const options: ts.CompilerOptions = {
    strict: true,
    noEmit: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    skipLibCheck: true,
    types: [],
  };
  const host = ts.createCompilerHost(options);
  const { getSourceFile, fileExists, readFile, directoryExists } = host;
  host.directoryExists = (directoryName) =>
    directoryName.startsWith(root) || (directoryExists?.(directoryName) ?? true);
  host.fileExists = (fileName) => files.has(fileName) || fileExists(fileName);
  host.readFile = (fileName) => files.get(fileName) ?? readFile(fileName);
  host.getSourceFile = (fileName, languageVersion, ...rest) => {
    const text = files.get(fileName);
    return text === undefined
      ? getSourceFile(fileName, languageVersion, ...rest)
      : ts.createSourceFile(fileName, text, languageVersion);
  };

  const program = ts.createProgram([join(root, "consumer.ts")], options, host);
  const diagnostics = [...ts.getPreEmitDiagnostics(program)];
  if (checkGenerated) {
    // `skipLibCheck` skips the generated `.d.ts` files too, so an error inside
    // one (a duplicate identifier) would go unreported. Recheck just those files
    // without it, leaving the dependencies' own declarations out of scope.
    const strictProgram = ts.createProgram(
      [join(root, "consumer.ts")],
      { ...options, skipLibCheck: false },
      host,
    );
    for (const path of generatedFiles.keys()) {
      const sourceFile = strictProgram.getSourceFile(join(root, path));
      if (sourceFile !== undefined) {
        diagnostics.push(...strictProgram.getSemanticDiagnostics(sourceFile));
      }
    }
  }
  return diagnostics.map((diagnostic) =>
    ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
  );
}

function component(partial: Partial<Component> & Pick<Component, "name">): Component {
  return {
    id: 1,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    schema: {},
    is_root: false,
    is_nestable: true,
    ...partial,
  } as Component;
}

const COMPONENTS = [
  component({
    name: "page",
    is_root: true,
    is_nestable: false,
    schema: { body: { type: "bloks", pos: 0 } },
  }),
  component({
    name: "hero",
    schema: {
      title: { type: "text", pos: 0, required: true },
      posts: { type: "options", pos: 1 },
    },
  }),
];

const NO_FIELD_PLUGINS: FieldPluginsSource = { kind: "none", reason: "missing", searchedPath: "" };

function renderOptions(
  components: Component[],
  options: {
    folderPathByUuid?: Map<string, string>;
    tagNameById?: Map<string, string>;
    fieldPlugins?: FieldPluginsSource;
  } = {},
) {
  const context = {
    folderPathByUuid: options.folderPathByUuid ?? new Map<string, string>(),
    tagNameById: options.tagNameById ?? new Map<string, string>(),
    knownBlockNames: new Set(components.map((c) => c.name)),
  };
  const fieldPlugins = options.fieldPlugins ?? NO_FIELD_PLUGINS;
  return {
    blocks: components.map((c) => serializeBlockDefinition(c, context)),
    fieldPlugins,
    fieldPluginsImportPath: fieldPlugins.kind === "none" ? undefined : "./field-plugins.js",
    space: "1",
  };
}

function generate(
  components: Component[] = COMPONENTS,
  options?: Parameters<typeof renderOptions>[1],
): string {
  return renderSchemaTypes(renderOptions(components, options));
}

/** A Standard Schema validator typed as `{ color: string }`, declared for the type checker only. */
const FIELD_PLUGINS_MODULE = `
import { defineFieldPlugin } from '@storyblok/schema';

declare const colorValue: {
  readonly '~standard': {
    readonly version: 1;
    readonly vendor: 'test';
    readonly validate: (value: unknown) => { value: { color: string } };
    readonly types?: { readonly input: { color: string }; readonly output: { color: string } };
  };
};

export const fieldPlugins = {
  color: defineFieldPlugin({ fieldType: 'my-color', value: colorValue }),
};
`;

describe("generated --target schema types", () => {
  it("type-check with the api-client and reject invalid content", () => {
    const consumer = `
import { createApiClient } from '@storyblok/api-client';
import type { Block, Schema, Story } from './storyblok-schema.d.ts';

const client = createApiClient({ accessToken: 'x' }).withTypes<Schema>();

export async function read() {
  const { data } = await client.stories.get('home');
  const story = data?.story;
  if (story?.content.component === 'page') {
    for (const block of story.content.body ?? []) {
      if (block.component === 'hero') {
        const title: string = block.title;
        void title;
      }
    }
  }
}

declare const story: Story;
export const root: 'page' = story.content.component;

export const hero: Block<'hero'> = {
  _uid: '1',
  component: 'hero',
  title: 'Hi',
  // @ts-expect-error -- unknown field
  titel: 'oops',
};

export const wrongValue: Block<'hero'> = {
  _uid: '2',
  component: 'hero',
  title: 'Hi',
  // @ts-expect-error -- options holds string[]
  posts: [{ totally: 'wrong' }],
};

// @ts-expect-error -- unknown block name
export type Unknown = Block<'nope'>;

export const page: Block<'page'> = {
  _uid: '3',
  component: 'page',
  // @ts-expect-error -- page is root-only, not nestable
  body: [{ _uid: '4', component: 'page' }],
};
`;

    expect(typecheck(generate(), consumer)).toEqual([]);
  });

  it("should keep nested blocks typed in Story when every block is a root block", () => {
    const allRoot = [
      component({
        name: "page",
        is_root: true,
        is_nestable: true,
        schema: { body: { type: "bloks", pos: 0 } },
      }),
      component({
        name: "teaser",
        is_root: true,
        is_nestable: true,
        schema: { headline: { type: "text", pos: 0 } },
      }),
    ];
    const consumer = `
import type { Story, StoryMapi } from './storyblok-schema.js';

declare const story: Story;
declare const mapiStory: StoryMapi;

if (story.content.component === 'page') {
  const nested = story.content.body?.[0];
  if (nested?.component === 'teaser') {
    const headline: string | null | undefined = nested.headline;
    void headline;
    // @ts-expect-error -- unknown field on a nested block
    void nested.definitely_not_a_field;
  }
}
if (mapiStory.content.component === 'page') {
  const nested = mapiStory.content.body?.[0];
  if (nested?.component === 'teaser') {
    // @ts-expect-error -- unknown field on a nested block
    void nested.definitely_not_a_field;
  }
}
`;

    expect(typecheck(generate(allRoot), consumer)).toEqual([]);
  });

  it("should narrow folder and tag restrictions to the blocks the editor allows", () => {
    const components = [
      component({
        name: "page",
        is_root: true,
        is_nestable: false,
        schema: {
          by_folder: {
            type: "bloks",
            pos: 0,
            restrict_components: true,
            restrict_type: "groups",
            component_group_whitelist: ["uuid-group"],
          },
          by_tag: {
            type: "bloks",
            pos: 1,
            restrict_components: true,
            restrict_type: "tags",
            component_tag_whitelist: [7],
          },
        },
      }),
      component({ name: "in_folder", component_group_uuid: "uuid-group" }),
      component({ name: "in_sub_folder", component_group_uuid: "uuid-sub" }),
      component({ name: "tagged", internal_tag_ids: ["7"] }),
    ];
    const generated = generate(components, {
      folderPathByUuid: new Map([
        ["uuid-group", "group"],
        ["uuid-sub", "group/sub"],
      ]),
      tagNameById: new Map([["7", "Featured"]]),
    });

    expect(generated).toContain("allow: [{ folder: 'group' }]");
    expect(generated).toContain("allow: [{ tag: 'Featured' }]");

    const consumer = `
import type { Block } from './storyblok-schema.js';

export const ok: Block<'page'> = {
  _uid: '1',
  component: 'page',
  by_folder: [
    { _uid: '2', component: 'in_folder' },
    { _uid: '3', component: 'in_sub_folder' },
  ],
  by_tag: [{ _uid: '4', component: 'tagged' }],
};

export const wrongFolder: Block<'page'> = {
  _uid: '5',
  component: 'page',
  // @ts-expect-error -- tagged is outside the folder
  by_folder: [{ _uid: '6', component: 'tagged' }],
};

export const wrongTag: Block<'page'> = {
  _uid: '7',
  component: 'page',
  // @ts-expect-error -- in_folder does not carry the tag
  by_tag: [{ _uid: '8', component: 'in_folder' }],
};
`;

    expect(typecheck(generated, consumer)).toEqual([]);
  });

  it.each([
    { kind: "record" as const, exportLine: "" },
    {
      kind: "schema" as const,
      exportLine: `
import { defineSchema } from '@storyblok/schema';
export const schema = defineSchema({ blocks: {}, fieldPlugins });
`,
    },
  ])("should type custom fields from a $kind field-plugins export", ({ kind, exportLine }) => {
    const components = [
      component({
        name: "swatch",
        schema: {
          color: { type: "custom", field_type: "my-color", pos: 0 },
          other: { type: "custom", field_type: "unregistered", pos: 1 },
        },
      }),
    ];
    const generated = generate(components, {
      fieldPlugins: { kind, modulePath: "", fieldTypes: ["my-color"] },
    });
    const consumer = `
import type { Block } from './storyblok-schema.js';

declare const swatch: Block<'swatch'>;
const color: string | undefined = swatch.color?.color;
void color;
// @ts-expect-error -- the plugin value has no such key
void swatch.color?.alpha;
// An unregistered field type is still accepted, untyped.
void swatch.other;
`;

    expect(
      typecheck(
        new Map([
          ["storyblok-schema.d.ts", generated],
          ["field-plugins.ts", FIELD_PLUGINS_MODULE + exportLine],
        ]),
        consumer,
      ),
    ).toEqual([]);
  });

  it.each([{ typePrefix: "Infer" }, { typeSuffix: "Content" }])(
    "should not collide imported names with types decorated by %o",
    (nameOptions) => {
      const components = [
        ...COMPONENTS,
        component({
          name: "swatch",
          schema: { color: { type: "custom", field_type: "my-color", pos: 0 } },
        }),
      ];
      const prefix = nameOptions.typePrefix ?? "";
      const suffix = nameOptions.typeSuffix ?? "";
      const outputs = new Map<string, string>();
      for (const kind of ["schema", "record"] as const) {
        const options = {
          ...renderOptions(components, {
            fieldPlugins: { kind, modulePath: "", fieldTypes: ["my-color"] },
          }),
          ...nameOptions,
        };
        outputs.set(`${kind}.d.ts`, renderSchemaTypes(options));
        outputs.set(
          `${kind}-separate.d.ts`,
          renderSeparateFiles({ ...options, filename: `${kind}-separate` }).get(
            `${kind}-separate.d.ts`,
          )!,
        );
        for (const [path, content] of renderSeparateFiles({ ...options, filename: "x" })) {
          if (path.startsWith("blocks/")) {
            outputs.set(path, content);
          }
        }
      }
      outputs.set(
        "field-plugins.ts",
        `${FIELD_PLUGINS_MODULE}
import { defineSchema } from '@storyblok/schema';
export const schema = defineSchema({ blocks: {}, fieldPlugins });
`,
      );
      const consumer = ["schema", "record", "schema-separate", "record-separate"]
        .map(
          (file, index) => `
import type { ${prefix}Block${suffix} as Block${index}, ${prefix}Story${suffix} as Story${index} } from './${file}.js';
declare const swatch${index}: Block${index}<'swatch'>;
export const color${index}: string | undefined = swatch${index}.color?.color;
declare const story${index}: Story${index};
export const root${index}: 'page' = story${index}.content.component;
`,
        )
        .join("");

      expect(typecheck(outputs, consumer, { checkGenerated: true })).toEqual([]);
    },
  );

  it("should import a field-plugins module whose path contains a quote", () => {
    const fieldPlugins: FieldPluginsSource = {
      kind: "record",
      modulePath: "",
      fieldTypes: ["my-color"],
    };
    const generated = renderSchemaTypes({
      ...renderOptions(
        [
          component({
            name: "swatch",
            schema: { color: { type: "custom", field_type: "my-color", pos: 0 } },
          }),
        ],
        { fieldPlugins },
      ),
      fieldPluginsImportPath: "./editor's.js",
    });
    const consumer = `
import type { Block } from './storyblok-schema.js';
declare const swatch: Block<'swatch'>;
export const color: string | undefined = swatch.color?.color;
`;

    expect(
      typecheck(
        new Map([
          ["storyblok-schema.d.ts", generated],
          ["editor's.ts", FIELD_PLUGINS_MODULE],
        ]),
        consumer,
      ),
    ).toEqual([]);
  });

  it("should type-check separate-file output under NodeNext", () => {
    const outputs = renderSeparateFiles({
      ...renderOptions(COMPONENTS),
      filename: "storyblok-schema",
    });

    expect([...outputs.keys()].sort()).toEqual([
      "blocks/hero.d.ts",
      "blocks/page.d.ts",
      "storyblok-schema.d.ts",
    ]);

    const consumer = `
import type { Block } from './storyblok-schema.js';

export const hero: Block<'hero'> = {
  _uid: '1',
  component: 'hero',
  title: 'Hi',
  // @ts-expect-error -- unknown field
  titel: 'oops',
};
`;

    expect(typecheck(outputs, consumer)).toEqual([]);
  });
});
