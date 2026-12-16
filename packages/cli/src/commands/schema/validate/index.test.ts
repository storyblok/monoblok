import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { vol } from "memfs";

import "../index";
import { schemaCommand } from "../command";
import { resetReporter } from "../../../lib/reporter/reporter";
import { getRunState } from "../../../lib/telemetry/run";

// Mock jiti so the loader classifies controlled module exports instead of
// reading/transpiling a real file (node:fs is mocked with memfs in tests).
let schemaModule: Record<string, unknown> = {};
let importError: Error | null = null;

vi.mock("jiti", () => ({
  createJiti: () => ({
    import: async () => {
      if (importError) {
        throw importError;
      }
      return schemaModule;
    },
  }),
}));

vi.spyOn(console, "error");
vi.spyOn(console, "warn");
vi.spyOn(process.stdout, "write").mockReturnValue(true);

/** Everything the UI printed for humans (all UI output routes to stderr). */
function loggedOutput(): string {
  const spied = (method: typeof console.error) =>
    (method as unknown as { mock: { calls: unknown[][] } }).mock.calls;
  return [...spied(console.error), ...spied(console.warn)]
    .map((call) => String(call[0]))
    .join("\n");
}

/** Everything written to stdout via `UI.writeMachineOutput()` (i.e. `--format json`). */
function machineOutput(): string {
  return (process.stdout.write as unknown as { mock: { calls: unknown[][] } }).mock.calls
    .map((call) => String(call[0]))
    .join("");
}

async function runValidate(...args: string[]): Promise<void> {
  await schemaCommand.parseAsync(["node", "test", "validate", "src/schema.ts", ...args]);
}

describe("schema validate command", () => {
  beforeEach(() => {
    schemaModule = {};
    importError = null;
    // The loader checks the entry file exists before handing it to jiti, so it
    // has to be present in the mocked filesystem even though jiti is stubbed.
    vol.fromJSON({ "src/schema.ts": "export const page = {};" });
  });

  afterEach(() => {
    vi.clearAllMocks();
    resetReporter();
    process.exitCode = undefined;
  });

  it("should exit 0 for a schema with resolvable references", async () => {
    schemaModule = {
      pageBlock: { name: "page", fields: [{ name: "body", type: "bloks", allow: ["hero"] }] },
      heroBlock: { name: "hero", fields: [{ name: "headline", type: "text" }] },
    };

    await runValidate();

    expect(process.exitCode).toBe(0);
    expect(loggedOutput()).toContain("0 errors, 0 warnings across 0 of 2 entities");
  });

  it("should exit 1 and report unresolved_allow", async () => {
    schemaModule = {
      heroBlock: { name: "hero", fields: [{ name: "body", type: "bloks", allow: ["gallery"] }] },
    };

    await runValidate();

    expect(process.exitCode).toBe(1);
    expect(getRunState().hasFindings).toBe(true);
    const output = loggedOutput();
    expect(output).toContain("hero (block)");
    expect(output).toContain("unresolved_allow");
    expect(output).toContain("1 error, 0 warnings across 1 of 1 entity");
  });

  it("should warn about unknown and legacy icons", async () => {
    schemaModule = {
      currentBlock: { name: "current", icon: "tag", fields: [] },
      legacyBlock: { name: "legacy", icon: "block-tag", fields: [] },
      unknownBlock: { name: "unknown", icon: "totally-bogus-icon", fields: [] },
      plainBlock: { name: "plain", fields: [] },
    };

    await runValidate();

    expect(process.exitCode).toBe(0);
    const output = loggedOutput();
    expect(output).toContain("unknown_block_icon");
    expect(output).toContain("legacy_block_icon");
    expect(output).toContain("0 errors, 2 warnings across 2 of 4 entities");
  });

  it("should exit 0 when an unknown icon is the only finding", async () => {
    schemaModule = { unknownBlock: { name: "unknown", icon: "totally-bogus-icon", fields: [] } };

    await runValidate();

    expect(process.exitCode).toBe(0);
    expect(loggedOutput()).toContain("0 errors, 1 warning across 1 of 1 entity");
  });

  it("should exit 0 and warn about a tab key that names no field in the block", async () => {
    schemaModule = {
      heroBlock: {
        name: "hero",
        fields: [
          { name: "tab-1", type: "tab", keys: ["subject", "doesNotExist"] },
          { name: "subject", type: "text" },
        ],
      },
    };

    await runValidate();

    expect(process.exitCode).toBe(0);
    const output = loggedOutput();
    expect(output).toContain(
      'Field "tab-1" in block "hero" lists unknown field "doesNotExist" in "keys".',
    );
    expect(output).toContain("0 errors, 1 warning across 1 of 1 entity");
  });

  // The file is there but importing it throws, so this is a runtime failure, not
  // a bad invocation: `handleError` maps a plain Error to 1. Exit 2 is reserved
  // for CommandError — a missing entry file or one exporting no definitions.
  it("should exit 1 when importing the entry file throws", async () => {
    importError = new Error("Cannot find module 'src/schema.ts'");

    await runValidate();

    expect(process.exitCode).toBe(1);
    expect(getRunState().hasFindings).toBeFalsy();
  });

  it("should exit 2 when the entry file does not exist", async () => {
    vol.reset();

    await runValidate();

    expect(process.exitCode).toBe(2);
  });

  // A missing entry file used to surface Node's resolution failure verbatim,
  // `Require stack:` dump included.
  it("should name the missing entry file instead of dumping the module error", async () => {
    vol.reset();

    await runValidate();

    const output = loggedOutput();
    expect(output).toContain('Schema entry file not found at "src/schema.ts"');
    expect(output).not.toContain("Require stack");
  });

  // Regression: a dependency the entry file imports failing to resolve raises
  // `Cannot find module '@storyblok/nope'` with a `Require stack:` naming the
  // entry file. Deciding "entry file missing" from that message therefore
  // reported an installed-dependency problem as a missing entry file, hiding
  // which module is actually absent.
  it("should keep the original error when a module the entry file imports is missing", async () => {
    importError = new Error(
      "Cannot find module '@storyblok/nope'\nRequire stack:\n- /repo/src/schema.ts",
    );

    await runValidate();

    expect(loggedOutput()).toContain("@storyblok/nope");
    expect(loggedOutput()).not.toContain("Schema entry file not found");
  });

  it("should exit 2 when the entry file exports no schema definitions", async () => {
    schemaModule = { helper: () => {}, constant: 42 };

    await runValidate();

    expect(process.exitCode).toBe(2);
  });

  it("should hide warnings at the error threshold but keep true totals", async () => {
    // A story-only warning code cannot occur in schema validation, so assert the
    // threshold behavior via the summary line staying truthful.
    schemaModule = {
      heroBlock: { name: "hero", fields: [{ name: "body", type: "bloks", allow: ["gallery"] }] },
    };

    await runValidate("--level", "error");

    expect(process.exitCode).toBe(1);
    expect(loggedOutput()).toContain("1 error, 0 warnings across 1 of 1 entity");
  });

  // Regression: the loader dropped `fieldPlugins`, so every registered plugin
  // was reported as unregistered and a valid schema failed CI with exit 1.
  it("should resolve a custom field against a registered field plugin", async () => {
    schemaModule = {
      colorPicker: { fieldType: "my-color-picker", value: { "~standard": {} } },
      heroBlock: {
        name: "hero",
        fields: [{ name: "tint", type: "custom", field_type: "my-color-picker" }],
      },
    };

    await runValidate();

    expect(process.exitCode).toBe(0);
    expect(loggedOutput()).not.toContain("unresolved_field_plugin");
  });

  it("should still report a custom field whose plugin is not registered", async () => {
    schemaModule = {
      heroBlock: {
        name: "hero",
        fields: [{ name: "tint", type: "custom", field_type: "my-color-picker" }],
      },
    };

    await runValidate();

    expect(process.exitCode).toBe(1);
    expect(loggedOutput()).toContain("unresolved_field_plugin");
  });

  it("should emit pure JSON on stdout for --format json", async () => {
    schemaModule = {
      heroBlock: { name: "hero", fields: [{ name: "body", type: "bloks", allow: ["gallery"] }] },
    };

    await runValidate("--format", "json");

    expect(process.exitCode).toBe(1);
    const report = JSON.parse(machineOutput());
    expect(report).toMatchObject({ ok: false, unit: "entities", errors: 1, unitsTotal: 1 });
    expect(report.groups[0].issues[0].code).toBe("unresolved_allow");
  });

  it("should exit 2 for an invalid --level or --format value", async () => {
    schemaModule = { heroBlock: { name: "hero", fields: [] } };

    await runValidate("--level", "bogus");
    expect(process.exitCode).toBe(2);

    process.exitCode = 0;
    await runValidate("--format", "yaml");
    expect(process.exitCode).toBe(2);
  });
});
