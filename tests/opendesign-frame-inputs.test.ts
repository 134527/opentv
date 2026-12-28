import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { normalize } from 'node:path';
import { test } from 'node:test';
import { callOpenTvMcpTool, createDefaultMcpDeps } from '../server/mcp/tools.ts';
import { singleProjectInputs } from '../server/projects/source-access.ts';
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
      const { nodes } = await store.getCanvas(project.id, canvas.id);
      assert.equal(nodes.flatMap(node => node.data.outputAssets ?? []).length, 0);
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

for (const [route, scenario, localReason, savedReason] of [
  ...(['automatic', 'catalog'] as const).flatMap(route =>
    (['unreadable', 'missing', 'corrupt', 'cross_project', 'multiple'] as const).flatMap(reason =>
      (['first', 'last', 'first chained', 'last shared chain'] as const)
        .map(scenario => [route, scenario, undefined, reason] as const))),
  ['happywan', 'missing first', 'unreadable'],
  ...(['happywan', 'automatic', 'catalog'] as const).flatMap(route =>
    (['corrupt', 'empty'] as const).flatMap(reason =>
      (['missing first', 'missing first chained', 'missing first shared chain', 'shared', 'fail-fast'] as const)
        .map(scenario => [route, scenario, reason] as const))),
  ['catalog', 'exclusive'], ['catalog', 'shared'], ['catalog', 'fail-fast'], ['catalog', 'valid pair'], ['catalog', 'within limit'],
  ['reference', 'exclusive'], ['reference', 'shared'],
  ['happywan', 'exclusive'], ['happywan', 'shared'], ['happywan', 'valid pair'],
  ['happywan', 'empty'], ['happywan', 'missing first'], ['happywan', 'missing last'],
  ['happywan', 'missing first chained'], ['happywan', 'missing first shared chain'],
  ['happywan', 'project rejected'], ['happywan', 'corrupt and missing'], ['happywan', 'corrupt last'],
  ['happywan', 'repaired'], ['happywan', 'fail-fast'],
  ['automatic', 'exclusive'], ['automatic', 'shared'], ['automatic', 'valid pair'], ['automatic', 'missing first'],
] as const) {
  test(`OpenDesign checks ${route} limits with a saved image (${scenario}${savedReason ? ' ' + savedReason : ''}${localReason ? ' + ' + localReason : ''})`, async t => {
    const { studio, state } = await createTv104Fixture(t);
    const { store, providers, executor } = studio;
    const reference = route === 'reference';
    const automatic = route === 'automatic';
    const reverse = scenario.startsWith('last') || scenario.endsWith(' last');
    const valid = scenario === 'valid pair' || scenario === 'repaired';
    const chained = scenario.endsWith('chained') || scenario.endsWith('shared chain');
    const missingFirst = !!localReason || scenario.startsWith('missing first');
    const shared = scenario === 'shared' || scenario.endsWith('shared chain');
    const multiple = savedReason === 'multiple';
    const rejected = scenario === 'project rejected' || savedReason === 'cross_project';
    const batchCount = valid || scenario === 'within limit' ? 1 : 4;
    const providerId = 'opendesign-account';
    // Keep all six images within HappyWan's catalog limit so only its frame rules can block the batch.
    state.plusModels = PLUS_MEDIA_MODELS.map(model => model.model === 'magi-2'
      ? { ...model, model: 'frame-pair', display_name: 'Frame Pair', capabilities: { ...model.capabilities, max_input_images: 2 } }
      : chained && model.model === 'nano-banana-3' ? { ...model, capabilities: { max_input_images: 1 } }
      : model.model === 'happywan' ? { ...model, capabilities: { ...model.capabilities, max_input_images: 6 } }
      : model.model === 'happywan-lite' ? { ...model, model: 'wide', capabilities: { ...model.capabilities, max_input_images: 4 } } : model);
    await providers.setActiveOpenDesignWorkspace('ws_plus');
    const { project, canvas } = await store.createProject({ name: 'Saved video input' });
    const ids = [project.id, canvas.id] as const;
    const saved = await store.saveAssetBuffer(project.id, {
      filename: 'start.png', kind: 'image',
      buffer: scenario === 'valid pair' ? VALID_PNG_BUFFER : Buffer.from(scenario === 'empty' ? '' : 'corrupt image'),
    });
    const path = await store.resolveAssetAbsolutePath(project.id, saved.relativePath);
    if (scenario === 'missing last' || missingFirst || multiple || savedReason === 'missing') await rm(path);
    if (savedReason === 'unreadable') { await rm(path); await mkdir(path); }
    if (rejected) saved.sourceProjectId = (await store.createProject({ name: 'Other' })).project.id;
    const missing = { ...saved, relativePath: 'assets/missing.png', name: 'missing.png' };
    const local = localReason && await store.saveAssetBuffer(project.id, {
      filename: 'local.png', kind: 'image', buffer: Buffer.from(localReason === 'empty' ? '' : 'bad image'),
    });
    if (local && localReason === 'unreadable') {
      const localPath = await store.resolveAssetAbsolutePath(project.id, local.relativePath);
      await rm(localPath);
      await mkdir(localPath);
    }
    const mixed = local && localReason && formatMediaInputDiagnostics([
      { kind: 'image', relativePath: local.relativePath, name: 'local.png', reason: localReason },
      { kind: 'image', relativePath: saved.relativePath, name: 'start.png', reason: 'missing' },
    ]);
    const fallback = multiple && await store.saveAssetBuffer(project.id, {
      filename: 'fallback.png', kind: 'image', buffer: VALID_PNG_BUFFER,
    });
    await store.addNode(...ids, { id: 'start', type: 'image', data: {
      label: 'Start', status: 'completed', outputAssets: multiple ? [saved, missing] : [saved],
    } });
    await store.addNode(...ids, { id: 'batch', type: 'image', data: {
      label: 'Batch', prompt: 'waves', providerId, model: 'opendesign:nano-banana-3',
      mode: chained ? 'image-to-image' : 'text-to-image', batchCount,
    } });
    await store.addNode(...ids, { id: 'pair', type: 'video', data: {
      label: 'Pair', prompt: 'waves', providerId: automatic ? undefined : providerId,
      model: automatic ? undefined : route === 'happywan' ? 'opendesign:happywan' : 'opendesign:frame-pair',
      inputAssets: fallback ? [fallback] : local ? [local] : scenario === 'corrupt and missing' ? [missing] : undefined,
      mode: reference ? 'reference-to-video' : 'first-last-frame',
    } });
    const first = reverse ? 'batch' : 'start';
    const last = reverse ? 'start' : 'batch';
    await store.connectNodes(...ids, { source: last, target: 'pair', targetHandle: reference ? 'ref_image' : 'last_frame' });
    await store.connectNodes(...ids, { source: first, target: 'pair', targetHandle: reference ? 'ref_image' : 'first_frame' });
    const nodeIds = ['batch', 'pair'];
    if (chained) {
      await store.addNode(...ids, { id: 'seed', type: 'image', data: {
        label: 'Seed', prompt: 'ocean', providerId, model: 'opendesign:nano-banana-3', mode: 'text-to-image', batchCount: 1,
      } });
      await store.connectNodes(...ids, { source: 'seed', target: 'batch', targetHandle: 'ref_image' });
      nodeIds.unshift('seed');
    }
    if (shared) {
      await store.addNode(...ids, { id: 'wide', type: 'video', data: {
        label: 'Wide', prompt: 'sea', providerId, model: 'opendesign:wide', mode: 'reference-to-video',
      } });
      await store.connectNodes(...ids, { source: 'batch', target: 'wide', targetHandle: 'ref_image' });
      nodeIds.push('wide');
    }
    let count = 0;
    const image = t.mock.method(providers, 'generateImage', async (_request: Parameters<typeof providers.generateImage>[0]) => {
      if (scenario === 'repaired') await writeFile(path, VALID_PNG_BUFFER);
      return { providerId, modelId: 'opendesign:nano-banana-3', outputs: [{ buffer: makeValidPng(++count), mimeType: 'image/png' }] };
    });
    const video = t.mock.method(providers, 'generateVideo');
    const resolve = rejected && t.mock.method(store, 'resolveAssetAbsolutePath');
    const run = executor.runWorkflow(...ids, {
      nodeIds, stopOnError: scenario === 'fail-fast',
      canAccessProject: rejected ? singleProjectInputs(project.id) : undefined,
    });
    if (scenario === 'fail-fast') {
      await assert.rejects(run, (error: Error & { code?: string }) => {
        assert.equal(error.code, mixed?.code ?? 'media_input_corrupt');
        if (mixed) assert.ok(error.message.endsWith(mixed.message), error.message);
        return true;
      });
      assert.equal((await store.getCanvas(...ids)).nodes.find(node => node.id === 'batch')!.data.outputAssets?.length ?? 0, 0);
      assert.equal(image.mock.callCount(), 0);
      assert.equal(video.mock.callCount(), 0);
      return;
    }
    const { canvas: result, job } = await run;
    if (resolve) assert.ok(resolve.mock.calls.every(call => call.arguments[0] !== saved.sourceProjectId));
    const outputs = result.nodes.find(node => node.id === 'batch')!.data.outputAssets ?? [];
    assert.equal(job.status, valid ? 'completed' : 'error', job.error);
    const blocked = !shared && !valid && scenario !== 'within limit';
    const expected = blocked ? 0 : batchCount;
    if (blocked) {
      const savedCount = result.nodes.filter(node => node.id === 'seed' || node.id === 'batch')
        .flatMap(node => node.data.outputAssets ?? []).length;
      assert.deepEqual({ calls: image.mock.callCount(), savedCount, videos: video.mock.callCount() }, { calls: 0, savedCount: 0, videos: 0 });
    }
    if (chained) {
      const seed = result.nodes.find(node => node.id === 'seed')!.data.outputAssets ?? [];
      const requests = image.mock.calls.map(call => call.arguments[0]);
      assert.deepEqual(requests.map(request => request.prompt), shared ? ['ocean', 'waves', 'waves', 'waves', 'waves'] : []);
      assert.equal(seed.length, shared ? 1 : 0);
      if (shared) {
        const seedPath = await store.resolveAssetAbsolutePath(project.id, seed[0].relativePath);
        for (const request of requests.slice(1)) assert.deepEqual(request.referenceImages, [seedPath]);
      } else {
        assert.equal(job.nodeFailures?.find(failure => failure.nodeId === 'seed')?.reason, 'skipped');
      }
    }
    assert.equal(image.mock.callCount(), expected + (chained && shared ? 1 : 0));
    assert.equal(outputs.length, expected);
    if (!valid) {
      const reason = rejected ? 'cross_project' : missingFirst || scenario === 'missing last' || savedReason === 'multiple' ? 'missing'
        : scenario === 'empty' ? 'empty' : savedReason ?? 'corrupt';
      // Reference preflight checks the catalog before reading media. Frame preflight retains the read error.
      const message = mixed ? mixed.message : reference ? 'Frame Pair 最多支持 2 张输入图片'
        : formatMediaInputDiagnostics([
          { kind: 'image', relativePath: saved.relativePath, name: 'start.png', reason },
          ...(multiple || scenario === 'corrupt and missing'
            ? [{ kind: 'image' as const, relativePath: missing.relativePath, name: missing.name, reason: 'missing' as const }] : []),
        ]).message;
      assert.ok(job.error?.includes(message), job.error);
      if (blocked || shared) {
        const error = result.nodes.find(node => node.id === 'pair')!.data.errorMessage;
        if (reference) assert.ok(error?.includes(message), error);
        else assert.equal(error, message);
      }
      if (blocked) {
        assert.equal(job.nodeFailures?.find(failure => failure.nodeId === 'batch')?.reason, 'skipped');
      }
    }
    assert.equal(video.mock.callCount(), valid || shared ? 1 : 0);
    if (valid) {
      const [request] = video.mock.calls[0].arguments;
      if (automatic || route === 'happywan') assert.equal(state.videoSubmissions[0].model, 'happywan');
      assert.ok(String(request.image).endsWith(normalize(saved.relativePath)));
      assert.ok(String(request.lastImage).endsWith(normalize(outputs[0].relativePath)));
    } else if (shared) {
      const [request] = video.mock.calls[0].arguments;
      assert.equal(state.videoSubmissions[0].model, 'wide');
      assert.deepEqual(request.referenceImages, await Promise.all(outputs.map(asset =>
        store.resolveAssetAbsolutePath(project.id, asset.relativePath))));
    }
  });
}
