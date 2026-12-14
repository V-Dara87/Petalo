import test from 'node:test';
import assert from 'node:assert/strict';
import { buildProjectAiGuideFiles, AI_GUIDE_FILE, AI_GUIDE_CLAUDE_FILE } from './projectAiGuide.js';

test('AI guide names the project and its size', () => {
  const files = buildProjectAiGuideFiles({ projectName: 'Devlog02', resolution: { width: 1920, height: 1080 } });
  assert.deepEqual(files.map((f) => f.name), [AI_GUIDE_FILE, AI_GUIDE_CLAUDE_FILE]);
  assert.match(files[0].text, /^# Devlog02: notes for AI agents/);
  assert.match(files[0].text, /1920x1080/);
  assert.match(files[0].text, /blahblah history restore/);
});

test('CLAUDE.md imports AGENTS.md instead of copying it', () => {
  const [, claude] = buildProjectAiGuideFiles({ projectName: 'x' });
  assert.match(claude.text, /^@AGENTS\.md$/m);
});

test('a blank name still gives a usable heading', () => {
  const [guide] = buildProjectAiGuideFiles({ projectName: '  ' });
  assert.match(guide.text, /^# this project:/);
  assert.match(guide.text, /the size set in project\.json/);
});
