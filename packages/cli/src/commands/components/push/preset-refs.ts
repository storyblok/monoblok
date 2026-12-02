import { join } from "pathe";
import type { Component, Preset } from "../constants";
import { directories } from "../../../constants";
import { chunk } from "../../../utils/array";
import { loadManifest, resolveCommandPath } from "../../../utils/filesystem";
import { toError } from "../../../utils";
import { loadAssetMap } from "../../assets/utils";
import { fetchStories, prefetchTargetStoriesByKeys } from "../../stories/actions";
import { normalizeFullSlug } from "../../stories/constants";
import { contentRefMapper } from "../../stories/ref-mapper";

const SOURCE_LOOKUP_CHUNK_SIZE = 100;

/** A story map that records the references it could not resolve. */
class TrackingStoryMap extends Map<unknown, string | number> {
  readonly misses = new Set<unknown>();

  override get(key: unknown): string | number | undefined {
    const value = super.get(key);
    if (value === undefined && key) {
      this.misses.add(key);
    }
    return value;
  }
}

/**
 * Finds the target space story for each source story uuid by matching `full_slug`.
 */
const matchStoriesBySlug = async (
  uuids: string[],
  { fromSpace, space }: { fromSpace: string; space: string },
): Promise<Map<string, string>> => {
  const sourceStories = new Map<string, { fullSlug: string; isFolder: boolean }>();
  for (const batch of chunk(uuids, SOURCE_LOOKUP_CHUNK_SIZE)) {
    const result = await fetchStories(fromSpace, {
      by_uuids: batch.join(","),
      per_page: SOURCE_LOOKUP_CHUNK_SIZE,
    });
    for (const story of result?.stories ?? []) {
      if (story.uuid && story.full_slug) {
        sourceStories.set(story.uuid, { fullSlug: story.full_slug, isFolder: !!story.is_folder });
      }
    }
  }

  const target = await prefetchTargetStoriesByKeys(space, {
    slugs: [...sourceStories.values()].map((s) => s.fullSlug),
    ids: [],
  });

  const matches = new Map<string, string>();
  for (const [uuid, { fullSlug, isFolder }] of sourceStories) {
    // A folder and its start page share a normalized slug.
    const match = target.bySlug
      .get(normalizeFullSlug(fullSlug))
      ?.find((ref) => !!ref.is_folder === isFolder);
    if (match?.uuid) {
      matches.set(uuid, match.uuid);
    }
  }
  return matches;
};

/**
 * Replaces source space story and asset references in preset content with the
 * matching target space ones, in place. Uses the manifests written by
 * `stories push` and `assets push`, then matches remaining stories by
 * `full_slug`. Returns a warning for every preset that still references a
 * story missing in the target space.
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

  const storiesManifest = await loadManifest(
    join(resolveCommandPath(directories.stories, fromSpace, basePath), "manifest.jsonl"),
  );
  const stories = new TrackingStoryMap(storiesManifest.map((e) => [e.old_id, e.new_id]));
  const maps = {
    stories,
    assets: await loadAssetMap(
      join(resolveCommandPath(directories.assets, fromSpace, basePath), "manifest.jsonl"),
    ),
  };
  const schemas = Object.fromEntries(components.map((c) => [c.name, c.schema]));
  const componentNames = new Map(components.map((c) => [c.id, c.name]));
  const warnings: string[] = [];

  // Dry pass: collect the story references the manifest can't resolve.
  for (const preset of presetsWithContent) {
    try {
      contentRefMapper(preset.preset, { schemas, maps });
    } catch {
      // Reported by the mapping pass below.
    }
  }

  const unresolved = [...stories.misses].filter((key): key is string => typeof key === "string");
  if (unresolved.length > 0) {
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
    stories.misses.clear();
    try {
      preset.preset = contentRefMapper(preset.preset, { schemas, maps });
    } catch (error) {
      warnings.push(
        `Preset "${presetName}" was pushed without updating its references: ${toError(error).message}`,
      );
      continue;
    }
    if (stories.misses.size > 0) {
      warnings.push(
        `Preset "${presetName}" references stories that don't exist in space ${space}: ${[...stories.misses].join(", ")}. Push the stories with "storyblok stories push --from ${fromSpace} --space ${space}" first, or update the preset in the target space.`,
      );
    }
  }

  return warnings;
};
