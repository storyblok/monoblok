import type { Assignment, Experiment } from "./types";
import { describe, expect, it } from "vitest";
import { ctaExperiment } from "./fixtures";
import { resolveRelatedExperiments } from "./resolve-related-experiments";

const VISITOR_ID = "visitor-1";

const assignTo = (experiment: Experiment, publicId: string): Assignment => {
  const variant = experiment.variants.find((candidate) => candidate.public_id === publicId);
  if (!variant) {
    throw new Error(`${experiment.name} has no variant ${publicId}`);
  }
  return {
    experiment: { id: experiment.id, name: experiment.name },
    experimentId: experiment.id,
    visitorId: VISITOR_ID,
    variant,
  };
};

describe("resolveRelatedExperiments", () => {
  it("maps a related story to the variant the visitor is assigned to", () => {
    const result = resolveRelatedExperiments({
      experiments: [ctaExperiment],
      uuids: ["uuid-cta"],
      assignments: [assignTo(ctaExperiment, "var_cta_urgent")],
    });

    expect(result).toEqual({
      variants: new Map([["uuid-cta", "uuid-cta-urgent"]]),
      exposures: [
        {
          type: "exposure",
          experiment: { id: 789, name: "cta_copy" },
          variant: { name: "urgent", public_id: "var_cta_urgent" },
          visitorId: VISITOR_ID,
        },
      ],
      resolveExperimentVariants: "uuid-cta:uuid-cta-urgent",
    });
  });

  it("skips an experiment the visitor has no assignment for", () => {
    const result = resolveRelatedExperiments({
      experiments: [ctaExperiment],
      uuids: ["uuid-cta"],
      assignments: [],
    });

    expect(result).toEqual({ variants: new Map(), exposures: [], resolveExperimentVariants: "" });
  });

  it("skips mappings without UUIDs, as returned by APIs that predate them", () => {
    const withoutUuids: Experiment = {
      ...ctaExperiment,
      variants: ctaExperiment.variants.map((variant) => ({
        ...variant,
        story_mappings: variant.story_mappings.map((mapping) => ({
          ...mapping,
          original_uuid: null,
          variant_uuid: null,
        })),
      })),
    };

    const result = resolveRelatedExperiments({
      experiments: [withoutUuids],
      uuids: ["uuid-cta"],
      assignments: [assignTo(withoutUuids, "var_cta_urgent")],
    });

    expect(result).toEqual({ variants: new Map(), exposures: [], resolveExperimentVariants: "" });
  });

  it("renders the first experiment's variant for a story in two experiments, exposing both", () => {
    const second: Experiment = {
      ...ctaExperiment,
      id: 790,
      name: "cta_copy_2",
      variants: [
        ctaExperiment.variants[0],
        {
          ...ctaExperiment.variants[1],
          public_id: "var_cta_calm",
          story_mappings: [
            { ...ctaExperiment.variants[1].story_mappings[0], variant_uuid: "uuid-cta-calm" },
          ],
        },
      ],
    };

    const result = resolveRelatedExperiments({
      experiments: [ctaExperiment, second],
      uuids: ["uuid-cta"],
      assignments: [assignTo(ctaExperiment, "var_cta_urgent"), assignTo(second, "var_cta_calm")],
    });

    expect(result.variants).toEqual(new Map([["uuid-cta", "uuid-cta-urgent"]]));
    expect(result.exposures.map((exposure) => exposure.experiment.id)).toEqual([789, 790]);
  });

  it("maps only the related stories of a variant that maps several", () => {
    const twoStories: Experiment = {
      ...ctaExperiment,
      variants: [
        ctaExperiment.variants[0],
        {
          ...ctaExperiment.variants[1],
          story_mappings: [
            ...ctaExperiment.variants[1].story_mappings,
            {
              original_story_id: 7,
              original_uuid: "uuid-footer",
              original_slug: "footer",
              variant_story_id: 8,
              variant_uuid: "uuid-footer-urgent",
              variant_slug: "blocks/footer-cta_copy-urgent",
            },
          ],
        },
      ],
    };

    const result = resolveRelatedExperiments({
      experiments: [twoStories],
      uuids: ["uuid-footer"],
      assignments: [assignTo(twoStories, "var_cta_urgent")],
    });

    expect(result.resolveExperimentVariants).toBe("uuid-footer:uuid-footer-urgent");
  });
});
