import { lockedReferenceImages } from '../../shared/canvas-inputs.ts';
import { NodeValidationError } from '../../shared/node-validation.ts';
import type { CanvasDocument, CanvasNode, StoryEntity } from '../../shared/types.ts';
import { ImageLimitError } from '../providers/errors.ts';
import { isAssetAccessFailure, onlyMissingImageAccessFailure } from '../media/asset-access.ts';

const limitCodes = new Set(['video_ref_unsupported', 'video_ref_single_image', 'video_ref_slot_limit', 'video_frame_reference_conflict']);

/** Errors that no retry or upstream result can clear, because the model never accepts this many images. */
const isImageLimit = (error: unknown): error is Error => error instanceof ImageLimitError ||
  (error instanceof NodeValidationError && limitCodes.has(error.code ?? ''));

/** A bad frame can be replaced before execution, but it still occupies a slot in the planned request. */
export class BranchPreflight {
  private mediaError?: NodeValidationError;
  private missingFirstFrame?: string;

  // A missing first frame still occupies its slot when checking a planned last-frame batch.
  reserveMissingFrame<T extends { targetHandle?: string; ref: { relativePath: string } }>(entry: T, planned: Array<T & { path: string }>) {
    if (entry.targetHandle !== 'first_frame' || planned.filter(item => item.targetHandle === 'last_frame').length < 2) return;
    this.missingFirstFrame = entry.ref.relativePath;
    planned.push({ ...entry, path: '__planned_missing_first_frame__' });
  }

  checkLimitBeforeRead(mode: string | undefined, missingWithExtraFrames: boolean) {
    return mode === 'reference-to-video' || (missingWithExtraFrames && !this.missingFirstFrame);
  }

  deferFrameError(error: unknown, mode?: string) {
    if ((mode !== 'first-last-frame' && mode !== 'image-to-video') || !(error instanceof NodeValidationError)) throw error;
    const missingFirst = this.missingFirstFrame && onlyMissingImageAccessFailure(error, this.missingFirstFrame);
    if (isAssetAccessFailure(error) && !missingFirst) throw error;
    if (error.code !== 'media_input_corrupt' && error.code !== 'media_input_empty' &&
      !(missingFirst && error.code === 'media_input_missing')) throw error;
    this.mediaError = error;
  }

  async check(checkInputs: () => Promise<void>) {
    try {
      await checkInputs();
    } catch (error) {
      // Other failures may clear before the node's turn, so report them then.
      if (isImageLimit(error)) return this.mediaError ?? error;
    }
  }
}

/**
 * Work can be skipped only when wires are the only dependencies. Locked character images reach other nodes
 * without a wire, so what those nodes receive depends on timing, which skipping work would change.
 */
export function canSkipWork(levels: CanvasNode[][], canvas: CanvasDocument, entities: readonly StoryEntity[] | undefined) {
  const scheduled = new Set(levels.flat().map(node => node.id));
  return levels.some(level => level.some(node => node.type === 'image')) &&
    !lockedReferenceImages(canvas, entities).some(sheet => scheduled.has(sheet.id));
}

/** Drops blocked videos and the work that only they would use. */
export function withoutBlockedBranches(levels: CanvasNode[][], { edges }: Pick<CanvasDocument, 'edges'>,
  blocked: ReadonlyMap<string, Error>, recovering: (node: CanvasNode) => unknown) {
  const nodes = levels.flat();
  const scheduled = new Set(nodes.map(node => node.id));
  const consumed = new Set(edges.filter(edge => scheduled.has(edge.target)).map(edge => edge.source));
  // An order that is already paid for only needs collecting, not its inputs.
  const kept = new Set(nodes.filter(recovering).map(node => node.id));
  const pending = nodes.filter(node => !consumed.has(node.id)).map(node => node.id);
  while (pending.length) {
    const id = pending.pop()!;
    if (kept.has(id) || blocked.has(id) || !scheduled.has(id)) continue;
    kept.add(id);
    for (const edge of edges) if (edge.target === id) pending.push(edge.source);
  }
  return {
    levels: levels.map(level => level.filter(node => kept.has(node.id))).filter(level => level.length),
    unused: nodes.filter(node => !kept.has(node.id) && !blocked.has(node.id)),
  };
}
