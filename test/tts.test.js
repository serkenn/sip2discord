import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Tts } from '../src/tts.js';

const quiet = { info() {}, warn() {} };

test('synthesizes once, caches, and asks for 8 kHz mono', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'tts-'));
  const calls = [];
  const post = async (p, body) => {
    calls.push([p, body]);
    return p === '/v1/audio_query' ? Buffer.from('{"speedScale":1}') : Buffer.from('RIFFfake');
  };
  try {
    const tts = new Tts({ url: 'x', speaker: 3, speed: 1.2, cacheDir: dir }, { log: quiet, post });
    const [a, b] = await Promise.all([tts.prepare('こんにちは。'), tts.prepare('こんにちは。')]);
    assert.equal(a, b);
    assert.equal(calls.length, 2); // 同時に頼まれても 1 回だけ作る
    assert.equal(await tts.prepare('こんにちは。'), a);
    assert.equal(calls.length, 2);
    const query = calls[1][1].audioQuery;
    assert.equal(query.outputSamplingRate, 8000);
    assert.equal(query.outputStereo, false);
    assert.equal(query.speedScale, 1.2);
    assert.equal((await readFile(a + '.wav')).toString(), 'RIFFfake');
    assert.equal((await stat(a + '.wav')).mode & 0o777, 0o644);
  } finally {
    await rm(dir, { recursive: true });
  }
});

test('returns null when synthesis fails', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'tts-'));
  try {
    const tts = new Tts({ url: 'x', speaker: 3, speed: 1, cacheDir: dir }, {
      log: quiet,
      post: async () => { throw new Error('down'); },
    });
    assert.equal(await tts.prepare('あ。'), null);
  } finally {
    await rm(dir, { recursive: true });
  }
});
