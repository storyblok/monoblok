import type { Assignment, Experiment, Exposure } from "./types";
import { createExposure } from "./create-exposure";

export interface ResolveRelatedExperimentsOptions {
  experiments: Experiment[];
  /**
   * UUIDs of the stories related to the page: `rels.map((rel) => rel.uuid)`.
   * Past the space's resolve limit (nested relations included), the API
   * returns no `rels`, only `rel_uuids`, and no related story can render as a
   * variant. With more direct relations than the limit and no nested path,
   * request the page with `resolve_level: 2` to get them all in `rels`.
   */
  uuids: readonly string[];
  /**
   * The visitor's assignments, such as the result of `assignVariant` for each
   * experiment. Experiments without one are skipped.
   */
  assignments: readonly Assignment[];
}

/**
 * The outcome of resolving a page's related stories for one visitor: which of
 * them to render as a variant, and what to report.
 */
export interface ResolvedRelatedExperiments {
  /**
   * Original story UUID → UUID of the variant story to render in its place.
   * Holds only the stories the visitor sees as a variant, so it is empty for
   * a control visitor and the page needs no second request. A page requested
   * with `experimentVariantsFor` already renders them; use only `exposures`.
   */
  variants: Map<string, string>;
  /** One exposure per experiment that decides a related story, control included. */
  exposures: Exposure[];
  /**
   * `variants` as `original_uuid:variant_uuid` pairs, the value of the
   * `resolve_experiment_variants` parameter of a single-story request. Empty
   * when `variants` is.
   */
  resolveExperimentVariants: string;
}

const relatedOriginals = (experiment: Experiment, related: ReadonlySet<string>): string[] =>
  experiment.variants.flatMap((variant) =>
    variant.story_mappings.flatMap(({ original_uuid: originalUuid }) =>
      originalUuid != null && related.has(originalUuid) ? [originalUuid] : [],
    ),
  );

/** UUIDs of every original story that one of the experiments maps. */
export const mappedStoryUuids = (experiments: readonly Experiment[]): string[] =>
  experiments.flatMap((experiment) =>
    experiment.variants.flatMap((variant) =>
      variant.story_mappings.flatMap(({ original_uuid: originalUuid }) =>
        originalUuid == null ? [] : [originalUuid],
      ),
    ),
  );

/**
 * Applies the visitor's `assignments` to every running experiment on one of
 * the related stories `uuids` and maps each story to the variant story to
 * render. Pure, no I/O: fetch the page again with `resolveExperimentVariants`
 * as `resolve_experiment_variants`, and the API returns each story in
 * `variants` with its variant's content.
 *
 * With a second request, only the original's relations are resolved: a story
 * that only a variant's content relates to renders as the original and gets no
 * exposure. `experimentVariantsFor` has no such gap.
 *
 * A story in more than one running experiment belongs to the first experiment
 * that maps it, as `findExperimentBySlug` and the factory's `resolveExperiment`
 * do for a page. A later experiment is skipped, without an exposure, when every
 * related story it maps is taken. When only some are taken, it is exposed and
 * renders only the free ones.
 */
export function resolveRelatedExperiments({
  experiments,
  uuids,
  assignments,
}: ResolveRelatedExperimentsOptions): ResolvedRelatedExperiments {
  const related = new Set(uuids);
  const variants = new Map<string, string>();
  const exposures: Exposure[] = [];
  // Stories an earlier experiment already decided, as control or variant.
  const claimed = new Set<string>();

  for (const experiment of experiments) {
    const originals = relatedOriginals(experiment, related);
    if (originals.every((uuid) => claimed.has(uuid))) {
      continue;
    }
    const assignment = assignments.find((candidate) => candidate.experiment.id === experiment.id);
    const variant =
      assignment &&
      experiment.variants.find((candidate) => candidate.public_id === assignment.variant.public_id);
    if (!assignment || !variant) {
      continue;
    }
    exposures.push(createExposure({ ...assignment, experiment, variant }));

    // A control variant may map a story to itself; it renders the original.
    const storyMappings = variant.is_control ? [] : variant.story_mappings;
    for (const { original_uuid: originalUuid, variant_uuid: variantUuid } of storyMappings) {
      if (
        originalUuid != null &&
        variantUuid != null &&
        related.has(originalUuid) &&
        !claimed.has(originalUuid)
      ) {
        variants.set(originalUuid, variantUuid);
      }
    }
    originals.forEach((uuid) => claimed.add(uuid));
  }

  // Sorted, so the same pairs always make the same URL and cache key.
  const resolveExperimentVariants = [...variants]
    .map(([originalUuid, variantUuid]) => `${originalUuid}:${variantUuid}`)
    .sort()
    .join(",");
  return { variants, exposures, resolveExperimentVariants };
}
