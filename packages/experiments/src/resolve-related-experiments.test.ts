import type { Assignment, Experiment } from "./types";
import { describe, expect, it } from "vitest";
import { ctaExperiment, homepageExperiment } from "./fixtures";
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

  it("keeps a story original for a control assignment that maps it to itself", () => {
    const homeUuid = "00000000-0000-4000-8000-000000000001";

    const result = resolveRelatedExperiments({
      experiments: [homepageExperiment],
      uuids: [homeUuid],
      assignments: [assignTo(homepageExperiment, "var_control")],
    });

    expect(result.variants).toEqual(new Map());
    expect(result.resolveExperimentVariants).toBe("");
    expect(result.exposures.map((exposure) => exposure.variant.public_id)).toEqual(["var_control"]);
  });

  it("takes the experiment and variant from the config, not a stored assignment", () => {
    const stored: Assignment = {
      ...assignTo(ctaExperiment, "var_cta_urgent"),
      experiment: { id: 789, name: "old_name" },
      variant: { ...ctaExperiment.variants[1], name: "old_urgent", story_mappings: [] },
    };

    const result = resolveRelatedExperiments({
      experiments: [ctaExperiment],
      uuids: ["uuid-cta"],
      assignments: [stored],
    });

    expect(result.variants).toEqual(new Map([["uuid-cta", "uuid-cta-urgent"]]));
    expect(result.exposures[0]).toMatchObject({
      experiment: { id: 789, name: "cta_copy" },
      variant: { name: "urgent", public_id: "var_cta_urgent" },
    });
  });

  it("skips an assignment to a variant the experiment no longer has", () => {
    const removed: Assignment = {
      ...assignTo(ctaExperiment, "var_cta_urgent"),
      variant: { ...ctaExperiment.variants[1], public_id: "var_removed" },
    };

    const result = resolveRelatedExperiments({
      experiments: [ctaExperiment],
      uuids: ["uuid-cta"],
      assignments: [removed],
    });

    expect(result).toEqual({ variants: new Map(), exposures: [], resolveExperimentVariants: "" });
  });

  it("lists the pairs in the same order whatever the experiments' order", () => {
    const footer: Experiment = {
      ...ctaExperiment,
      id: 791,
      name: "footer_copy",
      variants: [
        ctaExperiment.variants[0],
        {
          ...ctaExperiment.variants[1],
          public_id: "var_footer_bold",
          story_mappings: [
            {
              ...ctaExperiment.variants[1].story_mappings[0],
              original_uuid: "uuid-a-footer",
              variant_uuid: "uuid-a-footer-bold",
            },
          ],
        },
      ],
    };
    const resolveIn = (experiments: Experiment[]) =>
      resolveRelatedExperiments({
        experiments,
        uuids: ["uuid-cta", "uuid-a-footer"],
        assignments: [
          assignTo(ctaExperiment, "var_cta_urgent"),
          assignTo(footer, "var_footer_bold"),
        ],
      }).resolveExperimentVariants;

    expect(resolveIn([ctaExperiment, footer])).toBe(
      "uuid-a-footer:uuid-a-footer-bold,uuid-cta:uuid-cta-urgent",
    );
    expect(resolveIn([footer, ctaExperiment])).toBe(resolveIn([ctaExperiment, footer]));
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

  describe("a story in two experiments", () => {
    const second: Experiment = {
      ...ctaExperiment,
      id: 790,
      name: "cta_copy_2",
      variants: [
        { ...ctaExperiment.variants[0], public_id: "var_cta_2_control" },
        {
          ...ctaExperiment.variants[1],
          public_id: "var_cta_calm",
          story_mappings: [
            { ...ctaExperiment.variants[1].story_mappings[0], variant_uuid: "uuid-cta-calm" },
          ],
        },
      ],
    };
    const resolveBoth = (assignments: Assignment[]) =>
      resolveRelatedExperiments({
        experiments: [ctaExperiment, second],
        uuids: ["uuid-cta"],
        assignments,
      });

    it("maps it to the first experiment's variant and exposes only that experiment", () => {
      const result = resolveBoth([
        assignTo(ctaExperiment, "var_cta_urgent"),
        assignTo(second, "var_cta_calm"),
      ]);

      expect(result.variants).toEqual(new Map([["uuid-cta", "uuid-cta-urgent"]]));
      expect(result.exposures.map((exposure) => exposure.variant.public_id)).toEqual([
        "var_cta_urgent",
      ]);
    });

    it("keeps it original for the first experiment's control and exposes only that control", () => {
      const result = resolveBoth([
        assignTo(ctaExperiment, "var_cta_control"),
        assignTo(second, "var_cta_calm"),
      ]);

      expect(result.variants).toEqual(new Map());
      expect(result.exposures.map((exposure) => exposure.variant.public_id)).toEqual([
        "var_cta_control",
      ]);
    });

    it("leaves it to the first experiment when the second also maps another story", () => {
      const footerMapping = {
        original_story_id: 7,
        original_uuid: "uuid-footer",
        original_slug: "footer",
        variant_story_id: 8,
        variant_uuid: "uuid-footer-calm",
        variant_slug: "blocks/footer-cta_copy_2-calm",
      };
      const secondWithFooter: Experiment = {
        ...second,
        variants: [
          second.variants[0],
          {
            ...second.variants[1],
            story_mappings: [...second.variants[1].story_mappings, footerMapping],
          },
        ],
      };

      const result = resolveRelatedExperiments({
        experiments: [ctaExperiment, secondWithFooter],
        uuids: ["uuid-cta", "uuid-footer"],
        assignments: [
          assignTo(ctaExperiment, "var_cta_control"),
          assignTo(secondWithFooter, "var_cta_calm"),
        ],
      });

      expect(result.variants).toEqual(new Map([["uuid-footer", "uuid-footer-calm"]]));
    });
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
