import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { generateLocalVideo } from '../server/providers/local-video.ts';
import { VALID_PNG_BUFFER } from './fixtures/media.ts';

const base = {
  baseUrl: 'http://127.0.0.1:8188', model: 'local/minimax-h3-fl2va', prompt: '马良在小院画画',
  aspectRatio: '16:9', resolution: '480p', duration: 2,
};

type Graph = Record<string, { class_type: string; inputs: Record<string, unknown> }>;

function captureGraph(t: TestContext, info: Record<string, unknown>, capabilities?: Record<string, unknown>) {
  let graph: Graph | undefined;
  let uploads = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/object_info')) return Response.json(info);
    if (url.endsWith('/freevideo/capabilities')) return Response.json(capabilities ?? { status: 'ready' });
    if (url.endsWith('/upload/image')) return Response.json({ name: `ref_${++uploads}.png`, subfolder: '', type: 'input' });
    if (url.endsWith('/prompt')) {
      graph = JSON.parse(String(init.body)).prompt;
      return new Response(JSON.stringify({ error: 'captured', node_errors: {} }), { status: 422 });
    }
    throw new Error('unexpected ' + url);
  });
  return () => graph;
}

async function dispatch(t: TestContext, info: Record<string, unknown>, capabilities?: Record<string, unknown>) {
  const getGraph = captureGraph(t, info, capabilities);
  await assert.rejects(generateLocalVideo({
    ...base, notes: 'engine=freevideo', mode: 'reference-to-video',
    referenceImages: [VALID_PNG_BUFFER, VALID_PNG_BUFFER],
  }), { code: 'local_video_invalid_request' });
  const graph = getGraph();
  assert.ok(graph, 'graph was submitted');
  return graph;
}

test('standalone FreeVideo uses FreeVideoMedia assets and 32-multiple dimensions', async t => {
  const graph = await dispatch(t, {}, { status: 'ready', machine: { gpu_name: 'RTX' } });
  const media = Object.values(graph).find(node => node.class_type === 'FreeVideoMedia');
  const generate = Object.values(graph).find(node => node.class_type === 'FreeVideoGenerate');
  assert.ok(media && generate);
  const assets = JSON.parse(String(media.inputs.assets)) as Array<{ role: string }>;
  assert.equal(assets.length, 2);
  assert.ok(assets.every(asset => asset.role === 'reference'));
  assert.equal(generate.inputs.width, 832);
  assert.equal(generate.inputs.height, 480);
  assert.equal(generate.inputs.seconds, 2);
  assert.equal(generate.inputs.text, base.prompt);
  assert.deepEqual(generate.inputs.media, [Object.keys(graph).find(id => graph[id] === media), 0]);
});

test('native FreeVideoGenerate chains multiple FreeVideoReference nodes', async t => {
  const graph = await dispatch(t, {
    LoadImage: {},
    FreeVideoGenerate: { input: { required: { text: ['STRING'], seconds: ['FLOAT'], width: ['INT'], height: ['INT'], seed: ['INT'] } } },
  });
  const refs = Object.values(graph).filter(node => node.class_type === 'FreeVideoReference');
  const generate = Object.values(graph).find(node => node.class_type === 'FreeVideoGenerate');
  assert.equal(refs.length, 2);
  assert.ok(refs[1].inputs.previous);
  assert.equal(generate?.inputs.width, 832);
  assert.equal(generate?.inputs.height, 480);
  assert.equal(generate?.inputs.seconds, 2);
  assert.ok(generate?.inputs.references);
});
