import type { Assignment, Exposure } from "./types";

/** Builds the exposure event for one assignment. */
export const createExposure = (assignment: Assignment): Exposure => ({
  type: "exposure",
  experiment: { ...assignment.experiment },
  variant: { name: assignment.variant.name, public_id: assignment.variant.public_id },
  visitorId: assignment.visitorId,
});
