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
  await signIn();
  const store = new ProjectStore(path.join(home, 'projects'));
  const adapter = createWorkflowProviderAdapter(providers);
  for (const scenario of ['independent', 'shared', 'locked', 'locked fresh', 'locked existing', 'locked exclusive',
    'downstream', 'supported', 'stop']) {
    await t.test(scenario, async () => {
      const { project, canvas } = await store.createProject({ name: scenario });
      const count = scenario === 'supported' ? 2 : 4;
      const shared = scenario === 'shared';
      const downstream = scenario === 'downstream';
      const implicit = scenario === 'locked fresh' || scenario === 'locked existing';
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
      if (scenario === 'locked existing') {
        sources[0].data.outputAssets = [await store.saveAssetBuffer(project.id, {
          filename: 'old.png', kind: 'image', buffer: makeValidPng(99),
        })];
      }
      if (scenario !== 'locked') sources.push(image('other'));
      if (downstream) sources.push(image('extra'), image('final'));
      await store.updateCanvas(project.id, canvas.id, {
        consistencyLock: { locked, characterIds: locked ? ['actor'] : [] },
        nodes: [...sources, {
          id: 'video', type: 'video', position: { x: 500, y: 0 },
          data: { nodeType: 'video', status: 'idle', label: 'Video', model: 'opendesign:magi-2',
            mode: 'reference-to-video', prompt: 'walk' },
        }],
        edges: scenario === 'locked' ? [] : [{ id: 'refs', source: 'sheet', target: 'video' },
          ...(exclusive ? [{ id: 'other-ref', source: 'other', target: 'video' }] : []),
          ...(downstream ? [{ id: 'clip', source: 'video', target: 'final' },
            { id: 'extra', source: 'extra', target: 'final' }] : []),
          ...(shared ? [{ id: 'reuse', source: 'sheet', target: 'other' }] : [])],
      });
      const calls: string[] = [];
      let references: readonly string[] | undefined;
      state.videoTasks.length = 0;
      const executor = new WorkflowExecutor(store, {
        generateVideo: adapter.generateVideo,
        generateText: adapter.generateText,
        generateAudio: adapter.generateAudio,
        validateMediaBindings: (nodes, ...args) =>
          adapter.validateMediaBindings(nodes.filter(node => node.type === 'video'), ...args),
        async generateImage({ prompt, imagePaths, consistencyImagePaths }) {
          calls.push(prompt);
          if (prompt === 'other') references = consistencyImagePaths;
          if (shared && prompt === 'other') assert.equal(imagePaths?.length, count);
          return { model: 'mock', outputs: [{ buffer: makeValidPng(calls.length), mimeType: 'image/png' }] };
        },
      });
      const run = executor.runWorkflow(project.id, canvas.id, {
        all: true, stopOnError: scenario === 'stop', concurrency: locked ? 1 : undefined,
      });
      if (scenario === 'stop') {
        await assert.rejects(run, /最多支持 2 张/);
        assert.deepEqual(calls, []);
        return;
      }
      const result = await run;
      const data = (id: string) => result.canvas.nodes.find(node => node.id === id)!.data;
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
