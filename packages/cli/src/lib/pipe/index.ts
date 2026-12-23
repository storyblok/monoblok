/**
 * The pipe: how one CLI command's results reach the next one.
 *
 * JSONL on stdout, the line contract a consumer can rely on, and the
 * staged-run instrumentation that goes with a streaming command. All of it is
 * about the pipe rather than about what is being piped, so a second command
 * joining it reuses this instead of growing its own copy.
 */
export {
  isSidecarKey,
  REQUIRED_STORY_LINE_FIELDS,
  SECRET_CHANGED,
  SIDECAR_PREFIX,
} from "./contract";
export type { Diff, PendingStep, ResourceLine, ResultLine, StoryLine } from "./contract";
export { MalformedInputError, readRecords, streamRecords } from "./input";
export type { InputItem, InputRecord, MalformedItem } from "./input";
export {
  createCollectingSink,
  createJsonlOutput,
  createResultOutput,
  createTableOutput,
  deliberateStop,
  DownstreamClosedError,
  isDeliberateStop,
  isDownstreamClosed,
  isLimitReached,
  LimitReachedError,
  parseLimit,
} from "./output";
export type { LineWriter, MachineOutput } from "./output";
export { createPhaseTracker, formatDuration, toPhaseSummary } from "./phases";
export type { Phase, PhaseCounts, PhaseDefinition, PhaseTracker } from "./phases";
