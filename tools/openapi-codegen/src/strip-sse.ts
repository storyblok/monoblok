/**
 * Removes the server-sent events (SSE) runtime from the bundled `@hey-api/client-ky` client.
 *
 * hey-api always bundles `client.sse.*`, and offers no option to leave it out. Neither API client
 * exposes the raw hey-api client, so nothing can reach it, yet it ships in every consumer bundle
 * (~0.8 KB gzip). Only the runtime goes: the generated types, including `core/serverSentEvents.gen.ts`
 * and the `sse` member of the internal `Client` type, stay as hey-api writes them. With no runtime
 * import left, bundlers drop `serverSentEvents.gen.ts`.
 *
 * Every edit must match exactly once. When a hey-api upgrade changes the generated code, this
 * throws and generation fails, rather than silently leaving the SSE runtime in.
 */

const SSE_IMPORT = "import { createSseClient } from '../core/serverSentEvents.gen';\n";
const MAKE_SSE_FN_START = "  const makeSseFn = ";
const MAKE_SSE_FN_END = "\n  };\n\n";
const SSE_PROPERTY_START = "    sse: {\n";
const SSE_PROPERTY_END = "\n    },\n";

function indexOfOnce(source: string, search: string, file: string): number {
  const index = source.indexOf(search);
  if (index === -1 || source.indexOf(search, index + 1) !== -1) {
    throw new Error(
      `strip-sse: expected exactly one ${JSON.stringify(search)} in ${file}. ` +
        "The generated hey-api client changed; update tools/openapi-codegen/src/strip-sse.ts.",
    );
  }
  return index;
}

/** Cuts from the single occurrence of `start` through the end of the first `end` after it. */
function cutBlock(source: string, start: string, end: string, file: string): string {
  const from = indexOfOnce(source, start, file);
  const endIndex = source.indexOf(end, from);
  if (endIndex === -1) {
    throw new Error(`strip-sse: no end of ${JSON.stringify(start.trim())} block in ${file}.`);
  }
  return source.slice(0, from) + source.slice(endIndex + end.length);
}

/** Strips the SSE runtime from the generated `client/client.gen.ts`. */
export function stripSseFromClient(source: string): string {
  const file = "client/client.gen.ts";
  let output = source;
  const importIndex = indexOfOnce(output, SSE_IMPORT, file);
  output = output.slice(0, importIndex) + output.slice(importIndex + SSE_IMPORT.length);
  output = cutBlock(output, MAKE_SSE_FN_START, MAKE_SSE_FN_END, file);
  output = cutBlock(output, SSE_PROPERTY_START, SSE_PROPERTY_END, file);
  if (output.includes("createSseClient") || output.includes("makeSseFn")) {
    throw new Error(`strip-sse: SSE runtime still referenced in ${file} after stripping.`);
  }
  return output;
}
