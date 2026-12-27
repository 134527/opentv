import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { imageInputSnapshot } from '../shared/rejected-image.ts';
import { toAssetRef } from '../server/projects/asset-paths.ts';
import { NodeValidationError } from '../shared/node-validation.ts';
import { ModelUnavailableError, VideoPendingError } from '../server/providers/errors.ts';
import { checkCompatibleLimits } from '../server/providers/provider-support.ts';
import { compatibleCatalog } from '../shared/compatible-capabilities.ts';
import { ProjectStore } from '../server/projects/store.ts';
import { WorkflowExecutor, type ProviderGatewayLike } from '../server/workflows/executor.ts';
import { createOpenDesignTaskFailureError, OpenDesignMediaError, VideoSubmissionUnknownError } from '../server/providers/opendesign.ts';
import { formatUserError } from '../web/src/utils/errorDisplay.ts';
import { canvasFixture, loadUi } from './helpers/agent-context-fixture.ts';
import { VALID_MP4_BUFFER, VALID_PNG_BUFFER } from './fixtures/media.ts';

async function fixture(t: TestContext, type: 'image' | 'video', batchCount = 1) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'workflow-failures-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ProjectStore(root);
  const { project, canvas } = await store.createProject({ name: 'Station' });
  const ids = [project.id, canvas.id] as const;
  await store.addNode(...ids, { type, id: 'shot', data: {
    batchCount, prompt: 'Train', mode: type === 'video' ? 'text-to-video' : 'text-to-image',
  } });
  const unexpected = async () => { throw new Error('Unexpected generation'); };
  const providers: ProviderGatewayLike = {
    generateVideo: unexpected, generateImage: unexpected, generateText: unexpected, generateAudio: unexpected,
  };
  const executor = new WorkflowExecutor(store, providers);
  const run = async () => {
    await assert.rejects(executor.runWorkflow(...ids, { all: true }));
    return executor.listJobs().find(j => j.kind === 'workflow')!;
  };
  return { root, store, ids, providers, run, executor };
}

async function compatibleWorkflow(t: TestContext, count: number, discovery: boolean) {
  const { store, ids, providers, executor } = await fixture(t, 'image', count);
  const [model] = compatibleCatalog({ providerId: 'studio', baseUrl: 'https://studio.invalid/v1' },
    new Map([['clip', { modality: 'video', supportsReferenceImages: true, maxInputImages: discovery ? undefined : 1 }]]));
  if (discovery) {
    assert.equal(model.compatible?.declared.maxInputImages, undefined);
    assert.equal(model.capabilities?.maxInputImages, 1);
  }
  const images: string[] = [];
  const videos: string[][] = [];
  providers.validateMediaBindings = async (nodes, _, contexts) => {
    for (const node of nodes) {
      const inputs = contexts?.get(node.id)?.videoInputs;
      if (inputs && node.data.model === 'clip') checkCompatibleLimits(model, inputs);
    }
  };
  providers.generateImage = async ({ prompt }) => {
    images.push(prompt);
    return { model: 'mock', outputs: [{ buffer: VALID_PNG_BUFFER, mimeType: 'image/png' }] };
  };
  providers.generateVideo = async ({ referenceImagePaths }) => {
    videos.push(referenceImagePaths ?? []);
    return { model: 'mock', outputs: [{ buffer: VALID_MP4_BUFFER, mimeType: 'video/mp4' }] };
  };
  const addVideo = (id: string) => store.addNode(...ids, { type: 'video', id, data: {
    prompt: 'Travel', model: id, providerId: 'studio', mode: 'reference-to-video',
  } });
  await addVideo('clip');
  const edges = [{ id: 'link', source: 'shot', target: 'clip' }];
  await store.updateCanvas(...ids, { edges });
  const run = (stopOnError: boolean, concurrency?: number) => executor.runWorkflow(...ids, { all: true, stopOnError, concurrency });
  return { run, images, videos, store, ids, addVideo, edges, providers };
}

for (const discovery of [false, true]) for (const stop of [true, false]) {
  test(`compatible video rejects four planned images before dispatch (discovery=${discovery}, stop=${stop})`, async t => {
    const { run, images, videos, store, ids, edges } = await compatibleWorkflow(t, 4, discovery);
    await store.addNode(...ids, { type: 'image', id: 'other', data: { prompt: 'Other' } });
    await store.addNode(...ids, { type: 'video', id: 'next', data: { prompt: 'Next', mode: 'video-to-video' } });
    await store.updateCanvas(...ids, { edges: [...edges, { id: 'follow', source: 'clip', target: 'next' }] });
    const message = /clip supports at most 1 input images/;
    if (stop) {
      await assert.rejects(run(stop), { name: 'ModelUnavailableError', modelId: 'clip', message });
    } else {
      const { canvas, job } = await run(stop);
      assert.match(canvas.nodes.find(n => n.id === 'clip')!.data.errorMessage ?? '', message);
      assert.equal(job.status, 'error');
      assert.equal(job.nodeFailures?.find(f => f.nodeId === 'next')?.reason, 'skipped');
      assert.equal(canvas.nodes.find(n => n.id === 'next')!.data.status, 'error');
      assert.equal(canvas.nodes.find(n => n.id === 'other')!.data.status, 'completed');
    }
    assert.deepEqual(images, stop ? [] : ['Other']);
    assert.deepEqual(videos, []);
  });

  test(`compatible video accepts one planned image (discovery=${discovery}, stop=${stop})`, async t => {
    const { run, images, videos } = await compatibleWorkflow(t, 1, discovery);
    assert.equal((await run(stop)).job.status, 'completed');
    assert.equal(images.length, 1);
    assert.equal(videos[0].length, 1);
  });
}

test('unrelated model availability errors do not prune planned inputs', async t => {
  const { run, images, providers } = await compatibleWorkflow(t, 1, false);
  providers.validateMediaBindings = async nodes => {
    if (nodes.some(node => node.type === 'video')) throw new ModelUnavailableError('clip', 'Unavailable');
  };
  const { job } = await run(false);
  assert.match(job.error ?? '', /Unavailable/);
  assert.equal(images.length, 1);
});

for (const concurrency of [2, 3]) for (const prior of [false, true]) {
  test(`image receives the fresh locked character after staggered completion (concurrency=${concurrency}, prior=${prior})`, async t => {
    const { run, providers, store, ids, edges, videos } = await compatibleWorkflow(t, 4, false);
    const old = prior ? toAssetRef(await store.saveAssetBuffer(ids[0], {
      filename: 'old.png', kind: 'image', buffer: VALID_PNG_BUFFER,
    })) : undefined;
    await store.addNode(...ids, { type: 'image', id: 'actor', data: { prompt: 'Actor', outputAssets: old && [old] } });
    if (concurrency === 3) await store.addNode(...ids, { type: 'image', id: 'slow', data: { prompt: 'Slow' } });
    await store.addNode(...ids, { type: 'image', id: 'scene', data: { prompt: 'Scene' } });
    await store.updateProject(ids[0], { entities: [{ id: 'hero', kind: 'character', name: 'Hero',
      description: '', visualPrompt: '', refNodeId: 'actor' }] });
    await store.updateCanvas(...ids, { edges, consistencyLock: { locked: true, characterIds: ['hero'] } });

    // Keep the other workers busy until Scene starts, so Actor frees the first slot.
    const scene = Promise.withResolvers<void>();
    const calls = new Map<string, string[]>();
    providers.generateImage = async ({ prompt, consistencyImagePaths }) => {
      calls.set(prompt, consistencyImagePaths ?? []);
      if (prompt === 'Scene') scene.resolve();
      if (prompt === 'Train' || prompt === 'Slow') await scene.promise;
      return { model: 'mock', outputs: [{ buffer: VALID_PNG_BUFFER, mimeType: 'image/png' }] };
    };
    const { canvas, job } = await run(false, concurrency);
    const fresh = canvas.nodes.find(n => n.id === 'actor')!.data.outputAssets?.[0];
    assert.ok(fresh && fresh.relativePath !== old?.relativePath);
    const reference = await store.resolveAssetAbsolutePath(ids[0], fresh.relativePath);
    assert.deepEqual(calls.get('Scene'), [reference]);
    if (concurrency === 3) assert.deepEqual(calls.get('Slow'), [reference]);
    assert.match(job.error ?? '', /clip supports at most 1 input images/);
    assert.equal(calls.has('Train'), false);
    assert.deepEqual(videos, []);
  });
}

test('valid video retains a shared image and a fresh locked reference after a limit failure', async t => {
  const { run, videos, images, store, ids, edges, addVideo } = await compatibleWorkflow(t, 1, true);
  await addVideo('wide');
  await store.addNode(...ids, { type: 'image', id: 'extra', data: { prompt: 'Extra', batchCount: 4 } });
  const old = toAssetRef(await store.saveAssetBuffer(ids[0], {
    filename: 'old.png', kind: 'image', buffer: VALID_PNG_BUFFER,
  }));
  await store.addNode(...ids, { type: 'image', id: 'actor', data: { prompt: 'Actor', outputAssets: [old] } });
  await store.updateProject(ids[0], { entities: [{ id: 'hero', kind: 'character', name: 'Hero',
    description: '', visualPrompt: '', refNodeId: 'actor' }] });
  await store.updateCanvas(...ids, { edges: [...edges, { id: 'shared', source: 'shot', target: 'wide' },
    { id: 'exclusive', source: 'extra', target: 'clip' }],
    consistencyLock: { locked: true, characterIds: ['hero'] } });
  const { canvas, job } = await run(false);
  assert.match(job.error ?? '', /clip supports at most 1 input images/);
  assert.equal(images.length, 2);
  assert.equal(videos.length, 1);
  assert.equal(videos[0].length, 2);
  assert.ok(!videos[0].some(file => file.endsWith(old.relativePath)));
  for (const id of ['shot', 'actor']) {
    const asset = canvas.nodes.find(n => n.id === id)!.data.outputAssets![0];
    assert.ok(videos[0].some(file => file.endsWith(asset.relativePath)));
  }
});

for (const type of ['image', 'video'] as const) {
  for (const [count, failAt] of [[2, 2], [2, 1], [1, 1]]) {
    test(type + ' batch of ' + count + ' rejected at item ' + failAt, async t => {
      const { root, store, ids, providers, run, executor } = await fixture(t, type, count);
      let calls = 0;
      providers.generateImage = providers.generateVideo = async () => {
        if (++calls === failAt) throw new OpenDesignMediaError(type, 402, 'insufficient_balance');
        const output = type === 'video' ? { buffer: VALID_MP4_BUFFER, mimeType: 'video/mp4' }
          : { buffer: VALID_PNG_BUFFER, mimeType: 'image/png' };
        return { outputs: [output], model: 'mock' };
      };
      const job = await run();
      assert.equal(calls, failAt);
      const node = (await store.getCanvas(...ids)).nodes[0];
      assert.equal(node.data.status, 'error');
      const assets = await store.listAssets(ids[0]);
      assert.equal(assets.filter(a => a.source === 'generated' && a.nodeId === 'shot').length, failAt - 1);
      const expected = failAt === 2 ? 2 : 0;
      assert.equal(executor.getJob(node.data.lastJobId!)?.batchWarning, expected);
      assert.equal(job.nodeFailures?.[0].batchWarning, expected);
      assert.equal(job.nodeFailures?.[0].reason, 'balance');
      const reopened = new ProjectStore(root);
      const saved = (await reopened.getCanvas(...ids)).nodes[0].data;
      assert.equal(saved.batchWarning ?? 0, expected);
    });
  }
}

for (const outcome of ['failed', 'rejected', 'timeout'] as const) test('video order ' + outcome, async t => {
  const { store, ids, providers, run } = await fixture(t, 'video');
  const frame = toAssetRef(await store.saveAssetBuffer(ids[0], {
    filename: 'frame.png', kind: 'image', role: 'first_frame', buffer: VALID_PNG_BUFFER,
  }));
  await store.updateNode(...ids, 'shot', { data: { mode: 'image-to-video', inputAssets: [frame] } });
  const canvas = await store.getCanvas(...ids);
  const imageInputs = imageInputSnapshot(canvas, canvas.nodes[0]);
  assert.ok(imageInputs);
  await store.addProjectCost(ids[0], 0, { id: 'order', jobId: 'old', taskId: 'task', canvasId: ids[1], nodeId: 'shot',
    accountHash: 'fixture', status: outcome === 'timeout' ? 'failed' : 'pending', waitTimedOut: outcome === 'timeout',
    imageInputs, take: { id: 'take', createdAt: 'now', prompt: 'Train', mode: 'image-to-video' } });
  providers.recoverVideo = async (_order, update) => {
    await update('failed', 0, undefined, outcome === 'rejected' ? 'input_image_rejected' : undefined);
    return undefined;
  };
  const job = await run();
  const node = (await store.getCanvas(...ids)).nodes[0];
  if (outcome === 'rejected') {
    assert.equal(node.data.errorCode, 'input_image_rejected');
    assert.equal(node.data.rejectedImage?.key, imageInputs.key);
  }
  assert.equal(job.nodeFailures?.[0].reason, outcome === 'timeout' ? 'order' : outcome === 'rejected' ? 'policy' : 'other');
  assert.equal(job.nodeFailures?.[0].taskId, 'task');
});

for (const [label, error, reason] of [
  ['timeout', new Error('Network timeout'), 'network'],
  ['unknown charge', new VideoSubmissionUnknownError(), 'order'],
  ['unconfirmed submission', new OpenDesignMediaError('video', 409, 'request_state_unknown'), 'order'],
] as const) {
  test('a saved first video cannot hide a later ' + label, async t => {
    const { store, ids, providers, run } = await fixture(t, 'video', 2);
    let calls = 0;
    providers.generateVideo = async input => {
      if (++calls === 2) throw error;
      await input.onReceipt!({ taskId: 'first', status: 'succeeded', modelId: 'video', accountHash: 'fixture' });
      return { outputs: [{ buffer: VALID_MP4_BUFFER, mimeType: 'video/mp4' }], model: 'video' };
    };
    const job = await run();
    assert.equal(calls, 2);
    assert.equal((await store.getProject(ids[0])).videoOrders?.[0].status, 'saved');
    assert.equal((await store.getCanvas(...ids)).nodes[0].data.takeHistory?.length, 1);
    assert.equal(job.nodeFailures?.[0].reason, reason);
    assert.equal(job.nodeFailures?.[0].batchWarning, 2);
  });
}

test('missing input keeps the original idle status, generic validation is not missing input', async t => {
  const { store, ids, providers, executor } = await fixture(t, 'image');
  await store.addNode(...ids, { id: 'missing', type: 'image', data: { mode: 'image-to-image', prompt: 'No source' } });
  providers.generateImage = async () => { throw new NodeValidationError('Unrecognized option'); };
  const { canvas, job } = await executor.runWorkflow(...ids, { all: true, stopOnError: false });
  assert.equal(canvas.nodes.find(n => n.id === 'missing')!.data.status, 'idle');
  assert.deepEqual(Object.fromEntries(job.nodeFailures!.map(f => [f.nodeId, f.reason])), { missing: 'input', shot: 'other' });
});

test('an ambiguous first dispatch still warns and does not invent a cause', async t => {
  const { run, providers } = await fixture(t, 'image', 4);
  providers.generateImage = async () => { throw new Error('Unexpected response'); };
  const job = await run();
  assert.equal(job.nodeFailures?.[0].reason, 'other');
  assert.equal(job.nodeFailures?.[0].batchWarning, 4);
});

test('a later single-node failure replaces a prior skip without consulting job history', async t => {
  const { ids, store, providers, executor } = await fixture(t, 'image', 2);
  await store.updateNode(...ids, 'shot', { data: { status: 'error', batchWarning: 0 } });
  providers.generateImage = async () => { throw new Error('Network timeout'); };
  await assert.rejects(executor.runNode(...ids, 'shot'), /Network timeout/);
  assert.equal((await store.getCanvas(...ids)).nodes[0].data.batchWarning, 2);
});

for (const status of ['saved', 'failed'] as const) test(status + ' historical timeout does not explain unrelated validation', async t => {
  const { ids, store, run, executor } = await fixture(t, 'video');
  await store.addProjectCost(ids[0], 0, { id: 'old', taskId: 'stale', canvasId: ids[1], nodeId: 'shot',
    accountHash: 'fixture', status, waitTimedOut: true,
    take: { id: 'old', createdAt: 'now', prompt: 'Train', mode: 'image-to-video' } });
  t.mock.method(executor, 'runNode', async () => { throw new NodeValidationError('Node busy'); });
  const job = await run();
  assert.equal(job.nodeFailures?.[0].reason, 'other');
  assert.equal(job.nodeFailures?.[0].taskId, undefined);
});

test('a skipped batch with an earlier job has no charge warning after jobs expire', async t => {
  const { ids, store, providers, executor } = await fixture(t, 'image', 2);
  await store.addNode(...ids, { id: 'next', type: 'image', data: {
    lastJobId: 'older', batchCount: 3, prompt: 'Next', mode: 'image-to-image',
  } });
  await store.updateCanvas(...ids, { edges: [{ id: 'e', source: 'shot', target: 'next' }] });
  providers.generateImage = async () => { throw new Error('Timeout'); };
  const { job } = await executor.runWorkflow(...ids, { all: true, stopOnError: false });
  assert.equal(job.nodeFailures?.find(f => f.nodeId === 'next')?.reason, 'skipped');
  const data = (await store.getCanvas(...ids)).nodes.find(n => n.id === 'next')!.data;
  assert.equal(data.batchWarning, 0);
});

test('local rejection before taking ownership cannot inherit a previous batch warning', async t => {
  const { ids, store, providers, executor } = await fixture(t, 'video', 2);
  const frame = await store.saveAssetBuffer(ids[0], {
    filename: 'frame.png', kind: 'image', role: 'first_frame', buffer: VALID_PNG_BUFFER,
  });
  await store.updateNode(...ids, 'shot', { data: {
    mode: 'image-to-video', inputAssets: [frame], lastJobId: 'older',
    rejectedImage: { key: JSON.stringify([JSON.stringify([null, frame.relativePath])]) },
  } });
  let calls = 0;
  providers.generateVideo = async () => { calls++; throw new Error('Unexpected generation'); };
  await assert.rejects(executor.runNode(...ids, 'shot'), { code: 'input_image_rejected' });
  assert.equal(calls, 0);
  const data = (await store.getCanvas(...ids)).nodes[0].data;
  assert.equal(data.lastJobId, 'older');
  assert.equal(data.batchWarning, 0);
});

test('late running saves retain the server charge decision after the job expires', async t => {
  const { ids, store, providers, executor, run } = await fixture(t, 'image', 2);
  providers.generateImage = async () => { throw new OpenDesignMediaError('image', 402, 'insufficient_balance'); };
  await run();
  const current = await store.getCanvas(...ids);
  const incoming = structuredClone(current.nodes);
  incoming[0].data.status = 'running';
  incoming[0].data.batchWarning = 2;
  const [merged] = executor.mergeClientCanvasNodes(current, incoming);
  assert.equal(merged.data.status, 'error');
  assert.equal(merged.data.batchWarning, 0);
});

for (const [code, reason, cost, warning] of [
  ['input_image_rejected', 'policy', undefined, 0],
  ['insufficient_balance', 'balance', 0, 0],
  ['input_image_rejected', 'policy', 0.1, 2],
  ['internal_error', 'other', undefined, 2],
] as const) test(`poll failure ${code} with actual cost ${cost}`, async t => {
  const { store, ids, providers, run } = await fixture(t, 'video', 2);
  let calls = 0;
  providers.generateVideo = async input => {
    calls++;
    const receipt = { taskId: 'polled', accountHash: 'fixture', modelId: 'video' };
    await input.onReceipt!({ ...receipt, status: 'pending' });
    await input.onReceipt!({ ...receipt, status: 'failed', actualCostUsd: cost });
    throw createOpenDesignTaskFailureError('video', 'failed', { code });
  };
  const job = await run();
  assert.equal(calls, 1);
  assert.equal((await store.getCanvas(...ids)).nodes[0].data.batchWarning, warning);
  assert.equal(job.nodeFailures?.[0].batchWarning, warning);
  assert.equal(job.nodeFailures?.[0].reason, reason);
});

for (const superseded of [false, true]) test('saving a recovered take with superseded = ' + superseded, async t => {
  const { store, ids, providers, executor } = await fixture(t, 'video', 2);
  const videoOrderCheck = { jobId: 'new', orderId: superseded ? 'active' : 'old' };
  await store.updateNode(...ids, 'shot', { data: { status: 'error', lastJobId: 'new', batchWarning: 2, videoOrderCheck } });
  await store.addProjectCost(ids[0], 0, { id: 'old', taskId: 'old', canvasId: ids[1], nodeId: 'shot',
    accountHash: 'fixture', status: 'pending', supersededBy: superseded ? 'new' : undefined,
    take: { id: 'take', createdAt: 'now', prompt: 'Train', mode: 'text-to-video' } });
  providers.recoverVideo = async () => VALID_MP4_BUFFER;
  await executor.recoverVideoOrder(ids[0], 'old');
  const { data } = (await store.getCanvas(...ids)).nodes[0];
  assert.equal(data.takeHistory?.length, 1);
  assert.equal(data.status, superseded ? 'error' : 'completed');
  assert.equal(data.batchWarning, superseded ? 2 : undefined);
  assert.deepEqual(data.videoOrderCheck, superseded ? videoOrderCheck : undefined);
});

test('downstream batch warnings clear while the first level runs', async t => {
  const { store, ids, providers, executor } = await fixture(t, 'image');
  await store.addNode(...ids, { id: 'next', type: 'image', data: { prompt: 'Next', mode: 'image-to-image' } });
  await store.updateNode(...ids, 'next', { data: { status: 'error', errorMessage: 'timeout', batchWarning: 2 } });
  await store.updateCanvas(...ids, { edges: [{ id: 'e', source: 'shot', target: 'next' }] });
  let warning: number | undefined = -1;
  providers.generateImage = async () => {
    warning = (await store.getCanvas(...ids)).nodes.find(n => n.id === 'next')!.data.batchWarning;
    throw new Error('stop');
  };
  await assert.rejects(executor.runWorkflow(...ids, { all: true }));
  assert.equal(warning, undefined);
});

for (const scope of ['node', 'workflow']) test(scope + ' clears the warning optimistically and restores it on validation failure', async t => {
  const { store, api, ApiError } = await loadUi(t);
  const shot = { id: 'shot', type: 'image', position: { x: 0, y: 0 }, data: {
    label: 'Shot', nodeType: 'image', prompt: 'Train', status: 'error', mode: 'text-to-image', batchCount: 2,
    errorMessage: 'Network timeout', batchWarning: 2, model: 'local/minimax-h3-image', providerId: 'local-minimax-h3',
  } };
  store.setState({ activeProjectId: 'p', activeCanvasId: 'a', projects: [{ id: 'p' }], pushToast: () => {},
    canvases: { 'p:a': { ...canvasFixture(), nodes: [shot] } } });
  const data = () => store.getState().canvases['p:a'].nodes[0].data;
  let warning: number | undefined = -1;
  api.saveCanvas = async (_: string, doc: unknown) => doc;
  api.runNode = api.runWorkflow = async () => {
    warning = data().batchWarning;
    throw new ApiError('Missing input', 400, { code: 'node_validation_error' });
  };
  if (scope === 'node') await store.getState().runNode('shot');
  else await store.getState().runWorkflow({ all: true });
  assert.equal(warning, undefined);
  assert.equal(data().batchWarning, 2);
  assert.equal(data().status, 'error');
});

test('upstream skips are localized and ordinary timeout guidance stays intact', () => {
  const skipped = '上游节点未完成，已跳过。请先重试失败的上游节点。';
  assert.equal(formatUserError(skipped, 'zh-CN'), skipped);
  assert.match(formatUserError(skipped, 'en-US'), /upstream node/i);
  assert.match(formatUserError(skipped, 'ja-JP'), /上流/);
  assert.match(formatUserError(skipped, 'ko-KR'), /노드/);
  assert.match(formatUserError('timeout', 'zh-CN'), /请点击重试/);
  assert.match(formatUserError('timeout', 'en-US'), /Please try again/);
});

for (const via of ['check', 'workflow']) test('first video refused after timeout via ' + via, async t => {
  const { store, ids, providers, executor, run } = await fixture(t, 'video', 2);
  let submissions = 0;
  providers.generateVideo = async input => {
    submissions++;
    await input.onReceipt!({ taskId: 'first', modelId: 'video', accountHash: 'fixture', status: 'pending', waitTimedOut: true });
    throw new VideoPendingError('first', true);
  };
  providers.recoverVideo = async (_order, update) => {
    await update('failed', 0, undefined, 'input_image_rejected');
    return undefined;
  };
  await run();
  const [order] = (await store.getProject(ids[0])).videoOrders!;
  if (via === 'check') await executor.recoverVideoOrder(ids[0], order.id);
  else await assert.rejects(executor.runWorkflow(...ids, { all: true }));
  assert.equal(submissions, 1);
  assert.equal((await store.getCanvas(...ids)).nodes[0].data.batchWarning, 0);
});

for (const owner of ['current', 'current without first receipt', 'superseded', 'another job']) test('late failed order after workflow check with ' + owner, async t => {
  const { store, ids, providers, run } = await fixture(t, 'video', 2);
  let submissions = 0, checks = 0;
  providers.generateVideo = async input => {
    const receipt = { taskId: 'video-' + ++submissions, modelId: 'video', accountHash: 'fixture' };
    if (submissions === 1) {
      if (owner !== 'current without first receipt') await input.onReceipt!({ ...receipt, status: 'succeeded', actualCostUsd: 1 });
      return { outputs: [{ buffer: VALID_MP4_BUFFER, mimeType: 'video/mp4' }], model: 'video' };
    }
    await input.onReceipt!({ ...receipt, status: 'pending', waitTimedOut: true });
    throw new VideoPendingError(receipt.taskId, true);
  };
  providers.recoverVideo = async (order, update) => {
    assert.equal(order.taskId, 'video-2');
    if (++checks === 2) await update('failed', 0, undefined, 'input_image_rejected');
    return undefined;
  };
  await run();
  await run();
  const order = (await store.getProject(ids[0])).videoOrders!.at(-1)!;
  const read = async () => (await store.getCanvas(...ids)).nodes[0].data;
  const waiting = await read();
  assert.equal(waiting.status, 'waiting');
  assert.notEqual(waiting.lastJobId, order.jobId);
  if (owner === 'another job') await store.updateNode(...ids, 'shot', { data: { lastJobId: 'newer' } });
  if (owner === 'superseded') await store.addProjectCost(ids[0], 0, { ...order, supersededBy: 'replacement' });
  const before = await read();
  const restarted = new WorkflowExecutor(store, providers);
  assert.equal((await restarted.recoverVideoOrder(ids[0], order.id)).status, 'failed');
  assert.equal(submissions, 2);
  assert.equal(checks, 2);
  const after = await read();
  if (owner === 'superseded' || owner === 'another job') return assert.deepEqual(after, before);
  assert.equal(after.status, 'error');
  assert.equal(after.lastJobId, waiting.lastJobId);
  assert.equal(after.errorCode, 'input_image_rejected');
  assert.equal(after.batchWarning, 2);
  assert.equal(after.takeHistory?.length, 1);
});

for (const count of [1, 2]) test('an order arriving during preflight has ' + (count - 1) + ' earlier paid takes', async t => {
  const { executor, ids, providers, store } = await fixture(t, 'video', 2);
  let submissions = 0, checks = 0;
  providers.generateVideo = async input => {
    const receipt = { taskId: 'task-' + ++submissions, modelId: 'video', accountHash: 'fixture' };
    if (submissions < count) {
      await input.onReceipt!({ ...receipt, status: 'succeeded', actualCostUsd: 1 });
      return { outputs: [{ buffer: VALID_MP4_BUFFER, mimeType: 'video/mp4' }], model: 'video' };
    }
    await input.onReceipt!({ ...receipt, status: 'pending', waitTimedOut: true });
    throw new VideoPendingError(receipt.taskId, true);
  };
  providers.validateMediaBindings = async () => {
    providers.validateMediaBindings = undefined;
    if (count === 1) await store.updateNode(...ids, 'shot', { data: { batchCount: 1 } });
    await assert.rejects(executor.runNode(...ids, 'shot', { jobId: 'other' }), VideoPendingError);
    if (count === 1) await store.updateNode(...ids, 'shot', { data: { batchCount: 2 } });
  };
  providers.recoverVideo = async (order, update) => {
    checks++;
    assert.equal(order.id, 'other');
    await update('failed', 0, undefined, 'input_image_rejected');
    return undefined;
  };
  await assert.rejects(executor.runNode(...ids, 'shot', { jobId: 'check' }), { code: 'input_image_rejected' });
  assert.equal(submissions, count);
  assert.equal(checks, 1);
  const warning = count === 1 ? 0 : 2;
  assert.equal(executor.getJob('check')?.batchWarning, warning);
  assert.equal((await store.getCanvas(...ids)).nodes[0].data.batchWarning, warning);
});
