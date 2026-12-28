import {
  formatMediaInputDiagnostics, NodeValidationError,
  type MediaInputDiagnostic, type NodeValidationLocale,
} from '../../shared/node-validation.ts';

// Keep the original rejection and API response. The formatted validation code
// alone cannot distinguish unreadable files from corrupt media.
// Remember the path only when a missing image is the sole access failure.
const accessFailures = new WeakMap<Error, string | null>();

export function mediaInputError(diagnostics: MediaInputDiagnostic[], locale: NodeValidationLocale) {
  const { code, message } = formatMediaInputDiagnostics(diagnostics, locale);
  const error = new NodeValidationError(message, code);
  const failures = diagnostics.filter(d => d.reason === 'missing' || d.reason === 'unreadable');
  if (failures.length) {
    const [first] = failures;
    accessFailures.set(error, failures.length === 1 && first.kind === 'image' && first.reason === 'missing'
      ? first.relativePath : null);
  }
  return error;
}

export function markAssetAccessFailure<T extends Error>(error: T, failed = true): T {
  if (failed) accessFailures.set(error, null);
  return error;
}

export function isAssetAccessFailure(error: unknown) {
  return error instanceof Error && accessFailures.has(error);
}

export function onlyMissingImageAccessFailure(error: Error, relativePath: string) {
  return accessFailures.get(error) === relativePath;
}

export async function resolveStitchAsset(resolve: () => Promise<string>) {
  try {
    return await resolve();
  } catch (error) {
    if (error instanceof Error) markAssetAccessFailure(error);
    throw error;
  }
}
