import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { ProviderService } from '../../server/providers/store.ts';
import { makeValidPng, VALID_MP4_BUFFER as video } from './media.ts';

export const providerId = 'edit-studio';
export const baseUrl = 'https://edit.example.invalid/v1';
export const model = 'studio-v1';
export const request = { providerId, model, mode: 'video-to-video', prompt: 'Make it snow', video };
export const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64');
export const styles = [makeValidPng(1, 2, 3), makeValidPng(4, 5, 6)];
export const capabilities = { supported_modes: ['video-to-video'], edit_reference_images: true, max_input_images: 2 };
export const row = { id: model, type: 'video', capabilities };

export async function setup(t: TestContext, uncertain = false) {
  const root = await mkdtemp(path.join(tmpdir(), 'opentv-video-edit-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const service = new ProviderService(path.join(root, 'config.json'));
  await service.upsertProvider({ id: 'opendesign-account', enabled: false });
  await service.upsertProvider({ id: providerId, kind: 'openai-compatible', baseUrl, apiKey: 'fixture' });
  const calls: string[] = [];
  const posts: FormData[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url === baseUrl + '/models') return Response.json({ data: [
      { id: 'image-generator', type: 'image' },
      { ...row, id: 'one-style', capabilities: { ...capabilities, max_input_images: 1 } },
      { id: 'limit/video-to-video', type: 'video', capabilities: { max_input_videos: 1 } },
      { ...row, id: 'many-styles', capabilities: { ...capabilities, max_input_images: 4 } },
      { ...row, id: 'studio/video-to-video' }, { ...row, id: 'disabled-edit', available: false },
      { ...row, id: 'mixed-paused', available: false, capabilities: { supported_modes: ['video-to-video', 'text-to-video'] } },
      ...['toggle', 'always-on'].map(audio_control => ({ ...row, id: 'audio-' + audio_control, capabilities: { ...capabilities, audio_control } })),
      row, { ...row, id: 'studio/video-extend' }, { id: 'plain', type: 'video-to-video' }, { id: 'generate', type: 'video' },
      { id: 'no-styles', type: 'video', capabilities: { ...capabilities, edit_reference_images: false, reference_images: true } },
    ] });
    calls.push(url);
    if (init.method === 'POST') {
      if (uncertain) throw new Error('timeout');
      assert.ok(init.body instanceof FormData);
      posts.push(init.body);
      const id = posts.length === 1 ? 'take/one' : 'take/' + posts.length;
      return Response.json({ id, status: posts.length === 1 && init.body.has('reference_images') ? 'queued' : 'completed' });
    }
    return url.endsWith('/content') ? new Response(video) : Response.json({ id: 'take/one', status: 'completed' });
  });
  return { service, calls, posts, root };
}
