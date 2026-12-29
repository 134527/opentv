import type { VideoOrder } from './types.ts';
import copy from './video-error-copy.json' with { type: 'json' };

// Preserve the existing bilingual errors on the wire, including IDs for custom providers.
export function videoFailureMessage(order: VideoOrder, batches: boolean, rechecked: boolean) {
  const id = batches && !order.compatible && order.taskId ? '…' : order.taskId;
  const template = rechecked ? copy.videoOrderRecheckFailed : copy.videoOrderFailed;
  return template.replaceAll('{id}', () => id);
}

export function maskedVideoFailure(message: string, orders: VideoOrder[] | undefined, canvasId: string | null | undefined, nodeId: string) {
  if (message.startsWith('OpenDesign task ')) {
    const ref = / \(task_id=([A-Za-z0-9_-]{6,120})\)$/.exec(message);
    if (ref) return message.slice(0, ref.index).replaceAll(ref[1], '…');
    return message.replace(/"task_id"\s*:\s*"[^"]*"/g, '"task_id":"…"');
  }
  for (const order of orders ?? []) {
    if (order.compatible || order.canvasId !== canvasId || order.nodeId !== nodeId || !order.taskId) continue;
    for (const rechecked of [true, false]) {
      if (message === videoFailureMessage(order, false, rechecked)) return videoFailureMessage(order, true, rechecked);
    }
  }
  return message;
}
