import type {
  AppProvision,
  AppProvisionUpdateRequest,
  FieldType,
} from "@storyblok/management-api-client";
import { getMapiClient } from "../../api";
import { isGone } from "../../lib/crud/commands";
import { toCrudError } from "../../lib/crud/errors";

/** What installing a space plugin needs to know about it. */
export type InstallablePlugin = {
  id: number;
  slug: string;
  name: string;
  plan_level: number | null;
  terms: { key?: string; name?: string; url?: string }[];
  /** A plugin hosted outside Storyblok asks for access to the space when first opened. */
  embedded_app_url?: string | null;
  /** Lab plugins are offered per space and missing from the catalog. */
  lab?: true;
};

/** A plugin looked up by ID, or by its unique name or slug. */
export type PluginRef = { id?: number; name?: string };

const PER_PAGE = 100;

async function allPages<T>(fetchPage: (page: number) => Promise<T[]>): Promise<T[]> {
  const items: T[] = [];
  for (let page = 1; ; page += 1) {
    const batch = await fetchPage(page);
    items.push(...batch);
    if (batch.length < PER_PAGE) {
      return items;
    }
  }
}

async function orUndefinedIfGone<T>(request: () => Promise<T>): Promise<T | undefined> {
  try {
    return await request();
  } catch (maybeError) {
    if (isGone(maybeError)) {
      return undefined;
    }
    throw maybeError;
  }
}

/** Org and partner endpoints refuse a user who is in neither: nothing to list then. */
async function orEmptyIfRefused<T>(request: () => Promise<T[]>): Promise<T[]> {
  try {
    return await request();
  } catch (maybeError) {
    const { status } = toCrudError(maybeError);
    if (status === 403 || status === 404) {
      return [];
    }
    throw maybeError;
  }
}

export async function listSpacePlugins(spaceId: number): Promise<AppProvision[]> {
  const { data } = await getMapiClient().appProvisions.list({
    path: { space_id: spaceId },
    throwOnError: true,
  });
  return data.app_provisions;
}

export async function getSpacePlugin(spaceId: number, appId: number) {
  const { data } = await getMapiClient().appProvisions.get(appId, {
    path: { space_id: spaceId },
    throwOnError: true,
  });
  return data;
}

export async function installSpacePlugin(spaceId: number, appId: number): Promise<void> {
  await getMapiClient().appProvisions.install({
    path: { space_id: spaceId },
    body: { app_provision: { app_id: appId } },
    throwOnError: true,
  });
}

export async function updateSpacePlugin(
  spaceId: number,
  appId: number,
  appProvision: AppProvisionUpdateRequest["app_provision"],
): Promise<AppProvision> {
  const { data } = await getMapiClient().appProvisions.update(appId, {
    path: { space_id: spaceId },
    body: { app_provision: appProvision },
    throwOnError: true,
  });
  return data.app_provision;
}

export async function uninstallSpacePlugin(spaceId: number, appId: number): Promise<void> {
  await getMapiClient().appProvisions.uninstall(appId, {
    path: { space_id: spaceId },
    throwOnError: true,
  });
}

export async function listLabPlugins(spaceId: number): Promise<InstallablePlugin[]> {
  const { data } = await getMapiClient().labApps.list({
    path: { space_id: spaceId },
    throwOnError: true,
  });
  return data.allowed_apps.map((app) => ({ ...app, plan_level: null, lab: true }));
}

/** Every plugin of the catalog the caller can install in the space, lab plugins included. */
export async function listInstallablePlugins(spaceId: number): Promise<InstallablePlugin[]> {
  const client = getMapiClient();
  const catalog = await allPages(async (page) => {
    const { data } = await client.apps.list({
      query: { space_id: spaceId, page, per_page: PER_PAGE },
      throwOnError: true,
    });
    return data.apps;
  });
  const lab = await listLabPlugins(spaceId);
  const catalogIds = new Set(catalog.map((app) => app.id));
  return [...catalog, ...lab.filter((app) => !catalogIds.has(app.id))];
}

async function getCatalogPlugin(
  spaceId: number,
  idOrSlug: number | string,
): Promise<InstallablePlugin | undefined> {
  return orUndefinedIfGone(async () => {
    const { data } = await getMapiClient().apps.get(idOrSlug, {
      query: { space_id: spaceId },
      throwOnError: true,
    });
    const { app } = data;
    // The private view an app's own developer gets lists no terms.
    return {
      ...app,
      plan_level: app.plan_level ?? null,
      terms: "terms" in app ? app.terms : [],
    };
  });
}

/**
 * The space plugin a reference names: by ID first, then by slug, from the
 * catalog, then from the space's lab plugins, which the catalog leaves out.
 */
export async function findInstallablePlugin(
  spaceId: number,
  { id, name }: PluginRef,
): Promise<InstallablePlugin | undefined> {
  const fromCatalog =
    (id === undefined ? undefined : await getCatalogPlugin(spaceId, id)) ??
    (name === undefined ? undefined : await getCatalogPlugin(spaceId, name));
  if (fromCatalog) {
    return fromCatalog;
  }
  const lab = await listLabPlugins(spaceId);
  return (
    lab.find((app) => id !== undefined && app.id === id) ??
    lab.find((app) => name !== undefined && app.slug === name)
  );
}

/** Field plugin names are unique across Storyblok, so a name finds one. */
async function findFieldTypeIdByName(name: string): Promise<number | undefined> {
  const { data } = await getMapiClient().fieldTypes.list({
    query: { search: name, paginated: 1, per_page: PER_PAGE },
    throwOnError: true,
  });
  return data.field_types.find((fieldType) => fieldType.name === name)?.id;
}

export async function getFieldPlugin(id: number): Promise<FieldType | undefined> {
  return orUndefinedIfGone(async () => {
    const { data } = await getMapiClient().fieldTypes.get(id, { throwOnError: true });
    return data.field_type;
  });
}

export async function findFieldPlugin({ id, name }: PluginRef): Promise<FieldType | undefined> {
  const byId = id === undefined ? undefined : await getFieldPlugin(id);
  if (byId || name === undefined) {
    return byId;
  }
  const idByName = await findFieldTypeIdByName(name);
  return idByName === undefined ? undefined : getFieldPlugin(idByName);
}

/**
 * The field plugins the caller can assign: their own, their organization's,
 * and their partner's. Listing returns no space assignments, so each one is
 * read on its own.
 */
export async function listOwnedFieldPlugins(): Promise<FieldType[]> {
  const client = getMapiClient();
  const { data: own } = await client.fieldTypes.list({
    query: { only_mine: 1 },
    throwOnError: true,
  });
  const org = await orEmptyIfRefused(() =>
    allPages(async (page) => {
      const { data } = await client.orgFieldTypes.list({
        query: { page, per_page: PER_PAGE },
        throwOnError: true,
      });
      return data.field_types;
    }),
  );
  const partner = await orEmptyIfRefused(() =>
    allPages(async (page) => {
      const { data } = await client.partnerFieldTypes.list({
        query: { page, per_page: PER_PAGE },
        throwOnError: true,
      });
      return data.field_types;
    }),
  );
  const ids = [...new Set([...own.field_types, ...org, ...partner].map(({ id }) => id))];
  const fieldTypes: FieldType[] = [];
  for (const id of ids) {
    const fieldType = await getFieldPlugin(id);
    if (fieldType) {
      fieldTypes.push(fieldType);
    }
  }
  return fieldTypes;
}

/**
 * Replaces the spaces a field plugin is assigned to: the API has no call to
 * add or remove one space. `fieldType` must be freshly read, so a space
 * assigned since is kept.
 */
export async function setFieldPluginSpaces(
  fieldType: FieldType,
  spaceIds: number[],
): Promise<void> {
  const client = getMapiClient();
  const body = { field_type: { space_ids: spaceIds } };
  if (fieldType.belongs_to_partner) {
    await client.partnerFieldTypes.update(fieldType.id, { body, throwOnError: true });
  } else if (fieldType.belongs_to_org) {
    await client.orgFieldTypes.update(fieldType.id, { body, throwOnError: true });
  } else {
    await client.fieldTypes.update(fieldType.id, { body, throwOnError: true });
  }
}

export async function acceptTerms(spaceId: number, keys: string[]): Promise<void> {
  const client = getMapiClient();
  for (const key of keys) {
    await client.disclaimers.create({
      body: { space_id: spaceId, disclaimer: key },
      throwOnError: true,
    });
  }
}
