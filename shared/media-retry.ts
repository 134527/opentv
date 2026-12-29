export interface MediaRetry {
  state: 'partial' | 'changed' | 'lookup' | 'retry' | 'expired' | 'check' | 'charged';
  /** Original platform task, only for a verified owner and an unambiguous order. */
  taskId?: string;
  version: string;
  total: number;
  remaining: number;
}

export interface MediaRetryPreview {
  retry: MediaRetry | null;
  /** Display only. A single pending receipt never authorizes a retry. */
  verified?: { accountScope: string; workspaceId?: string; orderId?: string; taskId?: string };
}

export interface MediaChoice {
  version: string;
  action: 'fill' | 'all' | 'recover';
}
