import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';
import { speechRows } from './fixtures/director-speech.ts';
import { makeValidPng } from './fixtures/media.ts';
import { clearOpenDesignCaches } from '../server/providers/opendesign.ts';
import { loadLocalEnvOnce, ProviderService } from '../server/providers/store.ts';

interface MockMediaRow {
  model: string;
  kind: string;
  display_name?: string;
  enabled?: boolean;
  available?: boolean;
  status?: string;
  disabled_reason?: string;
  capabilities?: Record<string, unknown>;
  input_schema?: Record<string, unknown>;
  limits?: Record<string, number>;
}

interface MockLinkRow {
  id: string;
  name?: string;
  default?: boolean;
  enabled?: boolean;
  available?: boolean;
  status?: string;
  disabled_reason?: string;
  architecture?: {
    input_modalities?: string[];
    output_modalities?: string[];
  };
}

export async function createCatalogFixture(t: TestContext) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'opentv-od-catalog-'));
  const runtime = manageOpenDesignFixture(t, home);
  const amr = path.join(home, '.amr');
  await mkdir(amr, { recursive: true });
  loadLocalEnvOnce(home);

  runtime.setEnvironment({
    HOME: home,
    USERPROFILE: home,
    AMR_HOME: amr,
    LOCALAPPDATA: home,
    XDG_DATA_HOME: home,
    TEMP: home,
    TMP: home,
    TMPDIR: home,
    OPENTV_VELA_BIN: path.join(home, 'nonexistent-vela'),
    OPENTV_TELEMETRY: '0',
    NO_PROXY: '127.0.0.1,localhost',
  });
  clearOpenDesignCaches();

  const controlKey = randomUUID();
  const runtimeKey = randomUUID();
  const state: {
    mediaStatus: number;
    speechSchemaStatus: number;
    linkStatus: number;
    mediaModels: MockMediaRow[];
    linkModels: MockLinkRow[];
    atlasModels?: { model: string; type: string }[];
    chatModelsCalled: string[];
    requests: string[];
    uploads: Map<string, string>;
    videoTasks: Array<{ model: string; images?: Array<{ asset_id: string; role: string }> }>;
  } = {
    mediaStatus: 200,
    speechSchemaStatus: 200,
    linkStatus: 200,
    mediaModels: [
      {
        model: 'magi-2',
        kind: 'video',
        display_name: 'Magi-2',
        enabled: true,
        capabilities: {
          durations: { values: [5, 10], default: 5 },
          resolutions: { values: ['1080p'], default: '1080p' },
        },
      },
      {
        model: 'nano-banana-3',
        kind: 'image',
        display_name: 'Nano Banana 3',
        enabled: false,
        disabled_reason: 'Requires Pro plan',
      },
      {
        model: 'elevenlabs-v3',
        kind: 'audio_speech',
        display_name: 'ElevenLabs V3',
        enabled: false,
      },
    ],
    linkModels: [
      {
        id: 'claude-opus-4.8',
        name: 'Claude Opus 4.8',
        default: true,
        enabled: false,
        disabled_reason: 'Pro plan required',
        architecture: { input_modalities: ['text'], output_modalities: ['text'] },
      },
      {
        id: 'deepseek-v4.1-flash',
        name: 'DeepSeek V4.1 Flash',
        default: true,
        enabled: true,
        architecture: { input_modalities: ['text'], output_modalities: ['text'] },
      },
      {
        id: 'glm-5.4',
        name: 'GLM 5.4',
        enabled: true,
        architecture: { input_modalities: ['text'], output_modalities: ['text'] },
      },
      {
        id: 'magi-2',
        name: 'Magi-2',
        enabled: true,
        architecture: { input_modalities: ['text', 'image'], output_modalities: ['video'] },
      },
      {
        id: 'happywan-lite',
        name: 'HappyWan Lite',
        enabled: true,
        architecture: { input_modalities: ['text', 'image'], output_modalities: ['video'] },
      },
      {
        id: 'nano-banana-3-lite',
        name: 'Nano Banana 3 Lite',
        enabled: true,
        architecture: { input_modalities: ['text'], output_modalities: ['image'] },
      },
    ],
    chatModelsCalled: [],
    requests: [],
    uploads: new Map(),
    videoTasks: [],
  };

  const audio: Array<{ path: string; key: string; payload: unknown }> = [];
  let videoTaskId = 0;
  const upstream = createServer(async (req, res) => {
    const json = (body: unknown, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const bearer = req.headers.authorization;
    state.requests.push(`${req.method} ${req.url}`);
    if (req.method === 'POST' && req.url === '/api/v1/media/uploads') {
      const assetId = randomUUID();
      return json({ asset_id: assetId, upload_url: `${apiUrl}/storage/${assetId}` });
    }
    if (req.method === 'PUT' && req.url?.startsWith('/storage/')) {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      state.uploads.set(req.url.slice('/storage/'.length), Buffer.concat(chunks).toString('base64'));
      return json({});
    }
    if (req.url?.endsWith('/commit')) return json({});
    if (req.method === 'POST' && req.url === '/api/v1/media/images/edits') return json({ task_id: 'edit' });
    if (req.url === '/api/v1/media/images/tasks/edit') {
      return json({ status: 'succeeded', assets: [{ url: 'data:image/png;base64,' + makeValidPng(10, 20, 30).toString('base64') }] });
    }
    if (req.method === 'POST' && req.url === '/api/v1/media/videos/tasks') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      state.videoTasks.push(JSON.parse(raw));
      return json({ task_id: `video-${++videoTaskId}` });
    }
    if (req.url === `/api/v1/media/videos/tasks/video-${videoTaskId}`) return json({ status: 'succeeded' });
    if (req.url === `/api/v1/media/videos/tasks/video-${videoTaskId}/content`) return res.end('mock-video');
    if (req.url === '/atlas/api/v1/models') {
      return json({ data: state.atlasModels ?? [] });
    }
    if (req.url === '/api/v1/media/models?include_audio=true&expand=schema') {
      if (bearer !== `Bearer ${controlKey}`) return json({ error: 'unauthorized' }, 401);
      if (state.mediaStatus !== 200) return json({ error: 'upstream_media_error' }, state.mediaStatus);
      return json({ models: state.mediaModels });
    }
    if (req.url === '/api/v1/media/models/elevenlabs-v3/schema' && bearer === `Bearer ${controlKey}`) {
      if (state.speechSchemaStatus !== 200) return json({}, state.speechSchemaStatus);
      return json(speechRows[0].input_schema);
    }
    if (req.url === '/api/v1/media/models/unlisted-tts/schema' && bearer === `Bearer ${controlKey}`) {
      return json({ properties: { voice: { type: 'string' } } });
    }
    if (req.url?.startsWith('/api/v1/media/audio/')) {
      if (req.method === 'GET') return json({ status: 'succeeded', assets: [{ url: 'https://example.org/test.mp3' }] });
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const payload = JSON.parse(raw);
      audio.push({ path: req.url, key: String(req.headers['idempotency-key']), payload });
      if (payload.parameters.text === 'reject') return json({ error: 'invalid_request' }, 400);
      return json({ task_id: `task-${audio.length}` }, 202);
    }
    if (req.url === '/link/v1/models') {
      if (bearer !== `Bearer ${runtimeKey}`) return json({ error: 'unauthorized' }, 401);
      if (state.linkStatus !== 200) return json({ error: { message: 'private link diagnostic' } }, state.linkStatus);
      return json({ data: state.linkModels });
    }
    if (req.url === '/link/v1/chat/completions') {
      if (bearer !== `Bearer ${runtimeKey}`) return json({ error: 'unauthorized' }, 401);
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw) as { model?: string };
      if (body.model) state.chatModelsCalled.push(body.model);
      return json({
        choices: [{ message: { content: `ok:${body.model ?? ''}` } }],
      });
    }
    return json({ error: 'not found' }, 404);
  });

  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  runtime.trackUpstream(upstream);
  const address = upstream.address();
  assert.ok(address && typeof address === 'object');
  const apiUrl = `http://127.0.0.1:${address.port}`;

  const signIn = async (opts: { withRuntimeKey?: boolean } = {}) => {
    const withRuntimeKey = opts.withRuntimeKey ?? true;
    const prod = {
      apiUrl,
      linkUrl: `${apiUrl}/link`,
      controlKey,
      ...(withRuntimeKey ? { runtimeKey } : {}),
      user: { id: 'go-user-1', email: 'go-tester@example.com', name: 'Go Tester' },
    };
    await writeFile(path.join(amr, 'config.json'), JSON.stringify({ profiles: { prod } }));
    clearOpenDesignCaches();
  };

  const signOut = async () => {
    await rm(path.join(amr, 'config.json'), { force: true });
    clearOpenDesignCaches();
  };

  const providers = new ProviderService(path.join(home, 'config.json'));
  await providers.upsertProvider({
    id: 'atlascloud',
    kind: 'atlascloud',
    enabled: true,
    baseUrl: `${apiUrl}/atlas`,
    apiKey: '',
  });

  return { home, runtime, apiUrl, state, providers, signIn, signOut, audio };
}
