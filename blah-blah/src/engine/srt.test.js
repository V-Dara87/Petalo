import test from 'node:test';
import assert from 'node:assert/strict';
import { toTimelineSrt, toSrt, parseSrt } from './srt.js';

test('toTimelineSrt uses video time, cuts to the clip and shows add-mode text', () => {
  const entity = { startTime: 10, duration: 6 };
  const component = {
    phrases: [
      { startTime: 0.5, endTime: 2, text: 'はじめまして', mode: 'set' },
      { startTime: 2, endTime: 3, text: 'みなさん', mode: 'add' },
      { startTime: 3, endTime: 9, text: 'cut', mode: 'set' },
      { startTime: 7, endTime: 8, text: 'never shown', mode: 'set' },
    ],
  };
  assert.equal(
    toTimelineSrt(entity, component),
    '1\n00:00:10,500 --> 00:00:12,000\nはじめまして\n\n' +
    '2\n00:00:12,000 --> 00:00:13,000\nはじめましてみなさん\n\n' +
    '3\n00:00:13,000 --> 00:00:16,000\ncut\n',
  );
});

test('toTimelineSrt of an empty track is empty', () => {
  assert.equal(toTimelineSrt({ startTime: 0, duration: 5 }, { phrases: [] }), '');
});

test('clip-relative toSrt still round-trips through parseSrt', () => {
  const phrases = [{ startTime: 1.25, endTime: 2.5, text: 'hello' }];
  const back = parseSrt(toSrt(phrases));
  assert.equal(back[0].startTime, 1.25);
  assert.equal(back[0].text, 'hello');
});
