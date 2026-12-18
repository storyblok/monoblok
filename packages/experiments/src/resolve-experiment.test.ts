import type { Experiment } from "./types";
import { describe, expect, it } from "vitest";
import { assignmentFor, homepageExperiment, nestedHomepageExperiment } from "./fixtures";
import { resolveExperiment } from "./resolve-experiment";

const controlAssignment = assignmentFor(homepageExperiment, 0);
const variantAssignment = assignmentFor(homepageExperiment, 1);

describe("resolveExperiment", () => {
  it("renders the original slug for control, with an exposure", () => {
    const result = resolveExperiment({
      experiments: [homepageExperiment],
      slug: "home",
      assignment: controlAssignment,
    });
    expect(result.slug).toBe("home");
    expect(result.variant?.public_id).toBe("var_control");
    expect(result.exposure).toEqual({
      type: "exposure",
      experiment: { id: 123, name: "homepage_hero" },
      variant: { name: "control", public_id: "var_control" },
      visitorId: "visitor-1",
    });
  });

  it("carries the assignment visitorId onto the exposure", () => {
    const result = resolveExperiment({
      experiments: [homepageExperiment],
      slug: "home",
      assignment: { ...variantAssignment, visitorId: "visitor-99" },
    });
    expect(result.exposure?.visitorId).toBe("visitor-99");
  });

  it("names the experiment and variant on the exposure as the config does", () => {
    const storedAssignment = {
      ...variantAssignment,
      experiment: { id: 123, name: "old_name", source: "cookie" },
      variant: { ...variantAssignment.variant, name: "old_variant_name" },
    };

    const result = resolveExperiment({
      experiments: [homepageExperiment],
      slug: "home",
      assignment: storedAssignment,
    });

    expect(result.exposure?.experiment).toEqual({ id: 123, name: "homepage_hero" });
    expect(result.exposure?.variant.name).toBe(variantAssignment.variant.name);
  });

  it("renders the mapped variant slug for a non-control variant", () => {
    const result = resolveExperiment({
      experiments: [homepageExperiment],
      slug: "home",
      assignment: variantAssignment,
    });
    expect(result.slug).toBe("home-b");
    expect(result.variant?.public_id).toBe("var_b");
    expect(result.exposure?.variant.public_id).toBe("var_b");
  });

  it("passes through an unmatched slug with no exposure", () => {
    const result = resolveExperiment({
      experiments: [homepageExperiment],
      slug: "about",
      assignment: variantAssignment,
    });
    expect(result.slug).toBe("about");
    expect(result.variant).toBeUndefined();
    expect(result.exposure).toBeUndefined();
  });

  it("passes through when the assignment is missing", () => {
    const result = resolveExperiment({ experiments: [homepageExperiment], slug: "home" });
    expect(result.slug).toBe("home");
    expect(result.exposure).toBeUndefined();
  });

  it("passes through when the assignment is for a different experiment", () => {
    const result = resolveExperiment({
      experiments: [homepageExperiment],
      slug: "home",
      assignment: {
        ...variantAssignment,
        experiment: { id: 999, name: "other" },
        experimentId: 999,
      },
    });
    expect(result.slug).toBe("home");
    expect(result.exposure).toBeUndefined();
  });

  it("resolves a folder-nested story by its full slug to the variant's full slug", () => {
    const result = resolveExperiment({
      experiments: [nestedHomepageExperiment],
      slug: "campaigns/summer/home",
      assignment: assignmentFor(nestedHomepageExperiment, 1),
    });
    expect(result.slug).toBe("campaigns/summer/home-b");
    expect(result.exposure?.variant.public_id).toBe("var_b");
  });

  it("resolves a folder-nested story to its own full slug for the control variant", () => {
    const result = resolveExperiment({
      experiments: [nestedHomepageExperiment],
      slug: "campaigns/summer/home",
      assignment: assignmentFor(nestedHomepageExperiment, 0),
    });
    expect(result.slug).toBe("campaigns/summer/home");
    expect(result.exposure?.variant.public_id).toBe("var_control");
  });

  it("passes through a folder-nested story's own slug without exposure", () => {
    const result = resolveExperiment({
      experiments: [nestedHomepageExperiment],
      slug: "home",
      assignment: assignmentFor(nestedHomepageExperiment, 1),
    });
    expect(result).toEqual({ slug: "home" });
  });

  it("resolves the assigned experiment when two running experiments share the same slug", () => {
    // A story can belong to more than one running experiment (the backend enforces
    // no cross-experiment exclusivity), so both experiments map `original_slug: home`.
    // The assignment is for the second one; selecting by slug-first would pick the
    // first and drop the assignment.
    const first = homepageExperiment;
    const second: Experiment = {
      ...homepageExperiment,
      id: 456,
      name: "homepage_hero_2",
      variants: [
        homepageExperiment.variants[0],
        {
          ...homepageExperiment.variants[1],
          public_id: "var_b2",
          story_mappings: [
            {
              original_story_id: 1,
              original_uuid: "00000000-0000-4000-8000-000000000001",
              original_slug: "home",
              variant_story_id: 3,
              variant_uuid: "00000000-0000-4000-8000-000000000003",
              variant_slug: "home-c",
            },
          ],
        },
      ],
    };
    const result = resolveExperiment({
      experiments: [first, second],
      slug: "home",
      assignment: assignmentFor(second, 1),
    });
    expect(result.slug).toBe("home-c");
    expect(result.variant?.public_id).toBe("var_b2");
    expect(result.exposure?.experiment.id).toBe(456);
  });

  it("falls back to the original slug when the variant mapping has a null variant_slug", () => {
    const nullSlug: Experiment = {
      ...homepageExperiment,
      variants: [
        homepageExperiment.variants[0],
        {
          ...homepageExperiment.variants[1],
          story_mappings: [
            {
              original_story_id: 1,
              original_uuid: "00000000-0000-4000-8000-000000000001",
              original_slug: "home",
              variant_story_id: null,
              variant_uuid: null,
              variant_slug: null,
            },
          ],
        },
      ],
    };
    const result = resolveExperiment({
      experiments: [nullSlug],
      slug: "home",
      assignment: assignmentFor(nullSlug, 1),
    });
    expect(result.slug).toBe("home");
    expect(result.variant?.public_id).toBe("var_b");
  });
});
