import { join } from "pathe";
import type { Component, Preset } from "../constants";
import { directories } from "../../../constants";
import { loadManifest, resolveCommandPath } from "../../../utils/filesystem";
import { toError } from "../../../utils";
import { makeGetAssetAPITransport } from "../../assets/streams";
import { loadAssetMap } from "../../assets/utils";
import { prefetchTargetStoriesByKeys } from "../../stories/actions";
import { normalizeFullSlug } from "../../stories/constants";
import { resolveReferenceTargets } from "../../stories/find/actions";
import { contentRefMapper } from "../../stories/ref-mapper";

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
 * Removes mappings that point to stories or assets that don't exist in the
 * target space, e.g. from a manifest written by a push to another space.
 */
const dropStaleMappings = async (
  stories: TrackingMap<unknown, string | number>,
  assets: TrackingMap<number, { new: { id: number } }>,
  space: string,
): Promise<void> => {
  const mappedStoryUuids = [...stories.lookups]
    .map((key) => [key, stories.get(key)] as const)
    // shortcut: numeric story ids (option fields with `use_uuid` off) aren't verified; verify them via `by_ids` if they turn up in presets.
    .filter((entry): entry is readonly [unknown, string] => typeof entry[1] === "string");
  if (mappedStoryUuids.length > 0) {
    const existing = await resolveReferenceTargets({
      spaceId: space,
      uuids: new Set(mappedStoryUuids.map(([, uuid]) => uuid)),
    });
    for (const [key, uuid] of mappedStoryUuids) {
      if (!existing.has(uuid)) {
        stories.delete(key);
      }
    }
  }

  const getAsset = makeGetAssetAPITransport({ spaceId: space });
  for (const key of assets.lookups) {
    const mapped = assets.get(key);
    if (mapped && !(await getAsset(mapped.new.id))) {
      assets.delete(key);
    }
  }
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
  const presetsWithContent = presets.filter((preset) => preset.preset?.component);
  if (fromSpace === space || presetsWithContent.length === 0) {
    return [];
  }

  const warnings: string[] = [];
  const storiesManifestFile = join(
    resolveCommandPath(directories.stories, fromSpace, basePath),
    "manifest.jsonl",
  );
  const assetsManifestFile = join(
    resolveCommandPath(directories.assets, fromSpace, basePath),
    "manifest.jsonl",
  );
  const storiesManifest = await loadOrWarn(
    () => loadManifest(storiesManifestFile),
    [],
    storiesManifestFile,
    warnings,
  );
  const stories = new TrackingMap<unknown, string | number>(
    storiesManifest.map((e) => [e.old_id, e.new_id]),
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
  const componentNames = new Map(components.map((c) => [c.id, c.name]));

  // Dry pass: collect the references the presets hold. The mappers have no side effects.
  for (const preset of presetsWithContent) {
    try {
      contentRefMapper(preset.preset, { schemas, maps });
    } catch {
      // Reported by the mapping pass below.
    }
  }

  try {
    await dropStaleMappings(stories, assets, space);
  } catch (error) {
    warnings.push(
      `Couldn't check the manifests against space ${space}, so they are used as they are: ${toError(error).message}`,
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

  for (const preset of presetsWithContent) {
    const presetName = `${componentNames.get(preset.component_id) ?? preset.component_id}:${preset.name}`;
    stories.lookups.clear();
    assets.lookups.clear();
    try {
      preset.preset = contentRefMapper(preset.preset, { schemas, maps });
    } catch (error) {
      warnings.push(
        `Preset "${presetName}" couldn't be checked for story and asset references, so they stay as they are: ${toError(error).message}`,
      );
      continue;
    }
    const missingStories = stories.misses();
    const missingAssets = assets.misses();
    if (missingStories.length > 0 || missingAssets.length > 0) {
      const missing = [
        missingStories.length > 0 && `stories ${missingStories.join(", ")}`,
        missingAssets.length > 0 && `assets ${missingAssets.join(", ")}`,
      ]
        .filter(Boolean)
        .join(" and ");
      warnings.push(
        `Preset "${presetName}" references ${missing} from space ${fromSpace}, which have no match in space ${space}, so they stay as they are. To fix them, push the stories and assets with "storyblok stories push" and "storyblok assets push", then run this command again.`,
      );
    }
  }

  return warnings;
};
