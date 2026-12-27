import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { ProjectStore } from '../server/projects/store.ts';
import { createWorkflowProviderAdapter } from '../server/providers/store.ts';
import { WorkflowExecutor } from '../server/workflows/executor.ts';
import { VALID_MP4_BUFFER as video } from './fixtures/media.ts';
import { providerId, request, setup, styles } from './fixtures/compatible-video-edit.ts';

async function plannedEdit(t: TestContext, batchCount: number, mode?: string) {
  const { service, posts, root } = await setup(t);
  const store = new ProjectStore(root);
  const { project, canvas } = await store.createProject({ name: 'Planned styles' });
  const ids = [project.id, canvas.id] as const;
  const source = await store.saveAssetBuffer(project.id, { kind: 'video', buffer: video, filename: 'clip.mp4' });
  const addImage = async (prompt: string, count = 1) => (await store.addNode(...ids, { type: 'image', data: {
    providerId, model: 'image-generator', prompt, batchCount: count,
  } })).node;
  const image = await addImage('Snow', batchCount);
  const { node: edit } = await store.addNode(...ids, { type: 'video', data: {
    providerId, model: 'one-style', mode, prompt: request.prompt, inputAssets: [source],
  } });
  await store.connectNodes(...ids, { source: image.id, target: edit.id });
  const gateway = createWorkflowProviderAdapter(service);
  const requests: Parameters<typeof gateway.generateImage>[0][] = [];
  t.mock.method(gateway, 'generateImage', async (input: Parameters<typeof gateway.generateImage>[0]) => {
    requests.push(input);
    return { providerId, model: 'image-generator', outputs: [{ buffer: styles[0], mimeType: 'image/png' }] };
  });
  const lock = async (ref: { refNodeId?: string; refAssetPath?: string }) => {
    await store.updateProject(ids[0], { entities: [{ id: 'hero', name: 'Hero', kind: 'character', description: '',
      visualPrompt: 'blue scarf', ...ref }] });
    await store.updateCanvas(...ids, { consistencyLock: { locked: true, characterIds: ['hero'] } });
  };
  return { ids, store, image, edit, source, requests, posts, gateway, addImage, lock, executor: new WorkflowExecutor(store, gateway) };
}

for (const mode of [request.mode, undefined]) {
  for (const stopOnError of [true, false]) {
    test(`reject a planned style batch before generation (mode=${mode}, stopOnError=${stopOnError})`, async t => {
      const { ids, executor, requests, posts, edit } = await plannedEdit(t, 4, mode);
      const run = executor.runWorkflow(...ids, { all: true, stopOnError });
      if (stopOnError) await assert.rejects(run, { name: 'NodeValidationError', message: /style images/ });
      else {
        const { job, canvas } = await run;
        assert.equal(job.status, 'error');
        assert.match(canvas.nodes.find(n => n.id === edit.id)!.data.errorMessage!, /style images/);
      }
      assert.equal(requests.length, 0);
      assert.equal(posts.length, 0);
    });
  }
}

for (const stopOnError of [true, false]) {
  test(`a single style reaches the edit alongside locked character text (stopOnError=${stopOnError})`, async t => {
    const { ids, store, executor, requests, posts, lock } = await plannedEdit(t, 1, stopOnError ? request.mode : undefined);
    const locked = await store.saveAssetBuffer(ids[0], { kind: 'image', buffer: styles[1], filename: 'hero.png' });
    await lock({ refAssetPath: locked.relativePath });
    assert.equal((await executor.runWorkflow(...ids, { all: true, stopOnError })).job.status, 'completed');
    assert.equal(requests.length, 1);
    const files = posts[0].getAll('reference_images') as File[];
    assert.equal(files.length, 1);
    assert.deepEqual(Buffer.from(await files[0].arrayBuffer()), styles[0]);
    assert.match(String(posts[0].get('prompt')), /blue scarf/);
  });
}

test('continuing preserves shared styles and independent work', async t => {
  const { ids, store, executor, requests, posts, image, edit, source, addImage } = await plannedEdit(t, 4, request.mode);
  const unused = await addImage('Ice');
  await store.connectNodes(...ids, { source: unused.id, target: edit.id });
  const { node: valid } = await store.addNode(...ids, { type: 'video', data: {
    providerId, model: 'many-styles', mode: request.mode, prompt: 'Winter', inputAssets: [source],
  } });
  await store.connectNodes(...ids, { source: image.id, target: valid.id });
  const independent = await addImage('Beach');
  const { job, canvas } = await executor.runWorkflow(...ids, { all: true, stopOnError: false });
  assert.equal(job.status, 'error');
  assert.equal(job.nodeFailures?.find(f => f.nodeId === unused.id)?.reason, 'skipped');
  assert.equal(canvas.nodes.find(n => n.id === independent.id)!.data.status, 'completed');
  assert.equal(requests.length, 5);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].getAll('reference_images').length, 4);
});

test('continuing keeps a planned style batch needed as a fresh locked reference', async t => {
  const { ids, store, executor, gateway, requests, image, lock } = await plannedEdit(t, 4);
  await lock({ refNodeId: image.id });
  await store.addNode(...ids, { type: 'video', data: {
    providerId, model: 'generate', mode: 'reference-to-video', prompt: 'Waves',
  } });
  const validate = gateway.validateMediaBindings;
  gateway.validateMediaBindings = (...args) => validate(args[0].filter(n => n.data.mode !== 'reference-to-video'),
    args[1], args[2], args[3]);
  const videoCall = t.mock.method(gateway, 'generateVideo', async () => ({
    model: 'generate', outputs: [{ buffer: video, mimeType: 'video/mp4' }],
  }));
  const { job } = await executor.runWorkflow(...ids, { all: true, stopOnError: false });
  assert.equal(job.status, 'error');
  assert.equal(requests.length, 4);
  assert.equal(videoCall.mock.callCount(), 1);
  assert.equal(videoCall.mock.calls[0].arguments[0]!.referenceImagePaths?.length, 4);
});

for (const concurrency of [2, 3]) {
  for (const existing of [false, true]) {
    test(`later images use the fresh locked sheet (concurrency=${concurrency}, existing=${existing})`, async t => {
      const { ids, store, executor, gateway, requests, edit, addImage, lock } = await plannedEdit(t, 4);
      if (concurrency === 3) {
        const slow = await addImage('Ice');
        await store.connectNodes(...ids, { source: slow.id, target: edit.id });
      }
      await addImage('Fast');
      const sheet = await addImage('Sheet', 4);
      await addImage('Later');
      if (existing) {
        const old = await store.saveAssetBuffer(ids[0], { kind: 'image', buffer: styles[1], filename: 'old.png' });
        await store.updateNode(...ids, sheet.id, { data: { outputAssets: [old] } });
      }
      await lock({ refNodeId: sheet.id });
      const generate = gateway.generateImage;
      gateway.generateImage = async input => {
        if (/Snow|Ice/.test(input.prompt)) await new Promise(resolve => setTimeout(resolve, 500));
        if (input.prompt.includes('Sheet')) await new Promise(resolve => setTimeout(resolve, 30));
        return generate(input);
      };
      const { canvas, job } = await executor.runWorkflow(...ids, { all: true, stopOnError: false, concurrency });
      assert.equal(job.status, 'error');
      const fresh = canvas.nodes.find(n => n.id === sheet.id)!.data.outputAssets ?? [];
      assert.equal(fresh.length, 4);
      const paths = await Promise.all(fresh.map(a => store.resolveAssetAbsolutePath(ids[0], a.relativePath)));
      assert.deepEqual(requests.find(r => r.prompt.includes('Later'))?.consistencyImagePaths, paths);
      const earlier = requests.filter(r => /Fast|Sheet/.test(r.prompt));
      assert.equal(earlier.filter(r => r.prompt.includes('Fast')).length, 1);
      assert.deepEqual(earlier.map(r => r.consistencyImagePaths?.length), Array(5).fill(existing ? 1 : 0));
      assert.equal(requests.length, 6);
    });
  }
}
