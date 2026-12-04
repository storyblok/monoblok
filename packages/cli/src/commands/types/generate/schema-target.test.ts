import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { vol } from "memfs";
import { join } from "pathe";

// Import the main module first to ensure proper initialization
import "../index";
import { typesCommand } from "../command";
import { session } from "../../../session";
import { loggedOutSessionState } from "../../../../test/setup";
import { DEFAULT_SPACE } from "../../__tests__/helpers";
import { resolvePath } from "../../../utils/filesystem";
import { loadConfigLayers } from "../../../lib/config/helpers";

// The config files on disk, as layers: everything else of config resolution is real.
vi.mock("../../../lib/config/helpers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/config/helpers")>()),
  loadConfigLayers: vi.fn(async () => []),
}));

interface MockComponent {
  id: number;
  name: string;
  created_at: string;
  updated_at: string;
  schema: Record<string, Record<string, unknown>>;
  is_root?: boolean;
  is_nestable?: boolean;
}

let nextId = 0;
function makeMockComponent(overrides: Partial<MockComponent> = {}): MockComponent {
  nextId += 1;
  return {
    id: nextId,
    name: `component-${nextId}`,
    created_at: "2024-01-01",
    updated_at: "2024-01-01",
    schema: { title: { type: "text", pos: 0 } },
    is_nestable: true,
    ...overrides,
  };
}

const MAPI = `https://mapi.storyblok.com/v1/spaces/${DEFAULT_SPACE}`;
const server = setupServer();
const requestedUrls: string[] = [];

/** Where the types are written, relative to the cwd, without `--path`. */
const outputDir = () => resolvePath(undefined, join("types", DEFAULT_SPACE));

/** memfs strips Windows drive letters from its paths. */
const toMemfsPath = (path: string) => path.replace(/^[a-z]:/i, "");

const writtenFile = (relativePath: string) =>
  vol.toJSON()[toMemfsPath(join(outputDir(), relativePath))];

function output(): string {
  return [vi.mocked(console.error), vi.mocked(console.warn), vi.mocked(console.info)]
    .flatMap((spy) => spy.mock.calls.map((call) => call.map(String).join(" ")))
    .join("\n");
}

const preconditions = {
  loggedOut() {
    vi.mocked(session().initializeSession).mockImplementation(async () => {
      session().state = loggedOutSessionState();
    });
  },
  hasRemoteComponents(components: MockComponent[]) {
    server.use(
      http.get(`${MAPI}/components`, () => HttpResponse.json({ components })),
      http.get(`${MAPI}/component_groups`, () => HttpResponse.json({ component_groups: [] })),
      http.get(`${MAPI}/internal_tags`, () => HttpResponse.json({ internal_tags: [] })),
      http.get(`${MAPI}/datasources`, () => HttpResponse.json({ datasources: [] })),
    );
  },
  spaceIsNotFound() {
    this.hasRemoteComponents([]);
    server.use(
      http.get(`${MAPI}/components`, () =>
        HttpResponse.json({ error: "Not found" }, { status: 404 }),
      ),
    );
  },
  hasLocalFile(path: string, content: string) {
    vol.fromJSON({ [toMemfsPath(path)]: content });
  },
  hasConventionSchemaFile(content: string) {
    this.hasLocalFile(resolvePath(undefined, "schema/schema.ts"), content);
  },
  /** A `storyblok.config` file that sets these `types generate` options. */
  configFileSets(options: Record<string, unknown>) {
    vi.mocked(loadConfigLayers).mockResolvedValue([{ modules: { types: { generate: options } } }]);
  },
  hasSchemaPackageInstalled() {
    this.hasLocalFile(
      join(process.cwd(), "node_modules/@storyblok/schema/package.json"),
      '{ "name": "@storyblok/schema" }',
    );
  },
};

function generateCommand() {
  return typesCommand.commands.find((command) => command.name() === "generate")!;
}

async function generate(...args: string[]) {
  await typesCommand.parseAsync(["node", "test", "generate", "--target", "schema", ...args]);
}

describe("types generate --target schema", () => {
  beforeAll(() => {
    server.listen({ onUnhandledRequest: "error" });
    server.events.on("request:start", ({ request }) => {
      requestedUrls.push(request.url);
    });
  });

  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
    requestedUrls.length = 0;
    // Commander keeps option values between parseAsync calls on the same instance.
    for (const command of [typesCommand, ...typesCommand.commands]) {
      Object.assign(command, { _optionValues: {}, _optionValueSources: {} });
    }
  });

  afterEach(() => {
    vi.resetAllMocks();
    server.resetHandlers();
  });

  afterAll(() => server.close());

  it("should write schema types for the space's components", async () => {
    preconditions.hasRemoteComponents([
      makeMockComponent({ name: "page", is_root: true, is_nestable: false }),
      makeMockComponent({ name: "hero" }),
    ]);

    await generate("--space", DEFAULT_SPACE);

    const content = writtenFile("storyblok-schema.d.ts");
    expect(content).toContain("export type HeroBlockDefinition");
    expect(content).toContain("export type PageBlockDefinition");
    expect(content).toContain("export type Schema =");
    expect(process.exitCode).toBeUndefined();
  });

  it("should use the classic target when --target is unset", async () => {
    preconditions.hasRemoteComponents([makeMockComponent({ name: "hero" })]);

    await typesCommand.parseAsync(["node", "test", "generate", "--space", DEFAULT_SPACE]);

    expect(output()).toContain("Re-run with --target schema");
    expect(requestedUrls).toEqual([]);
    expect(writtenFile("storyblok-schema.d.ts")).toBeUndefined();
  });

  it("should reject an unknown --target value", async () => {
    generateCommand().exitOverride();

    await expect(
      typesCommand.parseAsync([
        "node",
        "test",
        "generate",
        "--space",
        DEFAULT_SPACE,
        "--target",
        "future",
      ]),
    ).rejects.toThrow(/Allowed choices are classic, schema/);
    expect(requestedUrls).toEqual([]);
  });

  it("should ignore a config file filename meant for the classic target", async () => {
    preconditions.hasRemoteComponents([makeMockComponent({ name: "hero" })]);
    preconditions.configFileSets({ filename: "storyblok-component-types" });

    await generate("--space", DEFAULT_SPACE);

    expect(writtenFile("storyblok-schema.d.ts")).toContain("export type HeroBlockDefinition");
    expect(writtenFile("storyblok-component-types.d.ts")).toBeUndefined();
    expect(output()).toContain(
      "Ignoring filename `storyblok-component-types` from your config file",
    );
    expect(process.exitCode).toBeUndefined();
  });

  it("should use a config file filename when the config also sets the target", async () => {
    preconditions.hasRemoteComponents([makeMockComponent({ name: "hero" })]);
    preconditions.configFileSets({ filename: "my-schema", target: "schema" });

    await typesCommand.parseAsync(["node", "test", "generate", "--space", DEFAULT_SPACE]);

    expect(writtenFile("my-schema.d.ts")).toContain("export type HeroBlockDefinition");
    expect(output()).not.toContain("Ignoring filename");
  });

  it("should warn when --target classic writes to a config file filename", async () => {
    preconditions.configFileSets({ filename: "my-schema", target: "schema" });

    await typesCommand.parseAsync([
      "node",
      "test",
      "generate",
      "--space",
      DEFAULT_SPACE,
      "--target",
      "classic",
    ]);

    expect(output()).toContain(
      "Writing classic types to `my-schema.d.ts`, the filename from your config file",
    );
  });

  it("should not warn about a config file filename when --target is unset", async () => {
    preconditions.configFileSets({ filename: "components" });

    await typesCommand.parseAsync(["node", "test", "generate", "--space", DEFAULT_SPACE]);

    expect(output()).not.toContain("Writing classic types to");
  });

  it("should use a --filename passed on the command line", async () => {
    preconditions.hasRemoteComponents([makeMockComponent({ name: "hero" })]);

    await generate("--space", DEFAULT_SPACE, "--filename", "my-schema");

    expect(writtenFile("my-schema.d.ts")).toContain("export type HeroBlockDefinition");
    expect(output()).not.toContain("Ignoring filename");
  });

  it("should ask the user to log in without calling the API", async () => {
    preconditions.loggedOut();

    await generate("--space", DEFAULT_SPACE);

    expect(output()).toContain("You are currently not logged in");
    expect(requestedUrls).toEqual([]);
    expect(process.exitCode).toBe(2);
  });

  it("should require a space", async () => {
    await generate();

    expect(output()).toContain("Please provide the space as argument --space SPACE_ID.");
    expect(requestedUrls).toEqual([]);
    expect(process.exitCode).toBe(2);
  });

  it("should explain a space that does not exist", async () => {
    preconditions.spaceIsNotFound();

    await generate("--space", DEFAULT_SPACE);

    expect(output()).toContain("Failed to pull components");
    expect(output()).toContain("Not found");
    expect(output()).not.toContain("API request failed");
    expect(writtenFile("storyblok-schema.d.ts")).toBeUndefined();
    expect(process.exitCode).toBe(1);
  });

  it("should reject a legacy-only flag passed on the command line", async () => {
    await generate("--space", DEFAULT_SPACE, "--strict");

    expect(output()).toContain("--strict is not supported with --target schema");
    expect(requestedUrls).toEqual([]);
    expect(process.exitCode).toBe(2);
  });

  it("should name every legacy-only flag passed on the command line", async () => {
    await generate("--space", DEFAULT_SPACE, "--strict", "--suffix", "dev");

    expect(output()).toContain("--strict, --suffix are not supported with --target schema");
    expect(process.exitCode).toBe(2);
  });

  it("should ignore legacy-only flags from the config file with a warning", async () => {
    preconditions.hasRemoteComponents([makeMockComponent({ name: "hero" })]);
    preconditions.configFileSets({ strict: true });

    await generate("--space", DEFAULT_SPACE);

    expect(output()).toContain("Ignoring --strict from your config file");
    expect(writtenFile("storyblok-schema.d.ts")).toContain("export type HeroBlockDefinition");
    expect(process.exitCode).toBeUndefined();
  });

  it("should fail on a missing --field-plugins module before calling the API", async () => {
    await generate("--space", DEFAULT_SPACE, "--field-plugins", "./missing.ts");

    expect(output()).toContain("Field plugins module not found");
    expect(requestedUrls).toEqual([]);
    expect(process.exitCode).toBe(2);
  });

  it("should fail on a --field-plugins module that throws on import before calling the API", async () => {
    preconditions.hasRemoteComponents([makeMockComponent({ name: "hero" })]);
    preconditions.hasLocalFile(
      join(process.cwd(), "field-plugins.ts"),
      "throw new Error('half-edited');",
    );

    await generate("--space", DEFAULT_SPACE, "--field-plugins", "./field-plugins.ts");

    expect(output()).toContain("Failed to load field plugins");
    expect(requestedUrls).toEqual([]);
    expect(process.exitCode).toBe(2);
  });

  it("should not load the convention schema file when no field is a custom field", async () => {
    preconditions.hasRemoteComponents([makeMockComponent({ name: "hero" })]);
    // Loading this would fail; with nothing to type it must not be loaded at all.
    preconditions.hasConventionSchemaFile("throw new Error('half-edited');");

    await generate("--space", DEFAULT_SPACE);

    expect(writtenFile("storyblok-schema.d.ts")).toContain(
      "export type FieldPlugins = Record<never, never>;",
    );
    expect(process.exitCode).toBeUndefined();
  });

  it("should warn and still generate when the convention schema file fails to load", async () => {
    preconditions.hasRemoteComponents([
      makeMockComponent({
        name: "swatch",
        schema: { color: { type: "custom", field_type: "my-color", pos: 0 } },
      }),
    ]);
    preconditions.hasConventionSchemaFile("throw new Error('half-edited');");

    await generate("--space", DEFAULT_SPACE);

    expect(writtenFile("storyblok-schema.d.ts")).toContain("export type SwatchBlockDefinition");
    expect(output()).toContain("No field plugin registered for: my-color");
    expect(output()).toContain("failed to load");
    expect(process.exitCode).toBeUndefined();
  });

  it("should remove block files from a previous --separate-files run", async () => {
    preconditions.hasRemoteComponents([makeMockComponent({ name: "hero" })]);
    await generate("--space", DEFAULT_SPACE, "--separate-files");
    expect(writtenFile("blocks/hero.d.ts")).toBeDefined();
    vi.mocked(console.info).mockClear();

    await generate("--space", DEFAULT_SPACE);

    expect(writtenFile("blocks/hero.d.ts")).toBeUndefined();
    expect(output()).toContain("Removed 1 block type file from a previous --separate-files run.");
  });

  it("should remove the block file of a deleted component", async () => {
    preconditions.hasRemoteComponents([
      makeMockComponent({ name: "hero" }),
      makeMockComponent({ name: "teaser" }),
    ]);
    await generate("--space", DEFAULT_SPACE, "--separate-files");
    preconditions.hasRemoteComponents([makeMockComponent({ name: "hero" })]);

    await generate("--space", DEFAULT_SPACE, "--separate-files");

    expect(writtenFile("blocks/hero.d.ts")).toBeDefined();
    expect(writtenFile("blocks/teaser.d.ts")).toBeUndefined();
    expect(output()).toContain("Removed 1 block type file for components that no longer exist.");
  });

  it("should suggest installing @storyblok/schema only when it is missing", async () => {
    preconditions.hasRemoteComponents([makeMockComponent({ name: "hero" })]);

    await generate("--space", DEFAULT_SPACE);
    expect(output()).toContain("npm i -D @storyblok/schema");

    vi.mocked(console.info).mockClear();
    vi.mocked(console.error).mockClear();
    preconditions.hasSchemaPackageInstalled();
    await generate("--space", DEFAULT_SPACE);
    expect(output()).not.toContain("npm i -D @storyblok/schema");
  });
});
