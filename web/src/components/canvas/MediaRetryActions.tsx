import { useEffect, useState } from 'react';
import { Button } from 'open-design-ui/button';
import type { CanvasDocument, CanvasNode } from '@shared/types';
import type { MediaChoice, MediaRetryPreview } from '@shared/media-retry';
import { getMediaRetry } from '@/api/media-retry';
import { canManageWorkspaceBilling } from '@/utils/accountBilling';
import { showPricing, useAppStore } from '@/store/useAppStore';
import { useI18n } from '@/store/useI18n';

type Preview = MediaRetryPreview | 'error';
// The error strip and the dock subscribe to the same preview, including manual refreshes.
const previews = new Map<string, ReturnType<typeof createPreview>>();

function createPreview(projectId: string, canvasId: string, nodeId: string) {
  const listeners = new Set<(value: Preview) => void>();
  let controller: AbortController | undefined;
  let value: Preview | undefined;
  const refresh = () => {
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    const publish = (next: Preview) => {
      if (signal.aborted) return;
      value = next;
      for (const notify of listeners) notify(next);
    };
    getMediaRetry(projectId, canvasId, nodeId, signal).then(publish, () => publish('error'));
  };
  const timer = window.setTimeout(refresh, 100);
  return {
    refresh,
    subscribe(notify: (value: Preview) => void) {
      listeners.add(notify);
      if (value !== undefined) notify(value);
      return () => {
        listeners.delete(notify);
        if (listeners.size) return false;
        window.clearTimeout(timer);
        controller?.abort();
        return true;
      };
    },
  };
}

export function useMediaRetry(node: CanvasNode, canvas: CanvasDocument | undefined, disabled: boolean) {
  const enabled = useAppStore(s => s.health?.mediaBatches);
  const projectId = useAppStore(s => s.activeProjectId);
  const account = useAppStore(s => s.sessionExpired ? undefined : s.accountStatus);
  const scope = account?.signedIn && !account.reauthRequired && !account.workspaceConfirmationRequired && !account.billingWorkspaceUnresolved
    ? account.accountScope : undefined;
  const [result, setResult] = useState<{ key: string; retry: Preview }>();
  const canvasId = canvas?.id;
  const key = enabled && !disabled && (node.type === 'image' || node.type === 'video') &&
    JSON.stringify([projectId, canvasId, node.id, canvas?.revision, node.data.lastJobId, node.data.status, scope, account?.workspaceId]);
  useEffect(() => {
    if (!key || !projectId || !canvasId) return;
    const source = previews.get(key) ?? createPreview(projectId, canvasId, node.id);
    previews.set(key, source);
    const unsubscribe = source.subscribe(retry => setResult({ key, retry }));
    return () => { if (unsubscribe()) previews.delete(key); };
  }, [key, projectId, canvasId, node.id]);
  const preview = key && result?.key === key ? result.retry : undefined;
  const proof = preview && preview !== 'error' ? preview.verified : undefined;
  const verified = proof && scope && scope === proof.accountScope && account?.workspaceId === proof.workspaceId &&
    (!account?.activeWorkspace || account.activeWorkspace.workspaceId === proof.workspaceId) ? proof : undefined;
  // Mounted accounts may have no comparable scope. Keep existing recovery
  // choices, but never use a missing scope to authorize billing details.
  const stale = proof && (scope ? !verified : account?.workspaceId !== proof.workspaceId);
  const retry = preview === 'error' || stale ? 'error' as const : preview?.retry ?? null;
  // Project receipts identify the channel. Only custom providers can supply a local task ID.
  const receipt = useAppStore(s => preview && node.type === 'video' && (!retry || retry === 'error')
    ? s.getActiveProject()?.videoOrders?.findLast(order => order.canvasId === canvasId && order.nodeId === node.id &&
      !order.supersededBy && (retry === 'error' || !('multiOutput' in order)) && order.status === 'pending')
    : undefined);
  return { retry, receipt, verified, refresh: () => { if (key) previews.get(key)?.refresh(); } };
}

function MediaOrderHelp({ taskId, channel, authorized }: { taskId?: string; channel: 'account' | 'byok'; authorized?: boolean }) {
  const { mediaRetry: copy } = useI18n();
  const openModal = useAppStore(s => s.openModal);
  const showConsole = useAppStore(s => s.standalone && showPricing(s) && !s.sessionExpired &&
    s.accountStatus?.signedIn && !s.accountStatus.workspaceConfirmationRequired &&
    (s.accountStatus.activeWorkspace ? canManageWorkspaceBilling(s.accountStatus) : s.accountStatus.personalWithoutWorkspace));
  const [feedback, setFeedback] = useState<'copied' | 'manual'>();
  const copyId = async () => {
    if (!taskId) return;
    try {
      await navigator.clipboard.writeText(taskId);
      setFeedback('copied');
    } catch {
      setFeedback('manual');
    }
  };
  return (
    <div className="otv-order-help" data-testid="media-order-help">
      {channel === 'account' && <div className="otv-order-direction">{copy.usage}</div>}
      {channel === 'account' && authorized && showConsole && (
        <Button type="button" size="xs" variant="outline" data-testid="media-account-settings" onClick={() => openModal('settings', 'account')}>
          {copy.console}
        </Button>
      )}
      {channel === 'byok' && <div className="otv-order-direction">{copy.byok}</div>}
      {taskId && <div>
        {copy.task} <bdi>{taskId}</bdi>{' '}
        <Button type="button" data-testid="copy-media-task" size="xs" variant="outline" onClick={copyId}>{copy.copy}</Button>
        {feedback && <span role="status"> {copy[feedback]}</span>}
      </div>}
    </div>
  );
}

export function MediaRetryActions({ retry, receipt, verified, refresh, run, cost, blocked }: ReturnType<typeof useMediaRetry> & {
  run: (choice: MediaChoice) => void; cost: (count: number) => string; blocked: boolean;
}) {
  const { mediaRetry: copy } = useI18n();
  const single = receipt && verified?.orderId === receipt.id ? verified : undefined;
  const receiptHelp = receipt && (receipt.compatible
    ? <MediaOrderHelp key={receipt.id} channel="byok" taskId={receipt.taskId} />
    : <MediaOrderHelp key={receipt.id} channel="account" authorized={!!single} taskId={single?.taskId} />);
  if (!retry) return receiptHelp ? <div className="otv-media-retry" role="status">{receiptHelp}</div> : null;
  const { state, remaining, total, version } = retry === 'error'
    ? { state: 'check' as const, remaining: 0, total: 0, version: '' } : retry;
  const saved = total - remaining;
  const action = (type: MediaChoice['action']) => () => run({ action: type, version });
  return (
    <div className="otv-media-retry" data-testid="media-retry" data-state={state} role="status">
      <span>{retry === 'error' ? copy.previewError : state === 'partial' ? copy.partial(saved) : copy[state]}</span>
      {state !== 'partial' && state !== 'changed' && (
        retry === 'error' ? receiptHelp ?? <div className="otv-order-help">{copy.unknown}</div> :
          <MediaOrderHelp key={retry.version} channel="account" authorized={!!verified} taskId={verified && retry.taskId} />
      )}
      <div className="otv-media-retry-actions">
        {state === 'partial' && saved > 0 && (
          <Button type="button" size="xs" variant="primary" disabled={blocked} onClick={action('fill')} data-testid="media-fill">
            {copy.fill(remaining)} {cost(remaining)}
          </Button>
        )}
        {(state === 'partial' || state === 'changed' || state === 'charged') && (
          <Button type="button" size="xs" variant={saved ? 'outline' : 'primary'} disabled={blocked} onClick={action(state === 'partial' && !saved ? 'fill' : 'all')} data-testid="media-all">
            {copy.all(total)} {cost(total)}
          </Button>
        )}
        {(state === 'retry' || state === 'lookup') && (
          <Button type="button" size="xs" variant="outline" onClick={action('recover')} disabled={blocked && state !== 'lookup'}>
            {state === 'lookup' ? copy.recover : copy.replay}
          </Button>
        )}
        {(state === 'check' || state === 'expired') && (
          <Button type="button" size="xs" variant="outline" onClick={refresh}>{copy.refresh}</Button>
        )}
      </div>
    </div>
  );
}
