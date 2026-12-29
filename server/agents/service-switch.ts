import type { UpdateAgentSessionPatch } from '../../shared/agent-session-utils.ts';
import type { AgentSession } from '../../shared/types.ts';
import { agentModelRequest } from '../../shared/agent-model-id.ts';
import { isModelAvailable } from '../../shared/model-capabilities.ts';
import type { ProviderService } from '../providers/store.ts';
import { NATIVE_AGENT_ID, SessionProviderMismatchError, textProviderId } from './session-provider.ts';
import { currentTextTarget } from './text-target.ts';

async function replacementAvailable(providers: ProviderService, providerId: string, modelId: string) {
  const { model } = agentModelRequest(modelId);
  // Refresh so a model retired after the composer loaded its catalog cannot be
  // saved into the session; the original selection and draft stay untouched.
  const models = await providers.listModels({ providerId, modality: 'text', refresh: true }).catch(() => {
    // fail-open: an unreachable catalog leaves the replacement marked unavailable; the caller rejects it.
    return [];
  });
  return models.some(m => (m.id === model || m.id === modelId) && isModelAvailable(m));
}

// Rebinding is opt-in. Consent must name the recipient shown in the preview:
// a changed endpoint or account yields a different target id, so stale consent
// is rejected and the session keeps its previous binding until the user
// re-confirms against the new recipient. Without consent, a provider change is
// still refused so a saved transcript is never handed to a new endpoint.
export async function guardServiceSwitch(
  providers: ProviderService,
  session: AgentSession,
  patch: UpdateAgentSessionPatch,
  nextAgent: string,
  nextModel: string,
  selectionChanged: boolean,
): Promise<void> {
  const consent = patch.confirmServiceSwitch;
  if (session.textOnly && (consent !== undefined || nextAgent !== NATIVE_AGENT_ID || nextModel !== session.modelId)) {
    throw new SessionProviderMismatchError();
  }
  if (consent !== undefined) {
    if (nextAgent !== NATIVE_AGENT_ID || typeof consent !== 'string' || !consent) throw new SessionProviderMismatchError();
    const provider = textProviderId(nextModel);
    const current = provider ? await currentTextTarget(providers, provider).catch(() => {
      // fail-open: an unresolved recipient is rejected below.
      return null;
    }) : null;
    if (!current || current.id !== consent) throw new SessionProviderMismatchError();
    if (provider && !await replacementAvailable(providers, provider, nextModel)) throw new SessionProviderMismatchError();
    session.textTarget = current;
    return;
  }
  if (selectionChanged && session.textTarget && nextAgent === NATIVE_AGENT_ID) {
    const provider = textProviderId(nextModel);
    if (provider && provider !== session.textTarget.providerId) throw new SessionProviderMismatchError();
  }
}
