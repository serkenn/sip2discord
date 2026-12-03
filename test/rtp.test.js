import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RtpPacketizer, parseRtp } from '../src/rtp.js';

test('packets round-trip and advance sequence and timestamp', () => {
  const p = new RtpPacketizer({ payloadType: 118, ssrc: 1234 });
  const a = parseRtp(p.packet(Buffer.from([1, 2, 3, 4]), 320));
  const b = parseRtp(p.packet(Buffer.from([5, 6]), 320));
  assert.equal(a.payloadType, 118);
  assert.equal(a.ssrc, 1234);
  assert.equal(a.marker, true);
  assert.equal(b.marker, false);
  assert.deepEqual([...a.payload], [1, 2, 3, 4]);
  assert.equal((b.sequence - a.sequence) & 0xffff, 1);
  assert.equal((b.timestamp - a.timestamp) >>> 0, 320);
});

test('skip advances time and marks the next packet', () => {
  const p = new RtpPacketizer({ payloadType: 118 });
  const a = parseRtp(p.packet(Buffer.alloc(2), 320));
  p.skip(320);
  const b = parseRtp(p.packet(Buffer.alloc(2), 320));
  assert.equal((b.timestamp - a.timestamp) >>> 0, 640);
  assert.equal(b.marker, true);
});

test('csrc, header extension and padding are stripped', () => {
  const buf = Buffer.from([
    0xb1, 118, 0, 1, 0, 0, 0, 2, 0, 0, 0, 3, // V=2 P=1 X=1 CC=1
    0, 0, 0, 9, // CSRC
    0xbe, 0xde, 0, 1, 1, 2, 3, 4, // extension, 1 word
    0xaa, 0xbb, // payload
    0, 0, 3, // padding (3 bytes)
  ]);
  assert.deepEqual([...parseRtp(buf).payload], [0xaa, 0xbb]);
});

test('non-RTP data is rejected', () => {
  assert.equal(parseRtp(Buffer.alloc(5)), null);
  assert.equal(parseRtp(Buffer.alloc(12)), null); // version 0
});
