import type { VideoOrder } from './types.ts';
import copy from './video-error-copy.json' with { type: 'json' };

// Preserve the existing bilingual errors on the wire, including IDs for custom providers.
export function videoFailureMessage(order: VideoOrder, batches: boolean, rechecked: boolean) {
  const id = batches && !order.compatible && order.taskId ? '…' : order.taskId;
  const template = rechecked ? copy.videoOrderRecheckFailed : copy.videoOrderFailed;
  return template.replaceAll('{id}', () => id);
}

export function maskedVideoFailure(message: string, orders: VideoOrder[] | undefined, canvasId: string | null | undefined, nodeId: string) {
  for (const order of orders ?? []) {
    if (order.compatible || order.canvasId !== canvasId || order.nodeId !== nodeId || !order.taskId) continue;
    for (const rechecked of [true, false]) {
      if (message === videoFailureMessage(order, false, rechecked)) return videoFailureMessage(order, true, rechecked);
    }
  }
  return message;
}
