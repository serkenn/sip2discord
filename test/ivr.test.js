import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Call, Hangup } from '../src/call.js';
import { BACK, choose } from '../src/ivr.js';

/** ARI と TTS の偽物。再生はすぐ終わり、押すボタンは keys から順に出す。 */
function fakeCall(keys) {
  const played = [];
  const call = new Call({
    log: { info() {}, warn() {}, error() {} },
    tts: { prepare: async (t) => `/p/${t}` },
    ari: {
      request: async (method, path, query) => {
        if (method === 'POST' && path.includes('/play/')) {
          played.push(query.media.split(',').map((m) => m.replace('sound:/p/', '')));
          const id = path.split('/play/')[1];
          setImmediate(() => {
            const key = keys.shift();
            if (key === 'hangup') call.onEnd();
            else if (key) call.onDtmf(key);
            else call.onPlaybackFinished(id);
          });
        }
        return {};
      },
    },
  }, { channel: { id: 'c1', caller: { name: 'Desk', number: '101' } }, args: ['101'] });
  return { call, played };
}

const menu = (items, extra = {}) => ({
  heading: '選んでください。',
  items,
  describe: (key, item) => [`${key}番、${item}。`],
  allowBack: false,
  timeoutMs: 20,
  ...extra,
});

test('a pressed key picks the item', async () => {
  const { call, played } = fakeCall(['2']);
  assert.equal(await choose(call, menu(['雑談', '作業'], { intro: ['ようこそ。'] })), '作業');
  assert.deepEqual(played[0].slice(0, 4), ['ようこそ。', '選んでください。', '1番、雑談。', '2番、作業。']);
});

test('star repeats the menu without the intro', async () => {
  const { call, played } = fakeCall(['*', '1']);
  assert.equal(await choose(call, menu(['雑談'], { intro: ['ようこそ。'] })), '雑談');
  assert.equal(played.length, 2);
  assert.equal(played[1][0], '選んでください。');
});

test('nine moves to the next page when there are more than nine items', async () => {
  const items = Array.from({ length: 10 }, (_, i) => `ch${i}`);
  const { call } = fakeCall(['9', '2']);
  assert.equal(await choose(call, menu(items)), 'ch9');
});

test('zero goes back when allowed', async () => {
  const { call } = fakeCall(['0']);
  assert.equal(await choose(call, menu(['a'], { allowBack: true })), BACK);
});

test('gives up after three silent or wrong answers', async () => {
  const { call, played } = fakeCall([undefined, '7', undefined, undefined, undefined]);
  assert.equal(await choose(call, menu(['a'])), null);
  assert.ok(played.some((p) => p[0] === 'その番号はありません。'));
});

test('hanging up stops the menu', async () => {
  const { call } = fakeCall(['hangup']);
  await assert.rejects(choose(call, menu(['a'])), Hangup);
});

test('caller label', () => {
  const { call } = fakeCall([]);
  assert.equal(call.label, 'Desk (101)');
});
