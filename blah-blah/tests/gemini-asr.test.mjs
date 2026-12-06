import test from 'node:test';
import assert from 'node:assert/strict';

import { ASR_DEFAULTS, sanitizeAsrSettings } from '../src/services/asrSettings.js';
import {
  ASR_ENGINE_GEMINI,
  getModelEngine,
  isGeminiAsrPackage,
  isGeminiModelId,
  listAsrModelsForLanguage,
} from '../src/engine/asrEngines.js';
import {
  buildGeminiTranscriptPrompt,
  parseGeminiSegmentsResponse,
  runGeminiAsr,
  testGeminiConnection,
} from '../src/services/geminiAsrRunner.js';

test('sanitizeAsrSettings handles geminiApiKey and geminiModel defaults', () => {
  const empty = sanitizeAsrSettings({});
  assert.equal(empty.geminiApiKey, ASR_DEFAULTS.geminiApiKey);
  assert.equal(empty.geminiModel, ASR_DEFAULTS.geminiModel);

  const custom = sanitizeAsrSettings({
    geminiApiKey: '  AIzaTest123  ',
    geminiModel: 'gemini-2.5-pro',
  });
  assert.equal(custom.geminiApiKey, 'AIzaTest123');
  assert.equal(custom.geminiModel, 'gemini-2.5-pro');
});

test('asrEngines recognizes Gemini models and lists them first for Khmer', async () => {
  assert.equal(isGeminiModelId('gemini-2.5-flash'), true);
  assert.equal(isGeminiModelId('whisper-small'), false);
  assert.equal(getModelEngine({ id: 'gemini-2.5-flash' }), ASR_ENGINE_GEMINI);
  assert.equal(isGeminiAsrPackage({ id: 'gemini-2.5-pro', engine: ASR_ENGINE_GEMINI }), true);

  const kmModels = await listAsrModelsForLanguage('km');
  assert.ok(kmModels.length > 0);
  assert.equal(getModelEngine(kmModels[0]), ASR_ENGINE_GEMINI);
});

test('parseGeminiSegmentsResponse parses JSON, strips fences, offsets chunkStart, and clamps duration', () => {
  const fenced = '```json\n[{"start": 1.2, "end": 3.5, "text": "សួស្តី"}, {"start": 4.0, "end": 12.0, "text": "លាហើយ"}]\n```';
  const segments = parseGeminiSegmentsResponse(fenced, {
    chunkStart: 10,
    maxDuration: 8,
  });

  assert.deepEqual(segments, [
    { startTime: 11.2, endTime: 13.5, text: 'សួស្តី' },
    { startTime: 14.0, endTime: 18.0, text: 'លាហើយ' },
  ]);
});

test('buildGeminiTranscriptPrompt switches between transcription and translation', () => {
  const transcribePrompt = buildGeminiTranscriptPrompt({ language: 'km', targetLanguage: '' });
  assert.match(transcribePrompt, /Khmer script/);

  const translatePrompt = buildGeminiTranscriptPrompt({ language: 'km', targetLanguage: 'en' });
  assert.match(translatePrompt, /translate the spoken dialogue into natural English/i);
});

test('runGeminiAsr rejects when API key is missing and parses mocked API response', async () => {
  await assert.rejects(
    () => runGeminiAsr('dummy.mp3', { audioBytes: new Uint8Array([1, 2, 3]), apiKey: '' }),
    (err) => err?.code === 'GEMINI_API_KEY_MISSING'
  );

  let capturedUrl = '';
  let capturedHeaders = null;
  const mockFetch = async (url, init) => {
    capturedUrl = url;
    capturedHeaders = init?.headers;
    return {
      ok: true,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify([
                    { start: 0.5, end: 2.0, text: 'សួស្តីពិភពលោក' },
                  ]),
                },
              ],
            },
          },
        ],
      }),
    };
  };

  const segments = await runGeminiAsr('dummy.mp3', {
    audioBytes: new Uint8Array([1, 2, 3]),
    apiKey: 'AIzaMockKey',
    model: 'gemini-2.5-flash',
    language: 'km',
    fetchImpl: mockFetch,
  });

  assert.match(capturedUrl, /models\/gemini-2\.5-flash:generateContent$/);
  assert.equal(capturedHeaders['x-goog-api-key'], 'AIzaMockKey');
  assert.deepEqual(segments, [{ startTime: 0.5, endTime: 2.0, text: 'សួស្តីពិភពលោក' }]);
});

test('testGeminiConnection validates key and handles errors', async () => {
  const missing = await testGeminiConnection({ apiKey: '' });
  assert.equal(missing.ok, false);

  const okRes = await testGeminiConnection({
    apiKey: 'AIzaMockKey',
    model: 'gemini-2.5-flash',
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ displayName: 'Gemini 2.5 Flash' }),
    }),
  });
  assert.deepEqual(okRes, { ok: true, model: 'Gemini 2.5 Flash' });
});
