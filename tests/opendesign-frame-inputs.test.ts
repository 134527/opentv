import assert from 'node:assert/strict';
import { normalize } from 'node:path';
import { test } from 'node:test';
import { callOpenTvMcpTool, createDefaultMcpDeps } from '../server/mcp/tools.ts';
import { formatMediaInputDiagnostics } from '../shared/node-validation.ts';
import { makeValidPng, VALID_PNG_BUFFER } from './fixtures/media.ts';
import { createTv104Fixture, PLUS_MEDIA_MODELS } from './helpers/opendesign-workspace-fixture.ts';

for (const [source, batchCount, atlas] of [
  ['in', 4, 'implicit'], ['in', 4, 'keyless'], ['in', 2, 'keyless'], ['in', 4, 'configured'],
  ['omitted', 3], ['omitted', 2], ['saved', 1], ['in', 4], ['in', 2], ['first_frame', 4], ['first_frame', 1], ['locked', 4], ['locked', 1], ['wired', 1],
] as const) {
  const legacy = source === 'in';
  const omitted = source === 'omitted';
  const pair = legacy || source === 'first_frame';
  const modelId = atlas === 'configured' ? 'kwaivgi/kling-v3.0-pro/image-to-video' : 'frame-pair';
  const input = atlas === 'implicit' ? 'default HappyWan' : omitted ? 'omitted mode' : legacy ? `bare ${modelId} model with legacy in` : source;
  const route = atlas ? `${atlas} AtlasCloud` : 'OpenDesign';
  test(`${route} checks ${input} batch of ${batchCount} before generation`, async t => {
    const { studio, state } = await createTv104Fixture(t);
    const { store, providers, executor } = studio;
    state.plusModels = PLUS_MEDIA_MODELS.map(model => model.model === 'magi-2'
      ? { ...model, model: modelId, display_name: 'Frame Pair' } : model);
    if (atlas === 'implicit') state.plusModels = PLUS_MEDIA_MODELS.map(model => model.model === 'happywan'
      ? { ...model, capabilities: { ...model.capabilities, max_input_images: 4 } } : model);
    await providers.setActiveOpenDesignWorkspace('ws_plus');
    if (atlas === 'configured') await providers.upsertProvider({ id: 'atlascloud', apiKey: 'fixture-key', enabled: true });
    const { project, canvas } = await store.createProject({ name: 'Frame inputs' });
    const providerId = 'opendesign-account';
    await store.addNode(project.id, canvas.id, {
      id: 'video', type: 'video',
      data: { label: 'Video', status: 'idle',
        model: atlas === 'implicit' ? undefined : legacy ? modelId : 'opendesign:frame-pair',
        providerId: atlas ? 'atlascloud' : legacy ? undefined : providerId,
        mode: omitted ? undefined : pair ? 'first-last-frame' : 'image-to-video', prompt: 'waves' },
    });
    if (!pair && !omitted) {
      const saved = source === 'saved' ? await store.saveAssetBuffer(project.id, {
        filename: 'hero.png', kind: 'image', buffer: VALID_PNG_BUFFER,
      }) : undefined;
      await store.updateProject(project.id, { entities: [{ id: 'hero', name: 'Hero', kind: 'character',
        description: '', visualPrompt: '', refNodeId: source, refAssetPath: saved?.relativePath }] });
      await store.updateCanvas(project.id, canvas.id, { consistencyLock: { locked: true, characterIds: ['hero'] } });
    }
    for (const id of legacy || omitted ? [source] : [pair ? 'last_frame' : 'first_frame', source]) {
      await store.addNode(project.id, canvas.id, {
        id, type: 'image',
        data: { label: id, status: 'idle', providerId, model: 'opendesign:nano-banana-3',
          mode: 'text-to-image', prompt: id, batchCount: id === source ? batchCount : 1 },
      });
      if (id === 'locked') continue;
      const targetHandle = omitted ? 'in' : id === 'wired' || id === 'saved' ? 'ref_image' : id;
      await store.connectNodes(project.id, canvas.id, { source: id, target: 'video', targetHandle });
    }
    const deps = createDefaultMcpDeps({ projectsRoot: store.projectsRoot, configPath: providers.configPath });
    const result = await callOpenTvMcpTool('opentv_validate_canvas', { projectId: project.id, canvasId: canvas.id },
      { ...deps, providers, executor, skipToolCallTracking: true });
    const report = result.structuredContent as { valid: boolean; issues: Array<{ nodeId: string; code: string }> };
    const image = t.mock.method(providers, 'generateImage', async () => ({
      providerId, modelId: 'opendesign:nano-banana-3', outputs: [{ buffer: VALID_PNG_BUFFER, mimeType: 'image/png' }],
    }));
    const video = t.mock.method(providers, 'generateVideo');
    const run = executor.runWorkflow(project.id, canvas.id, { all: true });
    if (source === 'saved' || (batchCount > 2 && atlas !== 'configured')) {
      await assert.rejects(run, { code: 'video_frame_reference_conflict' });
      assert.equal(image.mock.callCount(), 0);
      assert.equal(video.mock.callCount(), 0);
      assert.equal(report.valid, false);
      assert.equal(report.issues[0].nodeId, 'video');
      assert.equal(report.issues[0].code, 'video_frame_reference_conflict');
      return;
    }
    await run;
    assert.equal(report.valid, true, JSON.stringify(report.issues));
    assert.equal(image.mock.callCount(), legacy ? batchCount : 2);
    const { nodes } = await store.getCanvas(project.id, canvas.id);
    const frame = (id: string, index = 0) => normalize(nodes.find(n => n.id === id)!.data.outputAssets![index].relativePath);
    assert.equal(video.mock.callCount(), 1);
    const [request] = video.mock.calls[0].arguments;
    assert.ok(String(request.image).endsWith(frame(legacy || omitted ? source : 'first_frame')));
    if (legacy) assert.ok(String(request.lastImage).endsWith(frame(source, 1)));
    else if (pair) assert.ok(String(request.lastImage).endsWith(frame('last_frame')));
    else if (omitted) {
      assert.equal(request.lastImage, undefined);
      assert.equal(request.referenceImages?.length, 2);
      for (const index of [0, 1]) assert.ok(String(request.referenceImages?.[index]).endsWith(frame(source, index)));
    } else {
      assert.equal(request.lastImage, undefined);
      assert.equal(request.referenceImages?.filter(path => String(path).endsWith(frame(source))).length, 1);
    }
    assert.equal(state.videoSubmissions.length, atlas === 'configured' ? 0 : 1);
    assert.equal(state.atlasSubmissions, atlas === 'configured' ? 1 : 0);
  });
}

for (const scenario of ['exclusive', 'shared', 'fail-fast', 'valid pair', 'within limit'] as const) {
  test(`OpenDesign checks catalog limits with a saved first frame (${scenario})`, async t => {
    const { studio, state } = await createTv104Fixture(t);
    const { store, providers, executor } = studio;
    const valid = scenario === 'valid pair';
    const shared = scenario === 'shared';
    const batchCount = valid || scenario === 'within limit' ? 1 : 4;
    const providerId = 'opendesign-account';
    state.plusModels = PLUS_MEDIA_MODELS.map(model => model.model === 'magi-2'
      ? { ...model, model: 'frame-pair', capabilities: { ...model.capabilities, max_input_images: 2 } }
      : model.model === 'happywan-lite' ? { ...model, model: 'wide', capabilities: { ...model.capabilities, max_input_images: 4 } } : model);
    await providers.setActiveOpenDesignWorkspace('ws_plus');
    const { project, canvas } = await store.createProject({ name: 'Saved first frame' });
    const ids = [project.id, canvas.id] as const;
    const saved = await store.saveAssetBuffer(project.id, {
      filename: 'start.png', kind: 'image', buffer: valid ? VALID_PNG_BUFFER : Buffer.from('corrupt image'),
    });
    await store.addNode(...ids, { id: 'start', type: 'image', data: { label: 'Start', status: 'completed', outputAssets: [saved] } });
    await store.addNode(...ids, { id: 'batch', type: 'image', data: {
      label: 'Batch', prompt: 'waves', providerId, model: 'opendesign:nano-banana-3', mode: 'text-to-image', batchCount,
    } });
    await store.addNode(...ids, { id: 'pair', type: 'video', data: {
      label: 'Pair', prompt: 'waves', providerId, model: 'opendesign:frame-pair', mode: 'first-last-frame',
    } });
    await store.connectNodes(...ids, { source: 'batch', target: 'pair', targetHandle: 'last_frame' });
    await store.connectNodes(...ids, { source: 'start', target: 'pair', targetHandle: 'first_frame' });
    const nodeIds = ['batch', 'pair'];
    if (shared) {
      await store.addNode(...ids, { id: 'wide', type: 'video', data: {
        label: 'Wide', prompt: 'sea', providerId, model: 'opendesign:wide', mode: 'reference-to-video',
      } });
      await store.connectNodes(...ids, { source: 'batch', target: 'wide', targetHandle: 'ref_image' });
      nodeIds.push('wide');
    }
    let count = 0;
    const image = t.mock.method(providers, 'generateImage', async () => ({
      providerId, modelId: 'opendesign:nano-banana-3', outputs: [{ buffer: makeValidPng(++count), mimeType: 'image/png' }],
    }));
    const video = t.mock.method(providers, 'generateVideo');
    const run = executor.runWorkflow(...ids, { nodeIds, stopOnError: scenario === 'fail-fast' });
    if (scenario === 'fail-fast') {
      await assert.rejects(run, { code: 'media_input_corrupt' });
      assert.equal(image.mock.callCount(), 0);
      assert.equal(video.mock.callCount(), 0);
      return;
    }
    const { canvas: result, job } = await run;
    const outputs = result.nodes.find(node => node.id === 'batch')!.data.outputAssets ?? [];
    assert.equal(job.status, valid ? 'completed' : 'error');
    const expected = scenario === 'exclusive' ? 0 : batchCount;
    assert.equal(image.mock.callCount(), expected);
    assert.equal(outputs.length, expected);
    if (!valid) {
      const { message } = formatMediaInputDiagnostics([
        { kind: 'image', relativePath: saved.relativePath, name: 'start.png', reason: 'corrupt' },
      ]);
      assert.ok(job.error?.includes(message), job.error);
      if (scenario === 'exclusive') {
        assert.equal(result.nodes.find(node => node.id === 'pair')!.data.errorMessage, message);
        assert.equal(job.nodeFailures?.find(failure => failure.nodeId === 'batch')?.reason, 'skipped');
      }
    }
    assert.equal(video.mock.callCount(), valid || shared ? 1 : 0);
    if (valid) {
      const [request] = video.mock.calls[0].arguments;
      assert.ok(String(request.image).endsWith(normalize(saved.relativePath)));
      assert.ok(String(request.lastImage).endsWith(normalize(outputs[0].relativePath)));
    } else if (shared) {
      const [request] = video.mock.calls[0].arguments;
      assert.deepEqual(request.referenceImages, await Promise.all(outputs.map(asset =>
        store.resolveAssetAbsolutePath(project.id, asset.relativePath))));
    }
  });
}
