import { acceptsConsistencyImages } from '../../shared/consistency-images.ts';
import { maskDestination } from '../../shared/image-mask.ts';
import type { ProviderService } from './store.ts';
import type { GenerationGateway } from '../workflows/execution-provider.ts';
import type { ModelDescriptor, ProviderConfig } from '../../shared/types.ts';

export function imageRouteChecks(service: ProviderService) {
  return {
    async isAccountImage({ data }, signal, context) {
      const binding = await service.resolveModel(data.model?.trim() || undefined, 'image', data.providerId, signal,
        { mode: context?.mode ?? data.mode, hasReferenceImages: context?.hasReferenceImages ?? false });
      return binding.provider.kind === 'opendesign-account';
    },
    async acceptsConsistencyImages({ data }, signal, context) {
      const { model, provider } = await service.resolveModel(data.model?.trim() || undefined, 'image', data.providerId, signal, context);
      return acceptsConsistencyImages(model, provider);
    },
  } satisfies Pick<GenerationGateway, 'isAccountImage' | 'acceptsConsistencyImages'>;
}

export function checkMaskDestination(provider: ProviderConfig, model: ModelDescriptor, mask?: { route: string }) {
  if (mask && (!mask.route || maskDestination(provider, model)?.route !== mask.route)) {
    throw new Error('Image edit destination changed. Reattach the mask.');
  }
}

export function withConsistencyImages<T extends string | Buffer>(
  model: ModelDescriptor, provider: ProviderConfig, direct: T[] | undefined, locked?: string[],
) {
  return locked?.length && acceptsConsistencyImages(model, provider) ? [...(direct ?? []), ...locked] : direct;
}
