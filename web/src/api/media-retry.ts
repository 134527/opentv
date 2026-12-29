import type { MediaRetryPreview } from '@shared/media-retry';
import { apiRequest } from './client';

// Loaded with the canvas, outside the mounted product's first view.
export function getMediaRetry(projectId: string, canvasId: string, nodeId: string, signal: AbortSignal) {
  return apiRequest<MediaRetryPreview>(
    `/projects/${encodeURIComponent(projectId)}/canvases/${encodeURIComponent(canvasId)}/nodes/${encodeURIComponent(nodeId)}/media-retry`,
    { signal },
  );
}
