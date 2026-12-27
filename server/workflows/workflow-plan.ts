import { lockedReferenceImages, workflowLevels } from '../../shared/canvas-inputs.ts';
import { isWorkflowSource, normalizeImageMode } from '../../shared/node-validation.ts';
import type { CanvasDocument, CanvasEdge, CanvasNode, StoryEntity } from '../../shared/types.ts';

export function computeTopologicalLevels(
  canvas: CanvasDocument,
  targetIds?: Set<string>,
): CanvasNode[][] {
  const nodes = canvas.nodes.filter(n => (!targetIds || targetIds.has(n.id)) && !isWorkflowSource(canvas, n));
  const levels = workflowLevels(canvas, nodes);
  if (!levels) throw new Error('Workflow graph contains a cycle; please remove circular edges');
  return levels;
}

export function incomingSources(edges: CanvasEdge[]) {
  const incoming = new Map<string, string[]>();
  for (const edge of edges) {
    const sources = incoming.get(edge.target) ?? [];
    sources.push(edge.source);
    incoming.set(edge.target, sources);
  }
  return incoming;
}

export function computeProtectedNodeIds(canvas: CanvasDocument, targetNodeIds: Iterable<string>): Set<string> {
  const incoming = incomingSources(canvas.edges);
  const protectedIds = new Set<string>(targetNodeIds);
  const stack = [...protectedIds];
  while (stack.length > 0) {
    const current = stack.pop()!;
    for (const source of incoming.get(current) ?? []) {
      if (!protectedIds.has(source)) {
        protectedIds.add(source);
        stack.push(source);
      }
    }
  }
  return protectedIds;
}

export function generationCount(node: CanvasNode) {
  return Math.max(1, Math.min(4, Math.round(node.data.batchCount ?? 1)));
}

// Expand after merging so a wired and locked source contributes its batch only once.
export function expandPlannedReferences(mergedRefPaths: Set<string>, plannedUpstreamNodeIds: ReadonlySet<string>,
  byId: ReadonlyMap<string, CanvasNode>) {
  for (const id of plannedUpstreamNodeIds) {
    const source = byId.get(id);
    const key = `__planned_image__:${id}`;
    if (source?.type !== 'image' || !mergedRefPaths.has(key)) continue;
    for (let i = 1; i < generationCount(source); i++) mergedRefPaths.add(`__planned_image__:batch:${i}:${id}`);
  }
}

// Pruning can free a worker before a locked character finishes. Keep the character
// and wait for its output without wiring it into its own inputs or other characters.
function imageDependencies(canvas: CanvasDocument, nodes: CanvasNode[], entities?: StoryEntity[]) {
  const planned = new Set(nodes.map(node => node.id));
  const sources = lockedReferenceImages(canvas, entities).filter(node => planned.has(node.id));
  if (!sources.length) return canvas;
  const ancestors = computeProtectedNodeIds(canvas, sources.map(node => node.id));
  const edges = [...canvas.edges];
  for (const node of nodes) {
    if (node.type !== 'image' || ancestors.has(node.id) || normalizeImageMode(node.data.mode, node.data.model) === 'upscale') continue;
    for (const { id } of sources) {
      edges.push({ id: 'lock:' + id + ':' + node.id, source: id, target: node.id });
    }
  }
  return { ...canvas, edges };
}

// Predict downstream skips, then drop inputs only if every scheduled consumer is blocked.
export function planWorkflowExecution(levels: CanvasNode[][], canvas: CanvasDocument, entities: StoryEntity[] | undefined,
  failures: ReadonlyMap<string, Error>,
  recovering: (node: CanvasNode) => unknown) {
  const unused = new Set<string>();
  if (!failures.size) return { levels, unused };
  const blocked = new Set(failures.keys());
  const nodes = levels.flat();
  const planned = new Set(nodes.map(node => node.id));
  const incoming = incomingSources(canvas.edges);
  for (const node of nodes) {
    if (recovering(node)) blocked.delete(node.id);
    else if (incoming.get(node.id)?.some(id => blocked.has(id))) blocked.add(node.id);
  }
  // Optional image locks order surviving work without propagating a failed branch.
  const dependencies = imageDependencies(canvas, nodes.filter(node => !blocked.has(node.id)), entities);
  if (dependencies !== canvas) levels = computeTopologicalLevels(dependencies, planned);
  const consumers = new Map<string, string[]>();
  for (const { source, target } of dependencies.edges) {
    if (!planned.has(target)) continue;
    const targets = consumers.get(source) ?? [];
    targets.push(target);
    consumers.set(source, targets);
  }
  for (const node of levels.flat().reverse()) {
    if (!blocked.has(node.id) && consumers.get(node.id)?.every(id => blocked.has(id)) && !recovering(node)) {
      blocked.add(node.id);
      unused.add(node.id);
    }
  }
  return { levels, unused };
}
