export interface MediaRetry {
  state: 'partial' | 'changed' | 'lookup' | 'retry' | 'expired' | 'check' | 'charged';
  /** Original platform task, only for a verified owner and an unambiguous order. */
  taskId?: string;
  version: string;
  total: number;
  remaining: number;
}

export interface MediaChoice {
  version: string;
  action: 'fill' | 'all' | 'recover';
}
