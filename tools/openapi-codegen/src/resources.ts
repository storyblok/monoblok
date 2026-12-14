/**
 * Generates Management API client resources (`client.webhooks.list()` and so on)
 * from the spec's operations.
 *
 * A consumer names each resource and maps its method names to operation ids;
 * everything else comes from the spec: positional arguments from path
 * parameters, `query` and `body` options from parameters and the request body,
 * the result type from the first success response, and the doc comment from
 * the summary.
 *
 * The generated factories import their runtime from the consumer:
 * `ApiResponse`, `FetchOptions`, and `MapiResourceDeps` from `src/client.ts`,
 * and `buildCallOptions`, `resolveSpaceId`, and `SpaceIdPathOverride` from
 * `src/resources/shared.ts`.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "pathe";
import { parse as parseYaml } from "yaml";
import { isRecord } from "./object.ts";
import { RESOURCES_DIR } from "./output-dir.ts";
import { applySpecPatches } from "./patches.ts";

export interface ResourceSpec {
  /** Names the factory (`webhooks` → `createWebhooksResource`) and its file. */
  name: string;
  /** Positional argument for the `{id}` path parameter, e.g. `webhookId`. */
  idArgument?: string;
  /** Method name → the spec's `operationId`, which names the SDK function. */
  methods: Record<string, string>;
}

const HTTP_METHODS = ["get", "post", "put", "patch", "delete"] as const;
const SPACE_ID_PARAM = "space_id";
const RUNTIME_CLIENT_IMPORT = "../../client";
const RUNTIME_SHARED_IMPORT = "../../resources/shared";

interface Operation {
  operationId: string;
  summary?: string;
  pathParams: string[];
  hasQuery: boolean;
  requiresQuery: boolean;
  hasBody: boolean;
  requiresBody: boolean;
  successStatus: string | undefined;
}

interface Parameter {
  in: string;
  name: string;
  required: boolean;
}

function resolveParameter(spec: Record<string, unknown>, value: unknown): Parameter | undefined {
  let parameter = value;
  if (isRecord(parameter) && typeof parameter.$ref === "string") {
    const name = parameter.$ref.split("/").pop() ?? "";
    const components = isRecord(spec.components) ? spec.components : {};
    const parameters = isRecord(components.parameters) ? components.parameters : {};
    parameter = parameters[name];
  }
  if (
    !isRecord(parameter) ||
    typeof parameter.in !== "string" ||
    typeof parameter.name !== "string"
  ) {
    return undefined;
  }
  return { in: parameter.in, name: parameter.name, required: parameter.required === true };
}

function findOperations(spec: unknown): Map<string, Operation> {
  const operations = new Map<string, Operation>();
  if (!isRecord(spec) || !isRecord(spec.paths)) {
    return operations;
  }
  for (const [path, item] of Object.entries(spec.paths)) {
    if (!isRecord(item)) {
      continue;
    }
    const sharedParameters = Array.isArray(item.parameters) ? item.parameters : [];
    for (const method of HTTP_METHODS) {
      const operation = item[method];
      if (!isRecord(operation) || typeof operation.operationId !== "string") {
        continue;
      }
      const parameters = [
        ...sharedParameters,
        ...(Array.isArray(operation.parameters) ? operation.parameters : []),
      ]
        .map((parameter) => resolveParameter(spec, parameter))
        .filter((parameter) => parameter !== undefined);
      const queryParams = parameters.filter((parameter) => parameter.in === "query");
      const requestBody = isRecord(operation.requestBody) ? operation.requestBody : undefined;
      const responses = isRecord(operation.responses) ? Object.keys(operation.responses) : [];
      const successStatus = responses.filter((status) => /^2\d\d$/.test(status)).sort()[0];
      operations.set(operation.operationId, {
        operationId: operation.operationId,
        summary: typeof operation.summary === "string" ? operation.summary : undefined,
        // Path order, so positional arguments read like the URL.
        pathParams: [...path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]!),
        hasQuery: queryParams.length > 0,
        requiresQuery: queryParams.some((parameter) => parameter.required),
        hasBody: requestBody !== undefined,
        requiresBody: requestBody?.required === true,
        successStatus,
      });
    }
  }
  return operations;
}

function pascalCase(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function camelCase(value: string): string {
  return value.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
}

function argumentName(resource: ResourceSpec, param: string): string {
  if (param !== "id") {
    return camelCase(param);
  }
  if (!resource.idArgument) {
    throw new Error(
      `Resource "${resource.name}" needs an \`idArgument\` for its {id} path parameter.`,
    );
  }
  return resource.idArgument;
}

function renderMethod(resource: ResourceSpec, methodName: string, operation: Operation): string {
  const typePrefix = pascalCase(operation.operationId);
  const dataType = `${typePrefix}Data`;
  const resultType = `${typePrefix}Responses[${operation.successStatus}]`;
  const usesSpaceId = operation.pathParams.includes(SPACE_ID_PARAM);
  const positional = operation.pathParams
    .filter((param) => param !== SPACE_ID_PARAM)
    .map((param) => ({ param, argument: argumentName(resource, param) }));

  const optionFields = [
    operation.hasBody && `body${operation.requiresBody ? "" : "?"}: ${dataType}["body"];`,
    operation.hasQuery && `query${operation.requiresQuery ? "" : "?"}: ${dataType}["query"];`,
    "signal?: AbortSignal;",
    "throwOnError?: ThrowOnError;",
    "fetchOptions?: FetchOptions;",
  ].filter((field) => typeof field === "string");
  const optionsRequired = operation.requiresBody || operation.requiresQuery;
  const optionsType = `{\n${optionFields.map((field) => `        ${field}`).join("\n")}\n      }${usesSpaceId ? " & SpaceIdPathOverride" : ""}`;
  const destructured = [
    operation.hasBody && "body",
    operation.hasQuery && "query",
    "signal",
    usesSpaceId && "path",
    "throwOnError",
    "fetchOptions",
  ].filter((name) => typeof name === "string");

  const pathEntries = operation.pathParams.map((param) =>
    param === SPACE_ID_PARAM
      ? `${SPACE_ID_PARAM}: resolvedSpaceId`
      : `${param}: ${positional.find((entry) => entry.param === param)!.argument}`,
  );
  const callFields = [
    "client,",
    pathEntries.length > 0 && `path: { ${pathEntries.join(", ")} },`,
    operation.hasBody && "body,",
    operation.hasQuery && "query,",
    "signal,",
    "...buildCallOptions(client, throwOnError, fetchOptions),",
  ].filter((field) => typeof field === "string");

  const parameters = [
    ...positional.map(({ param, argument }) => `${argument}: ${dataType}["path"]["${param}"],`),
    `options: ${optionsType}${optionsRequired ? "" : " = {}"},`,
  ];

  return [
    operation.summary ? `    /** ${operation.summary} */` : undefined,
    `    ${methodName}<ThrowOnError extends boolean = DefaultThrowOnError>(`,
    ...parameters.map((parameter) => `      ${parameter}`),
    `    ): Promise<ApiResponse<${resultType}, ThrowOnError>> {`,
    `      const { ${destructured.join(", ")} } = options;`,
    usesSpaceId ? "      const resolvedSpaceId = getSpaceId(path);" : undefined,
    `      return wrapRequest<${resultType}, ThrowOnError>(`,
    "        () =>",
    `          sdk.${operation.operationId}({`,
    ...callFields.map((field) => `            ${field}`),
    "          }),",
    "        throwOnError,",
    "      );",
    "    },",
  ]
    .filter((line) => line !== undefined)
    .join("\n");
}

/**
 * Renders the TypeScript module for one resource. `sdk` is the generated SDK
 * directory next to `resources/` (`mapi`).
 */
export function renderResource(spec: unknown, sdk: string, resource: ResourceSpec): string {
  const operations = findOperations(spec);
  const entries = Object.entries(resource.methods).map(([methodName, operationId]) => {
    const operation = operations.get(operationId);
    if (!operation) {
      throw new Error(
        `Resource "${resource.name}" maps \`${methodName}\` to unknown operation "${operationId}".`,
      );
    }
    if (!operation.successStatus) {
      throw new Error(`Operation "${operationId}" declares no success response.`);
    }
    return { methodName, operation };
  });
  const usesSpaceId = entries.some(({ operation }) =>
    operation.pathParams.includes(SPACE_ID_PARAM),
  );
  const types = [
    ...new Set(
      entries.flatMap(({ operation }) => {
        const prefix = pascalCase(operation.operationId);
        const usesData =
          operation.hasBody ||
          operation.hasQuery ||
          operation.pathParams.some((param) => param !== SPACE_ID_PARAM);
        return usesData ? [`${prefix}Data`, `${prefix}Responses`] : [`${prefix}Responses`];
      }),
    ),
  ].sort();
  const sharedImports = usesSpaceId
    ? `import { buildCallOptions, resolveSpaceId, type SpaceIdPathOverride } from "${RUNTIME_SHARED_IMPORT}";`
    : `import { buildCallOptions } from "${RUNTIME_SHARED_IMPORT}";`;

  return `// Generated by @storyblok/openapi-codegen. Do not edit by hand.

import * as sdk from "../${sdk}/sdk.gen";
import type {
${types.map((type) => `  ${type},`).join("\n")}
} from "../${sdk}/types.gen";
import type { ApiResponse, FetchOptions, MapiResourceDeps } from "${RUNTIME_CLIENT_IMPORT}";
${sharedImports}

export function create${pascalCase(camelCase(resource.name))}Resource<DefaultThrowOnError extends boolean = false>(
  deps: MapiResourceDeps<DefaultThrowOnError>,
) {
  const { client, ${usesSpaceId ? "spaceId, " : ""}wrapRequest } = deps;
${usesSpaceId ? '  const getSpaceId = (path?: SpaceIdPathOverride["path"]) => resolveSpaceId(spaceId, path);\n' : ""}
  return {
${entries.map(({ methodName, operation }) => renderMethod(resource, methodName, operation)).join("\n")}
  };
}
`;
}

/** Writes one `<outDir>/resources/<name>.gen.ts` per resource. */
export function emitResources(
  specPath: string,
  sdk: "mapi",
  outDir: string,
  resources: readonly ResourceSpec[],
): void {
  const spec: unknown = parseYaml(readFileSync(specPath, "utf8"));
  // The same patches the type generator applies, so both agree on every operation.
  applySpecPatches(sdk, spec);
  const resourcesDir = resolve(outDir, RESOURCES_DIR);
  mkdirSync(resourcesDir, { recursive: true });
  for (const resource of resources) {
    writeFileSync(
      resolve(resourcesDir, `${resource.name}.gen.ts`),
      renderResource(spec, sdk, resource),
      "utf8",
    );
  }
}
