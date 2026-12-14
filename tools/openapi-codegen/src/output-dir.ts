import { mkdirSync, rmSync } from "node:fs";
import { resolve } from "pathe";
import { SPEC_SOURCES } from "./aliases.ts";

/** The subdirectory `generate()` copies the wrapper templates into. */
export const WRAPPER_TYPES_DIR = "types";

/** The subdirectory `generate()` writes the client resources into. */
export const RESOURCES_DIR = "resources";

/**
 * The subdirectories `generate()` writes under a consumer's `outDir`: one per
 * spec (types, SDK, Zod schemas), `types/` for the wrapper templates, and
 * `resources/` for the client resources.
 * Derived from `SPEC_SOURCES` so a new spec is cleared without another edit.
 */
export const GENERATED_SUBDIRS = [...SPEC_SOURCES, WRAPPER_TYPES_DIR, RESOURCES_DIR] as const;

/**
 * Clears the previous run's output so removed types don't linger. Only the
 * subdirectories `generate()` owns are removed: a consumer may keep other
 * generated files in the same `outDir` (e.g. `@storyblok/richtext`'s render
 * map), and those must survive a regeneration.
 */
export function clearGeneratedOutput(outDir: string): void {
  for (const dir of GENERATED_SUBDIRS) {
    rmSync(resolve(outDir, dir), { recursive: true, force: true });
  }
  mkdirSync(outDir, { recursive: true });
}
