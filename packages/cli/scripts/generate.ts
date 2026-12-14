#!/usr/bin/env tsx

import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { generate } from "@storyblok/openapi-codegen";

const PKG_ROOT = resolve(fileURLToPath(import.meta.url), "../..");

// Emit src/generated/overlay/types.gen.ts and the CRUD resources declared in
// openapi/cli.overlay.yaml. The output is not formatted: `src/generated/` is
// excluded from `vp fmt` (see .prettierignore) so regenerating never fights the
// formatter.
await generate({
  outDir: resolve(PKG_ROOT, "src/generated"),
  include: ["RichTextDoc", "RichTextNode", "RichTextMark"],
  cliResources: {
    overlays: [resolve(PKG_ROOT, "openapi/cli.overlay.yaml")],
    imports: { client: "../../api", crud: "../../lib/crud" },
  },
});
