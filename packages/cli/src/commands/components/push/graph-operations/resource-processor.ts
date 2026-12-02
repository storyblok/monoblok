import type {
  DependencyGraph,
  NodeProcessingResult,
  NodeType,
  ProcessingLevel,
  PushResults,
} from "./types";
import { ComponentNode, determineProcessingOrder } from "./dependency-graph";
import { pushComponent } from "../actions";
import type { ComponentCreate } from "../../../../types";
import { getActiveConfig } from "../../../../lib/config";
import { getUI } from "../../../../lib/ui";
import type { ProgressBar } from "../../../../lib/ui";
import { getLogger } from "../../../../lib/logger/logger";
import { isFatalCredentialError } from "../../../../utils/error/api-error";

function findCredentialFailure(results: PushResults): unknown {
  return results.failed.map(({ error }) => error).find(isFatalCredentialError);
}

// =============================================================================
// RESOURCE PROCESSING
// =============================================================================

/**
 * Processes all resources with 2-pass per level approach.
 * Uses separate progress bars per resource type and structured logging for per-item detail.
 */
export async function processAllResources(
  graph: DependencyGraph,
  space: string,

  backpressure: number = getActiveConfig().api.rateLimit,
): Promise<PushResults> {
  const ui = getUI();
  const logger = getLogger();
  const levels = determineProcessingOrder(graph);
  const results: PushResults = { successful: [], failed: [] };

  // Count resources by type across all levels
  const countByType = new Map<NodeType, number>();
  for (const level of levels) {
    for (const nodeId of level.nodes) {
      const node = graph.nodes.get(nodeId);
      if (node) {
        countByType.set(node.type, (countByType.get(node.type) ?? 0) + 1);
      }
    }
  }

  logger.info("Processing order determined", {
    levels: levels.length,
    totalResources: Array.from(countByType.values()).reduce((a, b) => a + b, 0),
    cyclic: levels.filter((l) => l.isCyclic).length,
  });

  // Create one progress bar per resource type, in display order (pad titles for alignment)
  const typeOrder: NodeType[] = ["tag", "group", "component", "preset"];
  const typeLabels: Record<NodeType, string> = {
    tag: "Tags",
    group: "Groups",
    component: "Components",
    preset: "Presets",
  };
  const pad = Math.max(...Object.values(typeLabels).map((l) => l.length));
  const bars = new Map<NodeType, ProgressBar>();

  for (const type of typeOrder) {
    const count = countByType.get(type);
    if (count && count > 0) {
      const bar = ui.createProgressBar({ title: typeLabels[type].padEnd(pad) });
      bar.setTotal(count);
      bars.set(type, bar);
    }
  }

  try {
    for (const level of levels) {
      if (level.isCyclic) {
        const cyclicResults = await processCyclicLevel(level, graph, space, backpressure, bars);
        mergeResults(results, cyclicResults);
      } else {
        const levelResults = await processLevel(level.nodes, graph, space, backpressure, bars);
        mergeResults(results, levelResults);
      }
      const credentialFailure = findCredentialFailure(results);
      if (credentialFailure) {
        throw credentialFailure;
      }
    }
    const linkResults = await linkPendingPresets(graph, space);
    const unlinkedNames = new Set(linkResults.failed.map(({ name }) => name));
    results.successful = results.successful.filter((name) => !unlinkedNames.has(name));
    mergeResults(results, linkResults);
  } finally {
    for (const bar of bars.values()) {
      bar.stop();
    }
    ui.stopAllProgressBars();
  }

  for (const node of graph.nodes.values()) {
    if (node instanceof ComponentNode) {
      node.warnings.forEach((warning) => ui.warn(warning));
    }
  }

  return results;
}

async function linkPendingPresets(graph: DependencyGraph, space: string): Promise<PushResults> {
  const logger = getLogger();
  const results: PushResults = { successful: [], failed: [] };

  for (const node of graph.nodes.values()) {
    if (!(node instanceof ComponentNode)) {
      continue;
    }
    try {
      await node.linkPendingPreset(space, graph);
    } catch (error) {
      logger.error(`Failed to link default preset: ${node.getName()}`, {
        error: error as Error,
      });
      results.failed.push({ name: node.getName(), error });
    }
  }

  return results;
}

/**
 * Processes a cyclic level with circular dependency handling.
 * Creates stub components for missing components in the cycle, then processes normally.
 */
async function processCyclicLevel(
  level: ProcessingLevel,
  graph: DependencyGraph,
  space: string,
  backpressure: number,
  bars: Map<NodeType, ProgressBar>,
): Promise<PushResults> {
  const logger = getLogger();
  logger.warn(
    `Detected circular dependencies: ${level.nodes.map((id) => id.replace("component:", "")).join(", ")}`,
  );

  // STEP 1: Create stub components for any missing components in the cycle
  await createStubComponents(level.nodes, graph, space);

  // STEP 2: Process the cyclic level normally (references can now resolve)
  return await processLevel(level.nodes, graph, space, backpressure, bars);
}

/**
 * Creates stub components for missing components in circular dependencies.
 */
async function createStubComponents(
  nodeIds: string[],
  graph: DependencyGraph,
  space: string,
): Promise<void> {
  const missingComponents: string[] = [];

  for (const nodeId of nodeIds) {
    const node = graph.nodes.get(nodeId);
    if (node && node.type === "component" && !node.targetData) {
      missingComponents.push(node.name);
    }
  }

  if (missingComponents.length === 0) {
    return; // No missing components to create stubs for
  }

  const logger = getLogger();
  logger.info(
    `Creating stub components for circular dependencies: ${missingComponents.join(", ")}`,
  );

  // Create minimal stub components
  for (const nodeId of nodeIds) {
    const node = graph.nodes.get(nodeId);
    if (node && node.type === "component" && !node.targetData) {
      try {
        const stubComponent = createMinimalStubComponent(node.name);
        const result = await pushComponent(space, stubComponent);

        if (result) {
          // Update the node's target data so future references can resolve
          node.updateTargetData(result);
          logger.info(`Created stub component: ${node.name}`);
        }
      } catch (error) {
        logger.error(`Failed to create stub component ${node.name}`, { error: error as Error });
        throw error;
      }
    }
  }
}

/**
 * Creates a minimal stub component with only required fields.
 */
function createMinimalStubComponent(name: string): ComponentCreate {
  return {
    name,
    display_name: name,
    schema: {}, // Minimal empty schema
  };
}

/**
 * Processes a single level of nodes using 2-pass approach:
 * Pass 1: Resolve references (dependencies from previous levels exist)
 * Pass 2: Process all resources with resolved references
 */
async function processLevel(
  level: string[],
  graph: DependencyGraph,
  space: string,
  backpressure: number,
  bars: Map<NodeType, ProgressBar>,
): Promise<PushResults> {
  const logger = getLogger();

  // PASS 1: Resolve references for this level (now that dependencies from previous levels exist)
  for (const nodeId of level) {
    const node = graph.nodes.get(nodeId)!;
    node.resolveReferences(graph);
    logger.info(`Resolved references: ${node.getName()}`, { type: node.type });
  }

  // PASS 2: Process all nodes in this level with resolved references
  const semaphore: Array<Promise<NodeProcessingResult> | null> = Array.from(
    { length: backpressure },
    () => null,
  );
  const promises: Promise<NodeProcessingResult>[] = [];

  let credentialFailed = false;
  for (let i = 0; i < level.length; i++) {
    const nodeId = level[i];

    // Wait for an available slot
    const slotIndex = i % backpressure;
    if (i >= backpressure && semaphore[slotIndex]) {
      const settled = await semaphore[slotIndex];
      credentialFailed ||= isFatalCredentialError(settled.error);
    }
    if (credentialFailed) {
      break;
    }

    // Start processing the node
    const promise = processNode(nodeId, graph, space, bars);
    promises.push(promise);
    semaphore[slotIndex] = promise;
  }

  const results = await Promise.all(promises);
  return aggregateResults(results);
}

/**
 * Process node with resolved references
 */
async function processNode(
  nodeId: string,
  graph: DependencyGraph,
  space: string,
  bars: Map<NodeType, ProgressBar>,
): Promise<NodeProcessingResult> {
  const node = graph.nodes.get(nodeId)!;
  const logger = getLogger();
  const startTime = Date.now();

  try {
    logger.info(`Upserting ${node.type}: ${node.getName()}`);
    const result = await node.upsert(space);
    node.updateTargetData(result);

    const elapsedMs = Date.now() - startTime;
    logger.info(`Upserted ${node.type}: ${node.getName()}`, { elapsedMs });
    bars.get(node.type)?.increment();

    return { name: node.getName() };
  } catch (error) {
    const elapsedMs = Date.now() - startTime;
    logger.error(`Failed to upsert ${node.type}: ${node.getName()}`, {
      elapsedMs,
      error: error as Error,
    });
    bars.get(node.type)?.increment();
    return { name: node.getName(), error };
  }
}

/**
 * Aggregates results from multiple node processing operations
 */
function aggregateResults(results: NodeProcessingResult[]): PushResults {
  const aggregated: PushResults = { successful: [], failed: [] };

  for (const result of results) {
    if (result.error) {
      aggregated.failed.push({ name: result.name, error: result.error });
    } else {
      aggregated.successful.push(result.name);
    }
  }

  return aggregated;
}

/**
 * Merges results from multiple operations
 */
function mergeResults(target: PushResults, source: PushResults): void {
  target.successful.push(...source.successful);
  target.failed.push(...source.failed);
}
