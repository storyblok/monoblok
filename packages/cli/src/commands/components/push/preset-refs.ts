import { join } from "pathe";
import type { Component, Preset } from "../constants";
import { directories } from "../../../constants";
import { loadManifest, resolveCommandPath } from "../../../utils/filesystem";
import { toError } from "../../../utils";
import { isRecord } from "../../../utils/object";
import { getResponseStatus } from "../../../utils/error/error";
import { getSharedAsset } from "../../assets/actions";
import { makeGetAssetAPITransport } from "../../assets/streams";
import { loadAssetMap } from "../../assets/utils";
import { prefetchTargetStoriesByKeys } from "../../stories/actions";
import { normalizeFullSlug } from "../../stories/constants";
import { findCustomPluginNames } from "../../stories/content-fields";
import { resolveReferenceTargets } from "../../stories/find/actions";
import { contentRefMapper } from "../../stories/ref-mapper";
import { validateStoryAgainstSchemas } from "../../stories/validate-story";

/**
 * A map that records every key looked up with `get`. The reference mappers only
 * ever call `get`, so this captures every reference they visit.
 */
class TrackingMap<K, V> extends Map<K, V> {
  readonly lookups = new Set<K>();

  override get(key: K): V | undefined {
    if (key != null && key !== "") {
      this.lookups.add(key);
    }
    return super.get(key);
  }

  /** Keys looked up since the last `lookups.clear()` that have no mapping. */
  misses(): K[] {
    return [...this.lookups].filter((key) => !this.has(key));
  }
}

const isSpaceId = (value: string): boolean => /^\d+$/.test(value);

const loadOrWarn = async <T>(
  load: () => Promise<T>,
  fallback: T,
  manifestFile: string,
  warnings: string[],
): Promise<T> => {
  try {
    return await load();
  } catch (error) {
    warnings.push(
      `Couldn't read ${manifestFile}, so preset references are matched without it: ${toError(error).message}`,
    );
    return fallback;
  }
};

/**
 * Removes story mappings whose target isn't a story in the target space, e.g.
 * from a manifest written by a push to another space.
 */
const dropStaleStoryMappings = async (
  stories: TrackingMap<unknown, string | number>,
  space: string,
): Promise<void> => {
  const mapped = [...stories.lookups].flatMap((key) => {
    const target = stories.get(key);
    return target === undefined ? [] : [{ key, target }];
  });
  const uuids = mapped.flatMap(({ target }) => (typeof target === "string" ? [target] : []));
  const ids = mapped.flatMap(({ target }) => (typeof target === "number" ? [target] : []));
  const [byUuid, byId] = await Promise.all([
    resolveReferenceTargets({ spaceId: space, uuids }),
    // Option fields with `use_uuid` off hold numeric story ids.
    ids.length > 0
      ? prefetchTargetStoriesByKeys(space, { slugs: [], ids }).then((result) => result.byId)
      : new Map<number, { is_folder?: boolean }>(),
  ]);
  for (const { key, target } of mapped) {
    const story = typeof target === "string" ? byUuid.get(target) : byId.get(target);
    // Link and option fields can't select a folder, but `stories push` maps a story to a folder with the same slug.
    if (!story || story.is_folder) {
      stories.delete(key);
    }
  }
};

/**
 * Removes asset mappings whose target doesn't exist in the target space. A
 * mapping that couldn't be checked is removed too, and the first error returned.
 */
const dropStaleAssetMappings = async (
  assets: TrackingMap<number, { new: { id: number } }>,
  space: string,
): Promise<Error | undefined> => {
  const getAsset = makeGetAssetAPITransport({ spaceId: space });
  let failure: Error | undefined;
  for (const key of assets.lookups) {
    const mapped = assets.get(key);
    if (!mapped) {
      continue;
    }
    try {
      if (!(await getAsset(mapped.new.id))) {
        assets.delete(key);
      }
    } catch (error) {
      assets.delete(key);
      failure ??= toError(error);
    }
  }
  return failure;
};

/**
 * Returns the asset ids that belong to a shared asset library the target space
 * can access. They are valid in the target space, so they need no mapping. Also
 * returns the first lookup error; an id that couldn't be checked isn't shared.
 */
const findSharedAssetIds = async (
  ids: number[],
  space: string,
): Promise<{ shared: Set<number>; failure?: Error }> => {
  const shared = new Set<number>();
  let failure: Error | undefined;
  for (const id of ids) {
    try {
      const asset = await getSharedAsset(id, { spaceId: space });
      if (asset && !asset.deleted_at) {
        shared.add(id);
      }
    } catch (error) {
      // 403: the target space has no access to the library that holds the asset.
      if (getResponseStatus(error) !== 403) {
        failure ??= toError(error);
      }
    }
  }
  return { shared, failure };
};

/**
 * Finds the target space story for each source story uuid by matching `full_slug`.
 */
const matchStoriesBySlug = async (
  uuids: string[],
  { fromSpace, space }: { fromSpace: string; space: string },
): Promise<Map<string, string>> => {
  const sourceStories = await resolveReferenceTargets({ spaceId: fromSpace, uuids });
  const target = await prefetchTargetStoriesByKeys(space, {
    slugs: [...sourceStories.values()].map((story) => story.full_slug),
    ids: [],
  });

  const matches = new Map<string, string>();
  for (const [uuid, { full_slug, is_folder }] of sourceStories) {
    // A folder and its start page share a normalized slug.
    const match = target.bySlug
      .get(normalizeFullSlug(full_slug))
      ?.find((ref) => !!ref.is_folder === !!is_folder);
    if (match?.uuid) {
      matches.set(uuid, match.uuid);
    }
  }
  return matches;
};

/**
 * Replaces source space story and asset references in preset content with the
 * matching target space ones, in place. Uses the manifests written by
 * `stories push` and `assets push` where their targets exist in the target
 * space, then matches remaining stories by `full_slug`. Returns warnings for
 * references that stay unresolved.
 */
export const remapPresetReferences = async ({
  presets,
  components,
  space,
  fromSpace,
  basePath,
}: {
  presets: Preset[];
  /** All local components, as presets can nest bloks of components that aren't pushed. */
  components: Component[];
  space: string;
  fromSpace: string;
  basePath?: string;
}): Promise<string[]> => {
  if (fromSpace === space) {
    return [];
  }

  const warnings: string[] = [];
  const componentNames = new Map(components.map((c) => [c.id, c.name]));
  const presetName = (preset: Preset) =>
    `${componentNames.get(preset.component_id) ?? preset.component_id}:${preset.name}`;
  for (const preset of presets) {
    // Neither the mappers nor the editor can use content without a root component.
    if (
      isRecord(preset.preset) &&
      !preset.preset.component &&
      Object.keys(preset.preset).length > 0
    ) {
      warnings.push(
        `Preset "${presetName(preset)}" has no "component" at the top level of its content, so its story and asset references stay as they are. To fix them, add the component name as "component" to the preset's content, then run this command again.`,
      );
    }
  }

  const presetsWithContent = presets.filter((preset) => preset.preset?.component);
  if (presetsWithContent.length === 0) {
    return warnings;
  }

  const storiesManifestFile = join(
    resolveCommandPath(directories.stories, fromSpace, basePath),
    "manifest.jsonl",
  );
  const assetsManifestFile = join(
    resolveCommandPath(directories.assets, fromSpace, basePath),
    "manifest.jsonl",
  );
  const stories = new TrackingMap(
    await loadOrWarn(
      async () =>
        new Map<unknown, string | number>(
          (await loadManifest(storiesManifestFile)).map((e) => [e.old_id, e.new_id]),
        ),
      new Map(),
      storiesManifestFile,
      warnings,
    ),
  );
  const assets = new TrackingMap(
    await loadOrWarn(
      () => loadAssetMap(assetsManifestFile),
      new Map(),
      assetsManifestFile,
      warnings,
    ),
  );
  const maps = { stories, assets };
  const schemas = Object.fromEntries(components.map((c) => [c.name, c.schema]));

  // Dry pass: collect the references the presets hold. The mappers have no side effects.
  for (const preset of presetsWithContent) {
    try {
      contentRefMapper(preset.preset, { schemas, maps });
    } catch {
      // Reported by the mapping pass below.
    }
  }

  // An unchecked mapping can point to another space, so it's dropped like a stale one.
  try {
    await dropStaleStoryMappings(stories, space);
  } catch (error) {
    for (const key of stories.lookups) {
      stories.delete(key);
    }
    warnings.push(
      `Couldn't check the stories manifest against space ${space}, so preset story references are matched without it: ${toError(error).message}`,
    );
  }
  const assetCheckFailure = await dropStaleAssetMappings(assets, space);
  if (assetCheckFailure) {
    warnings.push(
      `Couldn't check some asset mappings against space ${space}, so those references keep their source IDs: ${assetCheckFailure.message}`,
    );
  }

  const unresolved = stories.misses().filter((key): key is string => typeof key === "string");
  // `--from` can name a local folder instead of a space, which has no stories to look up.
  if (unresolved.length > 0 && isSpaceId(fromSpace)) {
    try {
      const matches = await matchStoriesBySlug(unresolved, { fromSpace, space });
      for (const [sourceUuid, targetUuid] of matches) {
        stories.set(sourceUuid, targetUuid);
      }
    } catch (error) {
      warnings.push(
        `Couldn't match preset story references by full slug: ${toError(error).message}`,
      );
    }
  }

  const { shared: sharedAssetIds, failure: sharedCheckFailure } = await findSharedAssetIds(
    assets.misses(),
    space,
  );
  if (sharedCheckFailure) {
    warnings.push(
      `Couldn't check the shared asset libraries of space ${space}, so library assets may be reported as unmatched below: ${sharedCheckFailure.message}`,
    );
  }
  const source = isSpaceId(fromSpace) ? `space ${fromSpace}` : `"${fromSpace}"`;

  for (const preset of presetsWithContent) {
    const name = presetName(preset);
    stories.lookups.clear();
    assets.lookups.clear();
    try {
      preset.preset = contentRefMapper(preset.preset, { schemas, maps });
    } catch (error) {
      warnings.push(
        `Preset "${name}" couldn't be checked for story and asset references, so they stay as they are: ${toError(error).message}`,
      );
      continue;
    }
    const missingStories = stories.misses();
    const missingAssets = assets.misses().filter((id) => !sharedAssetIds.has(id));
    if (missingStories.length > 0 || missingAssets.length > 0) {
      const missing = [
        missingStories.length > 0 && `stories ${missingStories.join(", ")}`,
        missingAssets.length > 0 && `assets ${missingAssets.join(", ")}`,
      ]
        .filter(Boolean)
        .join(" and ");
      warnings.push(
        `Preset "${name}" references ${missing} from ${source}, which have no match in space ${space}, so they stay as they are. To fix them, push the stories and assets with "storyblok stories push" and "storyblok assets push", then run this command again.`,
      );
    }

    const { missingSchemas } = validateStoryAgainstSchemas({ content: preset.preset }, schemas);
    if (missingSchemas.size > 0) {
      warnings.push(
        `Preset "${name}" nests the components ${[...missingSchemas].join(", ")}, which aren't in the local component files, so references inside them stay as they are. To fix them, pull these components with "storyblok components pull", then run this command again.`,
      );
    }
    for (const pluginName of findCustomPluginNames(preset.preset, schemas)) {
      warnings.push(
        `Preset "${name}" uses the field plugin "${pluginName}", which may contain references that require manual updates.`,
      );
    }
  }

  return warnings;
};
