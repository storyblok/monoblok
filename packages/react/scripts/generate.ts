#!/usr/bin/env -S node --experimental-strip-types --no-warnings=ExperimentalWarning
/**
 * Generates the block-data types for `@storyblok/react` from the OpenAPI
 * specs. Requests `Story` and `BlockContent` — the minimal set needed to back
 * `BlockContent`.
 */

import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { generate } from "@storyblok/openapi-codegen";

const PKG_ROOT = resolve(fileURLToPath(import.meta.url), "../..");

await generate({
  outDir: resolve(PKG_ROOT, "src/generated"),
  include: ["Story", "BlockContent"],
});
