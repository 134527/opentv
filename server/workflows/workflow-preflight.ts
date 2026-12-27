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
  predictImageRoutes, recovering, prepare, lockedImages,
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
  predictImageRoutes: boolean;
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
      if (requested.type === 'image' && generationCount(requested) > 1 && !recovering(original)) {
        const path = `__planned_image__:${requested.id}`;
        plannedSheets.set(path, Array.from({ length: generationCount(requested) }, (_, i) => `${path}:${i}`));
      }
      if (!stopOnError && requested.type !== 'video') {
        // Later image batches can read fresh locked outputs without a wire.
        // Count these consumers for pruning only, since the references are optional.
        if (requested.type === 'image' && lockedImages.length && !recovering(original) &&
            normalizeImageMode(requested.data.mode, requested.data.model) !== 'upscale') {
          for (const { id } of lockedImages) {
            if (planned.has(id)) consistencyEdges.push({ source: id, target: requested.id });
          }
        }
        if (predictImageRoutes && requested.type === 'image') {
          // Only predict the route. Input validation still belongs to this node, not its siblings.
          const incoming = getOrderedIncomingEntries(initialCanvas, requested.id);
          validationContexts.set(requested.id, {
            mode: requested.data.mode || normalizeImageMode(requested.data.mode, requested.data.model),
            hasReferenceImages: canvasMediaInputs(requested, incoming, planned).imageEntries.length > 0,
          });
        }
        continue;
      }
      if (recovering(original)) continue;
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
  return { referenceErrors, consistencyEdges };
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
