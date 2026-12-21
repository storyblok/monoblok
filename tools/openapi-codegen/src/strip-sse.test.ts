import { createClient } from "@hey-api/openapi-ts";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "pathe";
import ts from "typescript";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FULL_SDK_PLUGINS } from "./index.ts";
import { stripSseFromClient } from "./strip-sse.ts";

const MINIMAL_SPEC = {
  openapi: "3.1.0",
  info: { title: "fixture", version: "1.0.0" },
  paths: {
    "/v2/cdn/tags": {
      get: {
        operationId: "listTags",
        responses: {
          "200": {
            description: "ok",
            content: { "application/json": { schema: { type: "object" } } },
          },
        },
      },
    },
  },
};

const syntaxErrors = (fileName: string, source: string): string[] =>
  (ts.transpileModule(source, { reportDiagnostics: true, fileName }).diagnostics ?? []).map((d) =>
    ts.flattenDiagnosticMessageText(d.messageText, "\n"),
  );

/** Runs of consecutive input lines missing from the output; throws if anything was added or edited. */
const deletedRuns = (input: string, output: string): string[][] => {
  const before = input.split("\n");
  const after = output.split("\n");
  const runs: string[][] = [];
  let j = 0;
  let current: string[] | undefined;
  for (const line of before) {
    if (j < after.length && after[j] === line) {
      j++;
      current = undefined;
    } else {
      if (!current) runs.push((current = []));
      current.push(line);
    }
  }
  if (j !== after.length) throw new Error("output has lines that are not in the input");
  return runs;
};

// Runs the installed hey-api with the generator's own plugin config, so a hey-api upgrade that
// changes the bundled client fails here, not only at the next regeneration.
describe("strip-sse against the installed hey-api output", () => {
  let dir: string;
  let client: string;
  let sdk: string;

  beforeAll(async () => {
    dir = mkdtempSync(resolve(tmpdir(), "strip-sse-"));
    await createClient({
      input: MINIMAL_SPEC,
      output: dir,
      plugins: FULL_SDK_PLUGINS,
      logs: { level: "silent" },
    });
    client = readFileSync(resolve(dir, "client/client.gen.ts"), "utf8");
    sdk = readFileSync(resolve(dir, "sdk.gen.ts"), "utf8");
  }, 60_000);

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("should generate SDK functions that require a client (no default instance)", () => {
    expect(sdk).not.toContain("from './client.gen'");
    expect(sdk).not.toContain("?? client)");
  });

  it("should remove the SSE runtime and keep the client valid TypeScript", () => {
    expect(client).toContain("createSseClient");

    const output = stripSseFromClient(client);

    expect(output).not.toMatch(/createSseClient|makeSseFn|\bsse: \{/);
    expect(output).toContain("trace: makeMethodFn('TRACE')");
    expect(output).toContain("const _buildUrl");
    expect(syntaxErrors("client.gen.ts", output)).toEqual([]);
  });

  it("should only delete the SSE import, makeSseFn and the sse property", () => {
    const runs = deletedRuns(client, stripSseFromClient(client));

    expect(runs.map((run) => run[0])).toEqual([
      "import { createSseClient } from '../core/serverSentEvents.gen';",
      "  const makeSseFn = (method: Uppercase<HttpMethod>) => async (options: RequestOptions) => {",
      "    sse: {",
    ]);
    expect(runs[1]!.at(-2)).toBe("  };");
    expect(runs[2]!.at(-1)).toBe("    },");
  });

  it("should throw instead of silently skipping when the code is already gone or changed", () => {
    const stripped = stripSseFromClient(client);

    expect(() => stripSseFromClient(stripped)).toThrow(/strip-sse: expected exactly one/);
  });
});
