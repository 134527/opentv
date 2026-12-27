import { lockedReferenceImages } from '../../shared/canvas-inputs.ts';
import { canonicalizeVideoMode } from '../../shared/model-capabilities.ts';
import {
  applyNodeOverrides, canvasMediaInputs, formatWorkflowValidationIssue, getOrderedIncomingEntries,
  NodeValidationError, normalizeImageMode, resolveCanvasVideoMode,
} from '../../shared/node-validation.ts';
import type { CanvasDocument, CanvasNode, StoryEntity } from '../../shared/types.ts';
import { CanvasRevisionConflictError } from '../projects/store.ts';
import { LinkError } from '../providers/link.ts';
import { OpenDesignMediaError } from '../providers/opendesign.ts';
import { bindExecutionProvider, validateBindings, type NodeModelValidationContext } from './execution-provider.ts';
import type { ProviderGatewayLike, RunWorkflowOptions } from './executor.ts';

export function mediaBatchCount(node: CanvasNode) {
  return Math.max(1, Math.min(4, Math.round(node.data.batchCount ?? 1)));
}

// Walk backwards through scheduling edges, including implicit locked references.
// Keep independent work, recovery jobs and every input still needed by a live consumer.
export function planEditInputs(levels: CanvasNode[][], canvas: CanvasDocument, entities: StoryEntity[] | undefined,
  invalid: ReadonlyMap<string, NodeValidationError>, recovering: (node: CanvasNode) => unknown) {
  const unused = new Set<string>();
  if (!invalid.size) return { unused, levels };
  const sheets = new Set(lockedReferenceImages(canvas, entities).map(node => node.id));
  const nodes = levels.flat();
  const consumers = new Map<string, string[]>();
  const planned = new Set(nodes.map(node => node.id));
  for (const { source, target } of canvas.edges) {
    if (!planned.has(target)) continue;
    const targets = consumers.get(source) ?? [];
    targets.push(target);
    consumers.set(source, targets);
  }
  let laterImage = false;
  for (const node of nodes.toReversed()) {
    // Image requests also read locked outputs, without a scheduling edge.
    if (sheets.has(node.id) && laterImage) continue;
    if (consumers.get(node.id)?.every(id => invalid.has(id) || unused.has(id)) &&
        !invalid.has(node.id) && !recovering(node)) unused.add(node.id);
    if (node.type === 'image' && !unused.has(node.id)) laterImage = true;
  }

  // Pruning frees pool slots. A later image can now start before a locked
  // sheet finishes and read the old take (or nothing) from the canvas.
  if (!unused.size || !sheets.size) return { unused, levels };
  const scheduled = levels.flatMap(level => {
    if (!level.some(node => unused.has(node.id))) return [level];
    const groups: CanvasNode[][] = [];
    let start = 0;
    for (const [index, node] of level.entries()) {
      if (!sheets.has(node.id) || unused.has(node.id)) continue;
      groups.push(level.slice(start, index + 1));
      start = index + 1;
    }
    if (start < level.length) groups.push(level.slice(start));
    return groups;
  });
  return { unused, levels: scheduled };
}

export function isWorkspaceFatalError(error: unknown): boolean {
  return (error instanceof OpenDesignMediaError && (error.status === 401 || (error.status === 402 && error.phase !== 'download'))) || (error instanceof LinkError && (error.status === 401 || error.status === 402));
}

export async function preflightWorkflow({
  levels, concurrency, stopOnError, canvas, providers, options, images, recovering, prepare, editSources,
}: {
  levels: CanvasNode[][];
  concurrency: number;
  stopOnError: boolean;
  canvas: CanvasDocument;
  providers: ProviderGatewayLike;
  options: RunWorkflowOptions;
  images: boolean;
  recovering: (node: CanvasNode) => unknown;
  prepare: (node: CanvasNode, planned: Set<string>) => Promise<{ context: NodeModelValidationContext }>;
  editSources: Map<string, Blob>;
}) {
  const totalNodes = levels.flat().length;
  const invalidEdits = new Map<string, NodeValidationError>();
  const imageCounts = new Map<string, number>();
  const validationContexts = new Map<string, NodeModelValidationContext>();
  const planned = new Set<string>();
  const validatedNodes: CanvasNode[] = [];
  const batches = levels.flatMap((level) => Array.from({ length: Math.ceil(level.length / concurrency) },
    (_, index) => level.slice(index * concurrency, (index + 1) * concurrency)));
  for (const batch of batches) {
    for (const original of batch) {
      const requested = applyNodeOverrides(original, { ...options.reviewedOverrides?.get(original.id) });
      if (requested.type === 'image') {
        imageCounts.set(`__planned_image__:${requested.id}`, mediaBatchCount(requested));
      }
      if (!stopOnError && requested.type !== 'video') {
        if (images && requested.type === 'image') {
          // Only predict the route. Input validation still belongs to this node, not its siblings.
          const incoming = getOrderedIncomingEntries(canvas, requested.id);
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
        await providers.preflightSyncVideo?.(node, { mode: resolveCanvasVideoMode(canvas, node),
          requireProvider: !!requiredProviderId, syncBinding }, options.signal);
        if ((node.data.mode?.trim() && canonicalizeVideoMode(node.data.mode) !== 'video-to-video') ||
            !getOrderedIncomingEntries(canvas, node.id).some(({ source }) =>
              source.type === 'image' && planned.has(source.id))) continue;
      }
      let checkingEdit = false;
      try {
        const { context } = await prepare(node, planned);
        if (requiredProviderId) context.requireProvider = true;
        // Expand only deduplicated direct styles. Lock-only references and frame inputs
        // retain their normal placeholders, even when the same producer is wired twice.
        if (context.videoEditInputs) {
          context.videoEditInputs.styles = context.videoEditInputs.styles.flatMap(path =>
            Array.from({ length: imageCounts.get(path) ?? 1 }, (_, i) => i ? `${path}:${i}` : path));
        }
        if (!stopOnError) {
          if (context.videoEditInputs) {
            checkingEdit = true;
            await validateBindings(providers, [node], options.signal,
              new Map([[node.id, { ...context, syncBinding }]]), editSources, true);
          }
          continue;
        }
        validatedNodes.push(node);
        validationContexts.set(node.id, { ...context, syncBinding });
      } catch (error) {
        if (!stopOnError) {
          options.signal?.throwIfAborted();
          if (error instanceof CanvasRevisionConflictError || isWorkspaceFatalError(error)) throw error;
          // Leave unrelated input and provider errors to normal per-node execution.
          if (checkingEdit && error instanceof NodeValidationError) invalidEdits.set(node.id, error);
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
  return invalidEdits;
}
