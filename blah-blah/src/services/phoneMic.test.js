import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPhoneMic, wavDuration } from './phoneMic.js';

function wav(seconds, rate = 48000) {
  const bytes = new Uint8Array(44 + seconds * rate * 2);
  new DataView(bytes.buffer).setUint32(28, rate * 2, true);
  return bytes;
}

function setup({ files = {} } = {}) {
  const calls = [];
  const removed = [];
  let send;
  const mic = createPhoneMic({
    invoke: async (command, args) => {
      calls.push(args ? [command, args.take] : [command]);
      return command === 'phone_mic_start' ? [{ url: 'https://x' }] : undefined;
    },
    listen: async (onEvent) => { send = onEvent; return () => { send = null; }; },
    readFile: async (path) => { if (!files[path]) throw new Error('missing'); return files[path]; },
    removeFile: async (path) => { removed.push(path); },
  });
  return { mic, calls, removed, send: (event) => send(event), listening: () => Boolean(send) };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

test('start shows the addresses, and the phone coming and going', async () => {
  const { mic, send } = setup();
  await mic.start();
  assert.deepEqual(mic.store.getState(), { status: 'waiting', links: [{ url: 'https://x' }], error: null });
  send({ type: 'connected' });
  assert.equal(mic.isConnected(), true);
  send({ type: 'disconnected' });
  assert.equal(mic.isConnected(), false);
});

test('start, stop, start in quick succession ends running', async () => {
  const { mic, calls, listening } = setup();
  mic.start();
  mic.stop();
  await mic.start();
  assert.deepEqual(calls.map(([c]) => c), ['phone_mic_start', 'phone_mic_stop', 'phone_mic_start']);
  assert.equal(listening(), true);
  assert.equal(mic.store.getState().status, 'waiting');
});

test('startTake waits for the phone to say it is recording that take', async () => {
  const { mic, send } = setup();
  await mic.start();
  let recording = false;
  const starting = mic.startTake('b').then(() => { recording = true; });
  send({ type: 'started', take: 'a' });
  await settle();
  assert.equal(recording, false);
  send({ type: 'started', take: 'b' });
  await starting;
  assert.equal(recording, true);
});

test('a take is handed over once, even when the phone sends it twice', async () => {
  const { mic, send, removed } = setup({ files: { 'a.wav': wav(2) } });
  const takes = [];
  mic.setHandlers({ onTake: async (take) => { takes.push(take); } });
  await mic.start();
  send({ type: 'take', take: 'a', path: 'a.wav' });
  send({ type: 'take', take: 'a', path: 'a.wav' });
  await settle();
  assert.equal(takes.length, 1);
  assert.equal(takes[0].durationSec, 2);
  assert.deepEqual(removed, ['a.wav', 'a.wav']);
});

test('a take that cannot be added stays on disk, and the person is told where', async () => {
  const { mic, send, removed } = setup({ files: { 'a.wav': wav(1) } });
  mic.setHandlers({ onTake: async () => { throw new Error('disk full'); } });
  await mic.start();
  send({ type: 'take', take: 'a', path: 'a.wav' });
  await settle();
  assert.deepEqual(removed, []);
  assert.match(mic.store.getState().error, /a\.wav.*disk full/);
});

test('wavDuration reads the header', () => {
  assert.equal(wavDuration(wav(3, 44100)), 3);
  assert.equal(wavDuration(new Uint8Array(10)), 0);
});
