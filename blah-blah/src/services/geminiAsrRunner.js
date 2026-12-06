import { isTauri } from './tauriFsAdapter.js';
import { loadAsrSettings } from './asrSettings.js';

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

const LANGUAGE_NAMES = Object.freeze({
  auto: 'the spoken language (auto-detect)',
  km: 'Khmer',
  en: 'English',
  ja: 'Japanese',
  zh: 'Chinese',
  es: 'Spanish',
  fr: 'French',
  de: 'German',
  ko: 'Korean',
});

function languageDisplayName(code) {
  return LANGUAGE_NAMES[code] || code || 'the spoken language';
}

/**
 * Encodes a Uint8Array into a base64 string without overflowing the call stack
 * on multi-megabyte audio buffers.
 */
export function uint8ArrayToBase64(bytes) {
  if (!(bytes instanceof Uint8Array)) {
    bytes = new Uint8Array(bytes || 0);
  }
  const chunkSize = 0x8000;
  const parts = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize)));
  }
  return btoa(parts.join(''));
}

/**
 * Builds the transcription (and optional translation) prompt for Gemini.
 */
export function buildGeminiTranscriptPrompt({
  language = 'auto',
  targetLanguage = '',
  granularity = 'phrase',
} = {}) {
  const sourceLabel = languageDisplayName(language);
  const target = targetLanguage && targetLanguage !== 'same' && targetLanguage !== language
    ? languageDisplayName(targetLanguage)
    : null;

  const lines = [
    'You are a professional subtitle transcriber.',
    `Listen carefully to this audio clip (spoken language: ${sourceLabel}).`,
  ];

  if (target) {
    lines.push(
      `Transcribe and translate the spoken dialogue into natural ${target} subtitles.`,
      `Keep proper nouns accurate, and preserve the exact timing of when each phrase is spoken.`
    );
  } else {
    lines.push(
      `Transcribe the spoken dialogue verbatim in ${sourceLabel} with proper punctuation and natural phrasing.`,
      language === 'km'
        ? 'Use standard Khmer script (never romanize Khmer words); keep genuine English loanwords or brand names in English if spoken.'
        : 'Use the native script of the spoken language.'
    );
  }

  if (granularity === 'word') {
    lines.push(
      'Break the subtitles into very short word-by-word segments (1 to 2 words per segment) with tight start/end timestamps matching when each word is spoken.'
    );
  } else if (granularity === 'short') {
    lines.push(
      'Break the subtitles into short, punchy segments (2 to 4 words per segment) with tight start/end timestamps.'
    );
  }

  lines.push(
    'Return ONLY a JSON array of subtitle segments.',
    'Each segment must have:',
    '- "start": number (seconds from the start of this audio clip, >= 0)',
    '- "end": number (seconds from the start of this audio clip, > start)',
    '- "text": string (short, readable subtitle phrase)',
    'If there is no speech in the clip, return [].'
  );

  return lines.join('\n');
}

/**
 * Parses Gemini's JSON response into normalized subtitle segments
 * (`{ startTime, endTime, text }`).
 */
export function parseGeminiSegmentsResponse(rawText, { chunkStart = 0, maxDuration = Infinity } = {}) {
  let text = String(rawText ?? '').trim();
  if (!text) return [];

  // Strip markdown code fences if the model wrapped the JSON anyway.
  const fenceMatch = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenceMatch) {
    text = fenceMatch[1].trim();
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    const arrayMatch = text.match(/\[[\s\S]*\]/);
    if (!arrayMatch) return [];
    try {
      parsed = JSON.parse(arrayMatch[0]);
    } catch {
      return [];
    }
  }

  if (!Array.isArray(parsed)) return [];

  const segments = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const rawStart = Number(item.start ?? item.startTime);
    const rawEnd = Number(item.end ?? item.endTime);
    const phrase = String(item.text ?? '').replace(/\s+/g, ' ').trim();
    if (!phrase || !Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) continue;

    const clampedStart = Math.max(0, Math.min(rawStart, maxDuration));
    const clampedEnd = Math.max(0, Math.min(rawEnd, maxDuration));
    if (clampedEnd <= clampedStart) continue;

    segments.push({
      startTime: chunkStart + clampedStart,
      endTime: chunkStart + clampedEnd,
      text: phrase,
    });
  }

  return segments.sort((a, b) => a.startTime - b.startTime);
}

function extractGeminiErrorMessage(status, payload) {
  const apiMessage = payload?.error?.message;
  if (status === 400 && apiMessage?.toLowerCase().includes('api key')) {
    return 'Invalid Gemini API key. Check your key in Settings → Speech Recognition.';
  }
  if (status === 401 || status === 403) {
    return 'Gemini API key was rejected (401/403). Check your key and permissions.';
  }
  if (status === 429) {
    return 'Gemini API rate limit or quota exceeded (429). Wait a moment and try again.';
  }
  return apiMessage || `Gemini API request failed (HTTP ${status}).`;
}

/**
 * Verifies that the configured Gemini API key and model are reachable.
 */
export async function testGeminiConnection({ apiKey, model, fetchImpl = fetch } = {}) {
  const settings = loadAsrSettings();
  const key = String(apiKey ?? settings.geminiApiKey ?? '').trim();
  const modelId = String(model ?? settings.geminiModel ?? 'gemini-2.5-flash').trim();

  if (!key) {
    return { ok: false, error: 'Enter a Gemini API key first.' };
  }

  try {
    const res = await fetchImpl(`${GEMINI_API_BASE}/${encodeURIComponent(modelId)}`, {
      method: 'GET',
      headers: {
        'x-goog-api-key': key,
      },
    });
    const payload = await res.json().catch(() => null);
    if (!res.ok) {
      return { ok: false, error: extractGeminiErrorMessage(res.status, payload) };
    }
    return {
      ok: true,
      model: payload?.displayName || modelId,
    };
  } catch (err) {
    return {
      ok: false,
      error: err?.message || 'Network error while reaching Gemini API.',
    };
  }
}

/**
 * Transcribes (and optionally translates) an audio file via the Gemini API.
 *
 * @param {string} audioPath - Path to the audio file on disk (Tauri)
 * @param {object} [options]
 * @param {Uint8Array} [options.audioBytes] - Optional pre-loaded bytes (for tests/browser)
 * @param {string} [options.mimeType='audio/mp3']
 * @param {string} [options.apiKey]
 * @param {string} [options.model='gemini-2.5-flash']
 * @param {string} [options.language='auto']
 * @param {string} [options.targetLanguage='']
 * @param {number} [options.chunkStart=0]
 * @param {number} [options.maxDuration=Infinity]
 * @param {AbortSignal} [options.signal]
 * @param {typeof fetch} [options.fetchImpl=fetch]
 * @returns {Promise<Array<{ startTime: number, endTime: number, text: string }>>}
 */
export async function runGeminiAsr(
  audioPath,
  {
    audioBytes,
    mimeType = 'audio/mp3',
    apiKey,
    model,
    language = 'auto',
    targetLanguage = '',
    granularity = 'phrase',
    chunkStart = 0,
    maxDuration = Infinity,
    signal,
    fetchImpl = fetch,
  } = {}
) {
  const settings = loadAsrSettings();
  const resolvedKey = String(apiKey ?? settings.geminiApiKey ?? '').trim();
  const resolvedModel = String(model ?? settings.geminiModel ?? 'gemini-2.5-flash').trim();

  if (!resolvedKey) {
    const err = new Error(
      'Gemini API key is not set. Add your API key in Settings → Speech Recognition.'
    );
    err.code = 'GEMINI_API_KEY_MISSING';
    throw err;
  }

  let bytes = audioBytes;
  if (!bytes) {
    if (!isTauri()) {
      throw new Error('Gemini audio file reading requires the desktop app or audioBytes.');
    }
    const { readFile } = await import('@tauri-apps/plugin-fs');
    bytes = await readFile(audioPath);
  }

  const base64Audio = uint8ArrayToBase64(bytes);
  const prompt = buildGeminiTranscriptPrompt({ language, targetLanguage, granularity });

  const body = {
    contents: [
      {
        role: 'user',
        parts: [
          {
            inlineData: {
              mimeType,
              data: base64Audio,
            },
          },
          { text: prompt },
        ],
      },
    ],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            start: { type: 'NUMBER' },
            end: { type: 'NUMBER' },
            text: { type: 'STRING' },
          },
          required: ['start', 'end', 'text'],
        },
      },
    },
  };

  const res = await fetchImpl(
    `${GEMINI_API_BASE}/${encodeURIComponent(resolvedModel)}:generateContent`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': resolvedKey,
      },
      body: JSON.stringify(body),
      signal,
    }
  );

  const payload = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(extractGeminiErrorMessage(res.status, payload));
  }

  const parts = payload?.candidates?.[0]?.content?.parts;
  const rawText = Array.isArray(parts)
    ? parts.map((p) => p?.text || '').join('\n')
    : '';

  return parseGeminiSegmentsResponse(rawText, { chunkStart, maxDuration });
}
