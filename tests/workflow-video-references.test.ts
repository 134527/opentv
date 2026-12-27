import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { ProjectStore } from '../server/projects/store.ts';
import { createWorkflowProviderAdapter } from '../server/providers/store.ts';
import { WorkflowExecutor } from '../server/workflows/executor.ts';
import type { CanvasNode } from '../shared/types.ts';
import { makeValidPng } from './fixtures/media.ts';
import { createCatalogFixture } from './opendesign-catalog-fixture.ts';

test('workflow checks planned character sheets against the video reference limit', async t => {
  const { home, providers, state, signIn } = await createCatalogFixture(t);
  state.mediaModels.find(row => row.model === 'magi-2')!.capabilities!.max_input_images = 2;
  const seedance = 'doubao-seedance-2-5-260628';
  state.mediaModels.push({ model: seedance, kind: 'video', enabled: true, capabilities: {
    max_input_images: 9, durations: { values: [5], default: 5 }, resolutions: { values: ['720p'], default: '720p' },
  } }, { model: 'picture', kind: 'image', enabled: true, capabilities: { edits: false } },
  { model: 'editable', kind: 'image', enabled: true, capabilities: { edits: true } });
  await signIn();
  const store = new ProjectStore(path.join(home, 'projects'));
  const adapter = createWorkflowProviderAdapter(providers);
  for (const scenario of ['independent', 'shared', 'locked', 'locked fresh', 'locked existing', 'locked exclusive',
    'downstream', 'supported', 'stop', 'locked failed', 'locked text only', 'locked conflict',
    ...['pool 2', 'pool 3', 'seedance', 'implicit seedance'].flatMap(name => ['locked ' + name, 'locked ' + name + ' existing'])]) {
    await t.test(scenario, async () => {
      const { project, canvas } = await store.createProject({ name: scenario });
      const framed = scenario.includes('seedance') || scenario === 'locked conflict';
      const count = scenario === 'supported' ? 2 : framed ? 3 : 4;
      const concurrency = scenario.includes('pool 3') ? 3 : scenario.includes('pool 2') || scenario === 'locked failed' ? 2 : 1;
      const shared = scenario === 'shared';
      const downstream = scenario === 'downstream';
      const implicit = scenario === 'locked fresh' || scenario === 'locked existing' || scenario.includes('pool');
      const exclusive = scenario === 'locked exclusive';
      const locked = scenario.startsWith('locked');
      if (locked) await store.updateProject(project.id, {
        entities: [{ id: 'actor', name: 'Actor', kind: 'character', description: '', visualPrompt: '', refNodeId: 'sheet' }],
      });
      const image = (id: string, batchCount = 1): CanvasNode => ({
        id, type: 'image', position: { x: 0, y: 0 },
        data: { nodeType: 'image', label: id, prompt: id, status: 'idle', batchCount },
      });
      const sources = [image('sheet', count)];
      if (scenario.endsWith('existing')) {
        sources[0].data.outputAssets = [await store.saveAssetBuffer(project.id, {
          filename: 'old.png', kind: 'image', buffer: makeValidPng(99),
        })];
      }
      const unused = Array.from({ length: concurrency - 1 }, (_, i) => image('unused' + i));
      sources.unshift(...unused);
      const other = image('other');
      if (implicit || scenario === 'locked failed') other.data.model = 'opendesign:editable';
      if (scenario === 'locked text only') other.data.model = 'opendesign:picture';
      const frame = makeValidPng(77);
      if (framed) {
        other.type = other.data.nodeType = 'video';
        other.data.model = 'opendesign:' + (scenario === 'locked conflict' ? 'magi-2' : seedance);
        if (!scenario.includes('implicit')) other.data.mode = 'image-to-video';
        other.data.inputAssets = [await store.saveAssetBuffer(project.id, {
          filename: 'frame.png', kind: 'image', buffer: frame,
        })];
      }
      if (scenario !== 'locked') sources.push(other);
      if (downstream) sources.push(image('extra'), image('final'));
      await store.updateCanvas(project.id, canvas.id, {
        consistencyLock: { locked, characterIds: locked ? ['actor'] : [] },
        nodes: [...sources, {
          id: 'video', type: 'video', position: { x: 500, y: 0 },
          data: { nodeType: 'video', status: 'idle', label: 'Video', model: 'opendesign:magi-2',
            mode: 'reference-to-video', prompt: 'walk' },
        }],
        edges: scenario === 'locked' ? [] : [{ id: 'refs', source: 'sheet', target: 'video' },
          ...unused.map(({ id }) => ({ id, source: id, target: 'video' })),
          ...(exclusive ? [{ id: 'other-ref', source: 'other', target: 'video' }] : []),
          ...(downstream ? [{ id: 'clip', source: 'video', target: 'final' },
            { id: 'extra', source: 'extra', target: 'final' }] : []),
          ...(shared ? [{ id: 'reuse', source: 'sheet', target: 'other' }] : [])],
      });
      const freshImages: Buffer[] = [];
      const calls: string[] = [];
      let references: readonly string[] | undefined;
      state.videoTasks.length = 0;
      const executor = new WorkflowExecutor(store, {
        acceptsConsistencyImages: adapter.acceptsConsistencyImages,
        generateVideo: adapter.generateVideo,
        generateText: adapter.generateText,
        generateAudio: adapter.generateAudio,
        validateMediaBindings: (nodes, ...args) =>
          adapter.validateMediaBindings(nodes.filter(node => node.type === 'video'), ...args),
        async generateImage({ prompt, imagePaths, consistencyImagePaths }) {
          calls.push(prompt);
          if (prompt === 'other') references = consistencyImagePaths;
          if (shared && prompt === 'other') assert.equal(imagePaths?.length, count);
          if (prompt === 'sheet' && scenario === 'locked failed') throw new Error('sheet failed');
          const buffer = makeValidPng(calls.length);
          if (prompt === 'sheet') freshImages.push(buffer);
          return { model: 'mock', outputs: [{ buffer, mimeType: 'image/png' }] };
        },
      });
      const run = executor.runWorkflow(project.id, canvas.id, {
        all: true, stopOnError: scenario === 'stop', concurrency: locked ? concurrency : undefined,
      });
      if (scenario === 'stop') {
        await assert.rejects(run, /最多支持 2 张/);
        assert.deepEqual(calls, []);
        return;
      }
      const result = await run;
      const data = (id: string) => result.canvas.nodes.find(node => node.id === id)!.data;
      assert.ok(!calls.some(prompt => prompt.startsWith('unused')));
      if (framed || scenario === 'locked failed' || scenario === 'locked text only') {
        assert.match(data('video').errorMessage ?? '', /最多支持 2 张/);
        if (scenario === 'locked conflict') {
          assert.match(result.job.error ?? '', /other.*首帧或尾帧与参考图混用/);
          assert.equal(state.videoTasks.length, 0);
          return;
        }
        assert.equal(data('other').status, 'completed', result.job.error);
        if (scenario === 'locked failed') return assert.equal(data('sheet').status, 'error');
        if (scenario === 'locked text only') return assert.deepEqual(calls, ['other']);
        assert.equal(state.videoTasks.length, 1);
        assert.deepEqual(state.videoTasks[0].images?.map(i => i.role), ['first_frame', 'reference', 'reference', 'reference']);
        assert.deepEqual(state.videoTasks[0].images?.map(i => state.uploads.get(i.asset_id)),
          [frame, ...freshImages].map(buffer => buffer.toString('base64')));
        return;
      }
      if (!locked || implicit) assert.equal(data('other').status, 'completed', result.job.error);
      if (exclusive) assert.deepEqual(calls, []);
      if (implicit) {
        assert.equal(references?.length, count);
        const fresh = data('sheet').outputAssets ?? [];
        assert.deepEqual(references, await Promise.all(fresh.map(asset =>
          store.resolveAssetAbsolutePath(project.id, asset.relativePath))));
      }
      if (downstream) {
        assert.deepEqual(calls, ['other']);
        assert.ok(result.job.nodeFailures?.some(f => f.nodeId === 'final' && f.reason === 'skipped'));
      }
      assert.equal(calls.filter(prompt => prompt === 'sheet').length, shared || implicit || count === 2 ? count : 0);
      if (count === 2) {
        assert.equal(result.job.status, 'completed', result.job.error);
        assert.equal(state.videoTasks[0].images?.length, 2);
      } else {
        assert.equal(result.job.status, 'error');
        assert.match(result.job.error ?? '', /Video.*最多支持 2 张/);
        if (!shared && !implicit) assert.equal(data('sheet').outputAssets?.length ?? 0, 0);
        assert.equal(data('video').status, 'error');
        assert.match(data('video').errorMessage ?? '', /最多支持 2 张/);
        assert.ok(result.job.nodeFailures?.some(f => f.nodeId === 'video' && f.reason !== 'skipped'));
        assert.equal(state.videoTasks.length, 0);
      }
    });
  }
});
