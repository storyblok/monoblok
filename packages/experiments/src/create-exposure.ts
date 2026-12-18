import type { Assignment, Exposure } from "./types";

/** Builds the exposure event for one assignment. */
export const createExposure = (assignment: Assignment): Exposure => ({
  type: "exposure",
  experiment: { id: assignment.experiment.id, name: assignment.experiment.name },
  variant: { name: assignment.variant.name, public_id: assignment.variant.public_id },
  visitorId: assignment.visitorId,
});
