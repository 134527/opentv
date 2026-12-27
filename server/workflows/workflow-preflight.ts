import type { CanvasDocument, CanvasEdge, CanvasNode } from '../../shared/types.ts';
import {
  applyNodeOverrides, canvasMediaInputs, formatWorkflowValidationIssue, getOrderedIncomingEntries,
  NodeValidationError, normalizeImageMode, resolveCanvasVideoMode,
} from '../../shared/node-validation.ts';
import { CanvasRevisionConflictError } from '../projects/store.ts';
import { LinkError } from '../providers/link.ts';
import { OpenDesignMediaError } from '../providers/opendesign.ts';
import { bindExecutionProvider, validateBindings, type NodeModelValidationContext } from './execution-provider.ts';
import type { ProviderGatewayLike, RunWorkflowOptions } from './executor.ts';

export function generationCount(node: CanvasNode) {
  return Math.max(1, Math.min(4, Math.round(node.data.batchCount ?? 1)));
}

export function isWorkspaceFatalError(error: unknown): boolean {
  return (error instanceof OpenDesignMediaError && (error.status === 401 || (error.status === 402 && error.phase !== 'download'))) || (error instanceof LinkError && (error.status === 401 || error.status === 402));
}

export async function preflightWorkflow({
  levels, concurrency, totalNodes, stopOnError, initialCanvas, options, providers, editSources,
  recovering, prepare, lockedImages,
}: {
  levels: CanvasNode[][];
  concurrency: number;
  totalNodes: number;
  stopOnError: boolean;
  initialCanvas: CanvasDocument;
  lockedImages: CanvasNode[];
  options: RunWorkflowOptions;
  providers: ProviderGatewayLike;
  editSources: Map<string, Blob>;
  recovering: (node: CanvasNode) => boolean;
  prepare: (node: CanvasNode, planned: ReadonlySet<string>) => Promise<{ context: NodeModelValidationContext }>;
}) {
  const validationContexts = new Map<string, NodeModelValidationContext>();
  const referenceErrors = new Map<string, NodeValidationError>();
  const consistencyEdges: Pick<CanvasEdge, 'source' | 'target'>[] = [];
  const planned = new Set<string>();
  const plannedSheets = new Map<string, string[]>();
  const validatedNodes: CanvasNode[] = [];
  const batches = levels.flatMap((level) => Array.from({ length: Math.ceil(level.length / concurrency) },
    (_, index) => level.slice(index * concurrency, (index + 1) * concurrency)));
  for (const batch of batches) {
    for (const original of batch) {
      const requested = applyNodeOverrides(original, { ...options.reviewedOverrides?.get(original.id) });
      if (recovering(original)) continue;
      if (requested.type === 'image' && generationCount(requested) > 1) {
        const path = `__planned_image__:${requested.id}`;
        plannedSheets.set(path, Array.from({ length: generationCount(requested) }, (_, i) => `${path}:${i}`));
      }
      if (!stopOnError && requested.type !== 'video') continue;
      const { node, requiredProviderId } = bindExecutionProvider(requested, options);
      const syncBinding = options.expectedVideoSpecs?.[node.id]?.syncBinding;
      if (!stopOnError) {
        const mode = resolveCanvasVideoMode(initialCanvas, node);
        await providers.preflightSyncVideo?.(node, { mode,
          requireProvider: !!requiredProviderId, syncBinding }, options.signal);
        if (mode !== 'reference-to-video') continue;
      }
      try {
        const { context } = await prepare(node, planned);
        // Expand only after wired and locked references to the same sheet have been deduplicated.
        if (context.mode === 'reference-to-video' && context.videoInputs && plannedSheets.size) {
          context.videoInputs.referenceImages = context.videoInputs.referenceImages.flatMap(path => plannedSheets.get(path) ?? path);
        }
        if (requiredProviderId) context.requireProvider = true;
        if (!stopOnError) {
          await validateBindings(providers, [node], options.signal, new Map([[node.id, context]]), editSources, true);
          continue;
        }
        validatedNodes.push(node);
        validationContexts.set(node.id, { ...context, syncBinding });
      } catch (error) {
        if (!stopOnError) {
          options.signal?.throwIfAborted();
          if (isWorkspaceFatalError(error) || error instanceof CanvasRevisionConflictError) throw error;
          // Only definitive reference failures justify dropping upstream work.
          // Other errors still follow normal per-node execution and reporting.
          if (error instanceof NodeValidationError && error.code?.startsWith('video_ref_')) {
            referenceErrors.set(node.id, error);
          }
          continue;
        }
        if (error instanceof NodeValidationError) {
          const formatted = formatWorkflowValidationIssue(
            {
              code: error.code ?? 'text_missing_input',
              message: error.message,
              nodeId: node.id,
              nodeType: node.type,
            },
            node,
            totalNodes,
          );
          throw new NodeValidationError(formatted.message, error.code);
        }
        throw error;
      }
    }
    for (const node of batch) planned.add(node.id);
  }
  if (validatedNodes.length) await validateBindings(providers, validatedNodes, options.signal, validationContexts, editSources, true);
  // Only probe optional routes if pruning could remove a locked input.
  if (referenceErrors.size && lockedImages.length) {
    planned.clear();
    for (const batch of batches) {
      const sources = lockedImages.filter(image => planned.has(image.id));
      if (sources.length) {
        for (const original of batch) {
          if ((original.type !== 'image' && original.type !== 'video') || recovering(original)) continue;
          const requested = applyNodeOverrides(original, { ...options.reviewedOverrides?.get(original.id) });
          if (!await usesLockedImages(requested, initialCanvas, planned, providers, options)) continue;
          for (const { id } of sources) consistencyEdges.push({ source: id, target: requested.id });
        }
      }
      for (const node of batch) planned.add(node.id);
    }
  }
  return { referenceErrors, consistencyEdges };
}

async function usesLockedImages(requested: CanvasNode, canvas: CanvasDocument, planned: ReadonlySet<string>,
  providers: ProviderGatewayLike, options: RunWorkflowOptions) {
  const incoming = getOrderedIncomingEntries(canvas, requested.id);
  const { imageEntries, directVideoCount } = canvasMediaInputs(requested, incoming, planned);
  const hasReferenceImages = imageEntries.length > 0;
  try {
    const { node, requiredProviderId } = bindExecutionProvider(requested, options);
    if (node.type === 'video') {
      const implicit = !node.data.mode?.trim() ? await providers.implicitVideoModel?.(node, canvas, planned) : undefined;
      const mode = resolveCanvasVideoMode(canvas, node, hasReferenceImages, implicit, directVideoCount > 0);
      return mode === 'image-to-video' || mode === 'reference-to-video' || mode === 'video-to-video';
    }
    const mode = normalizeImageMode(node.data.mode, node.data.model);
    if (mode === 'upscale') return false;
    return await providers.acceptsConsistencyImages?.(node, options.signal, {
      mode: node.data.mode || mode, hasReferenceImages, requireProvider: !!requiredProviderId,
    }) ?? true;
  } catch {
    // Leave unresolved routes to per-node validation and keep their inputs.
    options.signal?.throwIfAborted();
    return true;
  }
}

// A pruned sibling frees a worker before its batch's locked images are ready.
// Keep the original batch boundary only where a surviving consumer needs it.
export function executionLevels(levels: CanvasNode[][], concurrency: number,
  edges: Pick<CanvasEdge, 'source' | 'target'>[], blocked: ReadonlySet<string>) {
  if (!blocked.size || !edges.length) return levels;
  const sources = new Map<string, string[]>();
  for (const { source, target } of edges) {
    if (blocked.has(source) || blocked.has(target)) continue;
    const ids = sources.get(target) ?? [];
    ids.push(source);
    sources.set(target, ids);
  }
  return levels.flatMap(level => {
    const groups: CanvasNode[][] = [];
    const pending = new Set<string>();
    let start = 0;
    for (let i = 0; i < level.length; i += concurrency) {
      const batch = level.slice(i, i + concurrency);
      if (batch.some(node => sources.get(node.id)?.some(id => pending.has(id)))) {
        groups.push(level.slice(start, i));
        start = i;
        pending.clear();
      }
      for (const node of batch) pending.add(node.id);
    }
    groups.push(level.slice(start));
    return groups;
  });
}

export function planWorkflowBranches(
  plannedNodes: CanvasNode[],
  edges: Pick<CanvasEdge, 'source' | 'target'>[],
  incoming: ReadonlyMap<string, string[]>,
  referenceErrors: ReadonlyMap<string, NodeValidationError>,
  recovering: (node: CanvasNode) => boolean,
) {
  const allPlannedIds = new Set(plannedNodes.map(n => n.id));
  const pruned = new Set<string>();
  const blocked = new Set(referenceErrors.keys());
  if (referenceErrors.size) {
    // Mirror the runtime skip rule before deciding which inputs are still needed.
    for (const node of plannedNodes) {
      if (incoming.get(node.id)?.some(id => blocked.has(id)) && !recovering(node)) blocked.add(node.id);
    }
    const consumers = new Map<string, string[]>();
    for (const { source, target } of edges) {
      if (!allPlannedIds.has(target)) continue;
      const targets = consumers.get(source) ?? [];
      targets.push(target);
      consumers.set(source, targets);
    }
    // Walk backwards so shared ancestors survive whenever any consumer can run.
    for (const node of plannedNodes.toReversed()) {
      const targets = consumers.get(node.id);
      if (!blocked.has(node.id) && targets?.every(id => blocked.has(id)) && !recovering(node)) {
        pruned.add(node.id);
        blocked.add(node.id);
      }
    }
  }
  return { allPlannedIds, pruned, blocked };
}
