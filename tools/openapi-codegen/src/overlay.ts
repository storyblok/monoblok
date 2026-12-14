/**
 * Applies OpenAPI Overlay documents with the Speakeasy CLI, pinned in
 * `.speakeasy-version`. `--strict` fails generation when an action's target
 * matches nothing, which means the upstream spec moved under the overlay.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "pathe";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { TOOL_ROOT } from "./paths.ts";

const SPEAKEASY_VERSION_PATH = resolve(TOOL_ROOT, ".speakeasy-version");
const SPEAKEASY_INSTALL_URL = "https://www.speakeasy.com/docs/speakeasy-cli/getting-started";

function runSpeakeasy(args: string[]): string {
  const result = spawnSync("speakeasy", args, { encoding: "utf8" });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(
      `speakeasy ${args.join(" ")} exited with code ${result.status}:\n${result.stderr}${result.stdout}`,
    );
  }
  return result.stdout + result.stderr;
}

function checkSpeakeasyVersion(): void {
  const required = readFileSync(SPEAKEASY_VERSION_PATH, "utf8").trim();
  let output: string;
  try {
    output = runSpeakeasy(["--version"]);
  } catch (error) {
    if (isMissingBinary(error)) {
      throw new Error(
        `Speakeasy CLI not found on PATH. Install ${required} (pinned in .speakeasy-version): ${SPEAKEASY_INSTALL_URL}`,
      );
    }
    throw error;
  }
  const installed = output.match(/^speakeasy version (\S+)/m)?.[1];
  if (installed !== required) {
    console.warn(
      `Speakeasy CLI ${required} pinned (.speakeasy-version); found ${installed ?? "unknown"} on PATH. Check the generated output if it differs.`,
    );
  }
}

function isMissingBinary(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/** Returns `spec` with each overlay applied in order. `spec` itself is not changed. */
export function applyOverlays(spec: unknown, overlayPaths: readonly string[]): unknown {
  if (overlayPaths.length === 0) {
    return spec;
  }
  checkSpeakeasyVersion();
  const tempDir = mkdtempSync(resolve(tmpdir(), "openapi-codegen-overlay-"));
  try {
    let current = resolve(tempDir, "step-0.yaml");
    writeFileSync(current, stringifyYaml(spec), "utf8");
    overlayPaths.forEach((overlayPath, index) => {
      const next = resolve(tempDir, `step-${index + 1}.yaml`);
      runSpeakeasy([
        "overlay",
        "apply",
        "--schema",
        current,
        "--overlay",
        overlayPath,
        "--strict",
        "--out",
        next,
      ]);
      current = next;
    });
    return parseYaml(readFileSync(current, "utf8"));
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}
