import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  Downsampler, SampleQueue, Upsampler, VoiceGate, fromBigEndian, mix, monoToStereoLe,
  rms, stereoLeToMono, toBigEndian,
} from '../src/audio.js';

function sine(freq, rate, n, amp = 10000, phase0 = 0) {
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.round(amp * Math.sin(2 * Math.PI * freq * (i + phase0) / rate));
  return out;
}

test('upsampling keeps a 1 kHz tone at the same level', () => {
  const up = new Upsampler();
  let out;
  for (let f = 0; f < 5; f++) out = up.process(sine(1000, 16000, 320, 10000, f * 320));
  assert.equal(out.length, 960);
  assert.ok(Math.abs(rms(out) - 10000 / Math.SQRT2) < 300, `rms ${rms(out)}`);
});

test('downsampling keeps 1 kHz and removes 12 kHz', () => {
  const down = new Downsampler();
  let low;
  for (let f = 0; f < 5; f++) low = down.process(sine(1000, 48000, 960, 10000, f * 960));
  assert.equal(low.length, 320);
  assert.ok(Math.abs(rms(low) - 10000 / Math.SQRT2) < 300, `rms ${rms(low)}`);
  const down2 = new Downsampler();
  let high;
  for (let f = 0; f < 5; f++) high = down2.process(sine(12000, 48000, 960, 10000, f * 960));
  assert.ok(rms(high) < 300, `12 kHz leaked: rms ${rms(high)}`);
});

test('byte order and channel conversions', () => {
  const s = Int16Array.from([1, -2, 32767, -32768]);
  assert.deepEqual([...fromBigEndian(toBigEndian(s))], [...s]);
  assert.deepEqual([...stereoLeToMono(monoToStereoLe(s))], [...s]);
});

test('mix clips instead of wrapping', () => {
  const out = mix([Int16Array.from([30000, -30000]), Int16Array.from([30000, -30000])], 2);
  assert.deepEqual([...out], [32767, -32768]);
});

test('queue waits for the start buffer, then drains frame by frame', () => {
  const q = new SampleQueue({ frame: 4, startFrames: 2, maxFrames: 3 });
  q.push(Int16Array.from([1, 2, 3, 4, 5, 6]));
  assert.equal(q.shift(), null);
  q.push(Int16Array.from([7, 8]));
  assert.deepEqual([...q.shift()], [1, 2, 3, 4]);
  assert.deepEqual([...q.shift()], [5, 6, 7, 8]);
  assert.equal(q.shift(), null);
});

test('queue drops the oldest samples when it is too full', () => {
  const q = new SampleQueue({ frame: 2, startFrames: 1, maxFrames: 2 });
  q.push(Int16Array.from([1, 2, 3]));
  q.push(Int16Array.from([4, 5, 6]));
  assert.deepEqual([...q.shift()], [3, 4]);
  assert.deepEqual([...q.shift()], [5, 6]);
});

test('voice gate stays open for the hangover, then closes', () => {
  const g = new VoiceGate({ threshold: 100, hangoverFrames: 2 });
  const loud = Int16Array.from([1000, -1000]);
  const quiet = new Int16Array(2);
  assert.equal(g.update(quiet), false);
  assert.equal(g.update(loud), true);
  assert.equal(g.update(quiet), true);
  assert.equal(g.update(quiet), false);
});
