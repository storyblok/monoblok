import type {
  AppProvision,
  AppProvisionUpdateRequest,
  FieldType,
} from "@storyblok/management-api-client";
import { getMapiClient } from "../../api";
import { isGone } from "../../lib/crud/commands";
import { CrudError, toCrudError } from "../../lib/crud/errors";

/** Terms a space accepts once, for every plugin that has them. */
export type PluginTerms = { id?: number; key?: string; name?: string; url?: string };

/** What installing a space plugin needs to know about it. */
export type InstallablePlugin = {
  id: number;
  slug: string;
  name: string;
  plan_level: number | null;
  terms: PluginTerms[];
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

/**
 * Org and partner endpoints refuse a user outside an org or partner, or
 * without the org admin role: nothing to list then. The partner endpoint
 * refuses with a 401, for a login the space's plugin list just accepted.
 */
async function listUnlessRefused<T>(
  request: () => Promise<T[]>,
): Promise<{ items: T[]; refusedWith?: number }> {
  try {
    return { items: await request() };
  } catch (maybeError) {
    const { status } = toCrudError(maybeError);
    if (status === 401 || status === 403 || status === 404) {
      return { items: [], refusedWith: status };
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
  await getMapiClient().appProvisions.create({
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
  await getMapiClient().appProvisions.delete(appId, {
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
async function getFieldPlugin(idOrName: number | string): Promise<FieldType | undefined> {
  return orUndefinedIfGone(async () => {
    const { data } = await getMapiClient().fieldTypes.get(idOrName, { throwOnError: true });
    return data.field_type;
  });
}

export async function findFieldPlugin({ id, name }: PluginRef): Promise<FieldType | undefined> {
  return (
    (id === undefined ? undefined : await getFieldPlugin(id)) ??
    (name === undefined ? undefined : await getFieldPlugin(name))
  );
}

/**
 * The field plugins the caller can assign: their own, their organization's,
 * and their partner's. Listing returns no space assignments, so each one is
 * read on its own. Only org admins can list the org's field plugins.
 */
export async function listOwnedFieldPlugins(): Promise<{
  fieldTypes: FieldType[];
  orgAdminRequired: boolean;
}> {
  const client = getMapiClient();
  const { data: own } = await client.fieldTypes.list({
    query: { only_mine: 1 },
    throwOnError: true,
  });
  const org = await listUnlessRefused(() =>
    allPages(async (page) => {
      const { data } = await client.orgFieldTypes.list({
        query: { page, per_page: PER_PAGE },
        throwOnError: true,
      });
      return data.field_types;
    }),
  );
  const partner = await listUnlessRefused(() =>
    allPages(async (page) => {
      const { data } = await client.partnerFieldTypes.list({
        query: { page, per_page: PER_PAGE },
        throwOnError: true,
      });
      return data.field_types;
    }),
  );
  const ids = [
    ...new Set([...own.field_types, ...org.items, ...partner.items].map(({ id }) => id)),
  ];
  const fieldTypes: FieldType[] = [];
  for (const id of ids) {
    const fieldType = await getFieldPlugin(id);
    if (fieldType) {
      fieldTypes.push(fieldType);
    }
  }
  return { fieldTypes, orgAdminRequired: org.refusedWith === 403 };
}

async function writeFieldPluginSpaces(fieldType: FieldType, spaceIds: number[]): Promise<void> {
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

/**
 * Replaces the field plugin's spaces: the API can't add or remove one. A
 * space assigned after `fieldType` was read is dropped. `bundledHint` says how
 * a field plugin that came with a space plugin gets there instead.
 */
async function setFieldPluginSpaces(
  fieldType: FieldType,
  spaceIds: number[],
  bundledHint: string,
): Promise<void> {
  try {
    await writeFieldPluginSpaces(fieldType, spaceIds);
  } catch (maybeError) {
    // The plugin was just read, so a 404 means the caller can see it but
    // doesn't own it. The partner endpoint refuses a non-partner with a 401,
    // the org endpoint a member without the admin role with a 403.
    const { status } = toCrudError(maybeError);
    if (
      status === 404 ||
      (status === 401 && fieldType.belongs_to_partner) ||
      (status === 403 && fieldType.belongs_to_org)
    ) {
      throw new CrudError(
        `You can't change this field plugin's spaces: only its owner can (the user who owns it, an admin of its organization, or a member of its partner). ${bundledHint}`,
        { cause: maybeError },
      );
    }
    throw maybeError;
  }
}

export async function assignFieldPlugin(fieldType: FieldType, spaceId: number): Promise<void> {
  await setFieldPluginSpaces(
    fieldType,
    [...fieldType.space_ids, spaceId],
    "A field plugin that came with a space plugin is assigned when you install that plugin.",
  );
}

export async function unassignFieldPlugin(fieldType: FieldType, spaceId: number): Promise<void> {
  await setFieldPluginSpaces(
    fieldType,
    fieldType.space_ids.filter((id) => id !== spaceId),
    "A field plugin that came with a space plugin leaves the space when that plugin is uninstalled.",
  );
}

/** The IDs of the terms the space has accepted, whoever accepted them. */
export async function listAcceptedTermIds(spaceId: number): Promise<number[]> {
  const { data } = await getMapiClient().spaces.get({
    path: { space_id: spaceId },
    throwOnError: true,
  });
  return data.space.disclaimer_ids ?? [];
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
