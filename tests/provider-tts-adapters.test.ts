import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { generateCompatibleSpeech } from '../server/providers/compatible.ts';
import type { ModelDescriptor } from '../shared/types.ts';
import { VALID_MP3_BUFFER } from './fixtures/media.ts';

function speechModel(id: string, providerId: string, voice: string): ModelDescriptor {
  return {
    id, name: id, displayName: id, providerId, providerKind: 'openai-compatible', modality: 'audio',
    categories: ['TEXT-TO-SPEECH'], supportedModes: ['text-to-speech'], costTier: 'standard',
    capabilities: { voices: [voice], defaultVoice: voice },
    compatible: { source: 'manual', protocol: 'openai-speech', declared: {} },
    available: true,
  };
}

test('Ark Plan TTS assembles NDJSON base64 frames and checks the termination code', async t => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const b64 = Buffer.from(VALID_MP3_BUFFER).toString('base64');
  const mid = Math.floor(b64.length / 2);
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const stream = [
      JSON.stringify({ code: 0, data: b64.slice(0, mid) }),
      JSON.stringify({ code: 0, data: b64.slice(mid) }),
      JSON.stringify({ code: 20000000, message: 'Success' }),
    ].join('\n');
    return new Response(stream, { status: 200 });
  });
  const model = speechModel('doubao-seed-tts-2.0', 'ark', 'zh_female_vv_uranus_bigtts');
  const result = await generateCompatibleSpeech({
    baseUrl: 'https://ark.cn-beijing.volces.com/api/plan/v3',
    apiKey: 'ark-test-key', model, input: '你好',
  });
  assert.deepEqual(result.buffer, Buffer.from(VALID_MP3_BUFFER));
  assert.equal(result.mimeType, 'audio/mpeg');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://openspeech.bytedance.com/api/v3/plan/tts/unidirectional');
  const headers = calls[0].init.headers as Record<string, string>;
  assert.equal(headers['X-Api-Key'], 'ark-test-key');
  assert.equal(headers['X-Api-Resource-Id'], 'seed-tts-2.0');
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), {
    req_params: {
      text: '你好', speaker: 'zh_female_vv_uranus_bigtts',
      audio_params: { format: 'mp3', sample_rate: 24000 },
    },
  });
});

test('Ark Plan TTS rejects streams without a success frame', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ code: 3000, message: 'quota' }), { status: 200 }));
  const model = speechModel('doubao-seed-tts-2.0', 'ark', 'zh_female_vv_uranus_bigtts');
  await assert.rejects(generateCompatibleSpeech({
    baseUrl: 'https://ark.cn-beijing.volces.com/api/plan/v3', apiKey: 'ark-test-key', model, input: '你好',
  }), /quota/);
});

test('Qwen Audio TTS requests SpeechSynthesizer and downloads the returned audio URL', async t => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    if (url.endsWith('/SpeechSynthesizer')) {
      return Response.json({ output: { audio: { url: 'https://audio.example/result.mp3' } } });
    }
    return new Response(new Uint8Array(VALID_MP3_BUFFER), { headers: { 'Content-Type': 'audio/mpeg' } });
  });
  const model = speechModel('qwen-audio-3.1-tts-flash', 'qwen-ai', 'longanhuan_v3.1');
  const result = await generateCompatibleSpeech({
    baseUrl: 'https://cn-beijing.maas.qianwenaiapi.com/api/v1',
    apiKey: 'qwen-test-key', model, input: '你好，千问',
  });
  assert.deepEqual(result.buffer, Buffer.from(VALID_MP3_BUFFER));
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://cn-beijing.maas.qianwenaiapi.com/api/v1/services/audio/tts/SpeechSynthesizer');
  assert.equal((calls[0].init.headers as Record<string, string>).Authorization, 'Bearer qwen-test-key');
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), {
    model: 'qwen-audio-3.1-tts-flash',
    input: { text: '你好，千问', voice: 'longanhuan_v3.1', format: 'mp3', sample_rate: 24000 },
  });
  assert.equal(calls[1].url, 'https://audio.example/result.mp3');
});
