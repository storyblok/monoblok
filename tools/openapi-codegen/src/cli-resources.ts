/**
 * CLI CRUD resources generated from the Management API spec plus a CLI overlay.
 *
 * The overlay adds one root `x-cli-resources` map. Each entry names the
 * operations behind a resource's verbs and the facts about it the spec doesn't
 * hold: its noun, its unique name field, and where its allowed values come
 * from. Everything else is read from the spec: the field descriptor, the
 * secret fields (`format: password`) and the client types, through the
 * aliases the mapi-client already exports.
 */

import { ALIASES } from "./aliases.ts";
import { isRecord } from "./object.ts";
import {
  buildResourceFields,
  findOperation,
  jsonSchemaOf,
  propertiesOf,
  resolveRef,
  SCHEMA_REF_PREFIX,
  typesOf,
  type ResourceFields,
  type SchemaObject,
} from "./resource-fields.ts";

export const CLI_RESOURCES_KEY = "x-cli-resources";

const VERBS = ["list", "get", "create", "update", "delete"] as const;

type Verb = (typeof VERBS)[number];

export interface AllowedValuesSource {
  /** Operation ID of the request that lists the values. */
  operationId: string;
  /** The client method that sends it, e.g. `allowedActions`. */
  method: string;
  /** The response key that holds the list. */
  listKey: string;
  /** The key of each list item that holds the value. */
  valueField: string;
}

export interface CliResourceDefinition {
  noun: { singular: string; plural: string };
  /** The mapi-client resource that sends the requests: `client.<client>.list()`. */
  client: string;
  /** The key request and response bodies wrap one record in. */
  envelope: string;
  /** The key the list response holds the records in. */
  listKey: string;
  /** The field the API keeps unique per space. */
  nameField?: string;
  operations: Record<Verb, string>;
  allowedValues?: Record<string, AllowedValuesSource>;
}

export interface CliResource {
  /** Prefix of the emitted constants: `webhook` → `webhookFields`, `webhookResourceBase`. */
  id: string;
  definition: CliResourceDefinition;
  fields: ResourceFields;
  secretFields: string[];
  /** The mapi-client type names of the record and the create and update bodies. */
  types: { record: string; create: string; update: string };
}

const IDENTIFIER = /^[a-z][A-Za-z0-9]*$/;

function fail(where: string, message: string): never {
  throw new Error(`${CLI_RESOURCES_KEY}.${where}: ${message}`);
}

function readString(value: unknown, where: string): string {
  if (typeof value !== "string" || value.length === 0) {
    fail(where, "must be a non-empty string.");
  }
  return value;
}

function readObject(value: unknown, where: string): Record<string, unknown> {
  if (!isRecord(value)) {
    fail(where, "must be an object.");
  }
  return value;
}

function assertKnownKeys(value: Record<string, unknown>, known: readonly string[], where: string) {
  const unknown = Object.keys(value).filter((key) => !known.includes(key));
  if (unknown.length > 0) {
    fail(where, `unknown keys: ${unknown.join(", ")}.`);
  }
}

function readAllowedValues(value: unknown, where: string): AllowedValuesSource {
  const source = readObject(value, where);
  const keys = ["operationId", "method", "listKey", "valueField"] as const;
  assertKnownKeys(source, keys, where);
  return {
    operationId: readString(source.operationId, `${where}.operationId`),
    method: readString(source.method, `${where}.method`),
    listKey: readString(source.listKey, `${where}.listKey`),
    valueField: readString(source.valueField, `${where}.valueField`),
  };
}

function readDefinition(value: unknown, where: string): CliResourceDefinition {
  const definition = readObject(value, where);
  assertKnownKeys(
    definition,
    ["noun", "client", "envelope", "listKey", "nameField", "operations", "allowedValues"],
    where,
  );
  const noun = readObject(definition.noun, `${where}.noun`);
  assertKnownKeys(noun, ["singular", "plural"], `${where}.noun`);
  const operations = readObject(definition.operations, `${where}.operations`);
  assertKnownKeys(operations, VERBS, `${where}.operations`);
  const allowedValues =
    definition.allowedValues === undefined
      ? undefined
      : Object.fromEntries(
          Object.entries(readObject(definition.allowedValues, `${where}.allowedValues`)).map(
            ([field, source]) => [
              field,
              readAllowedValues(source, `${where}.allowedValues.${field}`),
            ],
          ),
        );
  return {
    noun: {
      singular: readString(noun.singular, `${where}.noun.singular`),
      plural: readString(noun.plural, `${where}.noun.plural`),
    },
    client: readString(definition.client, `${where}.client`),
    envelope: readString(definition.envelope, `${where}.envelope`),
    listKey: readString(definition.listKey, `${where}.listKey`),
    nameField:
      definition.nameField === undefined
        ? undefined
        : readString(definition.nameField, `${where}.nameField`),
    operations: Object.fromEntries(
      VERBS.map((verb) => [verb, readString(operations[verb], `${where}.operations.${verb}`)]),
    ) as Record<Verb, string>,
    allowedValues,
  };
}

/** The `x-cli-resources` map of an overlaid spec, checked for shape. */
export function readCliResourceDefinitions(spec: unknown): Map<string, CliResourceDefinition> {
  if (!isRecord(spec) || !isRecord(spec[CLI_RESOURCES_KEY])) {
    throw new Error(`The spec has no ${CLI_RESOURCES_KEY} map. Is the CLI overlay applied?`);
  }
  const definitions = new Map<string, CliResourceDefinition>();
  for (const [id, value] of Object.entries(spec[CLI_RESOURCES_KEY])) {
    if (!IDENTIFIER.test(id)) {
      fail(id, "keys must be camelCase identifiers, e.g. `webhook` or `previewUrl`.");
    }
    definitions.set(id, readDefinition(value, id));
  }
  return definitions;
}

function refName(schema: unknown): string | undefined {
  if (isRecord(schema) && typeof schema.$ref === "string") {
    return schema.$ref.startsWith(SCHEMA_REF_PREFIX)
      ? schema.$ref.slice(SCHEMA_REF_PREFIX.length)
      : undefined;
  }
  return undefined;
}

function requestSchemaName(spec: SchemaObject, operationId: string): string {
  const operation = findOperation(spec, operationId);
  const content = isRecord(operation.requestBody) ? operation.requestBody.content : undefined;
  const json = isRecord(content) ? content["application/json"] : undefined;
  const name = refName(isRecord(json) ? json.schema : undefined);
  if (!name) {
    throw new Error(`The body of "${operationId}" is not a reference to a component schema.`);
  }
  return name;
}

function successResponse(spec: SchemaObject, operationId: string): SchemaObject {
  const operation = findOperation(spec, operationId);
  const responses = isRecord(operation.responses) ? operation.responses : {};
  const status = Object.keys(responses).find((code) => code.startsWith("2"));
  if (!status) {
    throw new Error(`Operation "${operationId}" declares no success response.`);
  }
  return jsonSchemaOf(spec, responses[status]);
}

function recordSchemaName(spec: SchemaObject, operationId: string, envelope: string): string {
  const name = refName(propertiesOf(successResponse(spec, operationId))[envelope]);
  if (!name) {
    throw new Error(
      `"${envelope}" in the response of "${operationId}" is not a reference to a component schema.`,
    );
  }
  return name;
}

function aliasFor(source: string, unwrap: string | undefined): string {
  const alias = ALIASES.find(
    (entry) =>
      entry.spec === "mapi" &&
      entry.source === source &&
      ("unwrap" in entry ? entry.unwrap : undefined) === unwrap,
  );
  if (!alias) {
    const unwrapped = unwrap ? ` with unwrap "${unwrap}"` : "";
    throw new Error(
      `No mapi alias for "${source}"${unwrapped}. Add one in aliases.ts and expose it from the mapi-client first.`,
    );
  }
  return alias.emitAs;
}

function arrayItems(spec: SchemaObject, schema: unknown, where: string): SchemaObject {
  const resolved = resolveRef(spec, schema);
  if (!typesOf(resolved).includes("array")) {
    throw new Error(`${where} is not an array.`);
  }
  return resolveRef(spec, resolved.items);
}

function assertUnpaged(spec: SchemaObject, operationId: string): void {
  const operation = findOperation(spec, operationId);
  const parameters = Array.isArray(operation.parameters) ? operation.parameters : [];
  if (parameters.some((parameter) => isRecord(parameter) && parameter.name === "page")) {
    throw new Error(
      `"${operationId}" pages, and generated resources list in one request. Give the resource a listAll override.`,
    );
  }
}

function isSecret(schema: unknown): boolean {
  return isRecord(schema) && schema.format === "password";
}

function secretFieldsOf(spec: SchemaObject, definition: CliResourceDefinition): string[] {
  const response = successResponse(spec, definition.operations.get);
  const properties = propertiesOf(resolveRef(spec, propertiesOf(response)[definition.envelope]));
  return Object.keys(properties).filter((field) => isSecret(resolveRef(spec, properties[field])));
}

function checkAllowedValues(
  spec: SchemaObject,
  id: string,
  definition: CliResourceDefinition,
  fields: ResourceFields,
): void {
  for (const [field, source] of Object.entries(definition.allowedValues ?? {})) {
    const where = `${id}.allowedValues.${field}`;
    const descriptor = fields.writable[field];
    if (!descriptor || (descriptor.type !== "string" && descriptor.type !== "string[]")) {
      fail(where, "must name a writable string or string list field.");
    }
    const items = arrayItems(
      spec,
      propertiesOf(successResponse(spec, source.operationId))[source.listKey],
      `"${source.listKey}" in the response of "${source.operationId}"`,
    );
    const value = resolveRef(spec, propertiesOf(items)[source.valueField]);
    if (!typesOf(value).includes("string")) {
      fail(where, `"${source.valueField}" of each "${source.listKey}" item is not a string.`);
    }
  }
}

/** Reads one resource from an overlaid spec, failing on anything the generator can't emit. */
export function buildCliResource(
  spec: unknown,
  id: string,
  definition: CliResourceDefinition,
): CliResource {
  if (!isRecord(spec)) {
    throw new Error("The spec is not an object.");
  }
  const { operations, envelope, listKey, nameField } = definition;
  for (const operationId of Object.values(operations)) {
    findOperation(spec, operationId);
  }
  const fields = buildResourceFields(spec, {
    name: id,
    envelope,
    create: operations.create,
    update: operations.update,
    read: operations.get,
  });
  const jsonFields = Object.entries(fields.writable)
    .filter(([, field]) => field.type === "json")
    .map(([name]) => name);
  if (jsonFields.length > 0) {
    fail(id, `generated resources don't support json fields yet: ${jsonFields.join(", ")}.`);
  }
  if (nameField !== undefined && fields.writable[nameField]?.type !== "string") {
    fail(`${id}.nameField`, `"${nameField}" is not a writable string field.`);
  }
  assertUnpaged(spec, operations.list);
  const listed = arrayItems(
    spec,
    propertiesOf(successResponse(spec, operations.list))[listKey],
    `"${listKey}" in the response of "${operations.list}"`,
  );
  const record = recordSchemaName(spec, operations.get, envelope);
  if (listed !== resolveRef(spec, { $ref: `${SCHEMA_REF_PREFIX}${record}` })) {
    fail(`${id}.listKey`, `"${operations.list}" doesn't list "${record}" records.`);
  }
  checkAllowedValues(spec, id, definition, fields);
  return {
    id,
    definition,
    fields,
    secretFields: secretFieldsOf(spec, definition),
    types: {
      record: aliasFor(record, undefined),
      create: aliasFor(requestSchemaName(spec, operations.create), envelope),
      update: aliasFor(requestSchemaName(spec, operations.update), envelope),
    },
  };
}

export function buildCliResources(spec: unknown): CliResource[] {
  return [...readCliResourceDefinitions(spec)].map(([id, definition]) =>
    buildCliResource(spec, id, definition),
  );
}

/** Where the emitted module imports the CLI's own code from, relative to the output file. */
export interface CliResourceImports {
  /** Exports `getMapiClient()`. */
  client: string;
  /** Exports `requestBodies`, `CrudResourceBase` and `Payload`. */
  crud: string;
}

const literal = (value: unknown) => JSON.stringify(value);

function renderAllowedValues(resource: CliResource): string[] {
  const entries = Object.entries(resource.definition.allowedValues ?? {});
  if (entries.length === 0) {
    return [];
  }
  const { client } = resource.definition;
  return [
    "      allowedValues: {",
    ...entries.flatMap(([field, source]) => [
      `        ${literal(field)}: async () => {`,
      `          const { data } = await client.${client}.${source.method}({ path, throwOnError: true });`,
      `          return data.${source.listKey}.map((item) => item.${source.valueField});`,
      "        },",
    ]),
    "      },",
  ];
}

function renderResource(resource: CliResource): string {
  const { id, types, definition } = resource;
  const { client, envelope, listKey, nameField, noun } = definition;
  const nounName = `${id}Noun`;
  const bodies = `${id}Bodies`;
  return [
    `const ${nounName}: Noun = ${literal(noun)};`,
    "",
    `const ${bodies} = requestBodies<${types.update}>()(${id}Fields, {}, ${nounName});`,
    "",
    `const to${capitalize(id)}Create = (payload: Payload): ${types.create} => ${bodies}.create(payload);`,
    "",
    `const to${capitalize(id)}Update = (payload: Payload): ${types.update} => ${bodies}.update(payload);`,
    "",
    `export const ${id}ResourceBase: CrudResourceBase<${types.record}> = {`,
    `  noun: ${nounName},`,
    `  fields: ${id}Fields,`,
    `  secretFields: ${literal(resource.secretFields)},`,
    ...(nameField === undefined ? [] : [`  nameField: ${literal(nameField)},`]),
    "  connect: ({ spaceId }) => {",
    "    const client = getMapiClient();",
    "    const path = { space_id: spaceId };",
    "    return {",
    "      listAll: async () => {",
    `        const { data } = await client.${client}.list({ path, throwOnError: true });`,
    `        return data.${listKey};`,
    "      },",
    "      get: async (id) => {",
    `        const { data } = await client.${client}.get(id, { path, throwOnError: true });`,
    `        return data.${envelope};`,
    "      },",
    "      create: async (payload) => {",
    `        const { data } = await client.${client}.create({`,
    "          path,",
    `          body: { ${envelope}: to${capitalize(id)}Create(payload) },`,
    "          throwOnError: true,",
    "        });",
    `        return data.${envelope};`,
    "      },",
    "      update: async (id, payload) => {",
    `        const { data } = await client.${client}.update(id, {`,
    "          path,",
    `          body: { ${envelope}: to${capitalize(id)}Update(payload) },`,
    "          throwOnError: true,",
    "        });",
    `        return data.${envelope};`,
    "      },",
    "      delete: async (id) => {",
    `        await client.${client}.delete(id, { path, throwOnError: true });`,
    "      },",
    ...renderAllowedValues(resource),
    "    };",
    "  },",
    "};",
    "",
  ].join("\n");
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/** Renders the `<id>ResourceBase` constants. Field descriptors come from `./resource-fields.gen`. */
export function renderCliResources(
  resources: readonly CliResource[],
  imports: CliResourceImports,
): string {
  const typeNames = [
    ...new Set(resources.flatMap(({ types }) => [types.record, types.create, types.update])),
  ].sort();
  const fieldNames = resources.map(({ id }) => `${id}Fields`).sort();
  return [
    "// Generated by @storyblok/openapi-codegen. Do not edit by hand.",
    "",
    `import type { ${typeNames.join(", ")} } from "@storyblok/management-api-client";`,
    `import { getMapiClient } from ${literal(imports.client)};`,
    `import { requestBodies } from ${literal(imports.crud)};`,
    `import type { CrudResourceBase, Noun, Payload } from ${literal(imports.crud)};`,
    `import { ${fieldNames.join(", ")} } from "./resource-fields.gen";`,
    "",
    ...resources.map(renderResource),
  ].join("\n");
}
