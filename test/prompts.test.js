import assert from 'node:assert/strict';
import { test } from 'node:test';
import { itemPrompt, membersPrompt, menuPage, speakableName } from '../src/prompts.js';

test('decorations and emoji are removed from names', () => {
  assert.equal(speakableName('🔊｜雑談'), '雑談');
  assert.equal(speakableName('【作業】もくもく会'), '作業 もくもく会');
  assert.equal(speakableName('general-voice'), 'general voice');
  assert.equal(speakableName('ゲーム部'), 'ゲーム部');
  assert.equal(speakableName('👨‍👩‍👧🎮'), null);
});

test('item and member prompts', () => {
  assert.equal(itemPrompt('2', '🎮 ゲーム'), '2番、ゲーム。');
  assert.equal(itemPrompt('1', '🎮'), '1番、名前のないチャンネル。');
  assert.equal(membersPrompt(0), null);
  assert.equal(membersPrompt(3), '3人が参加中。');
});

test('up to nine items fit on one page', () => {
  const page = menuPage([...'abcdefghi'], 0);
  assert.equal(page.entries.length, 9);
  assert.equal(page.entries[8].key, '9');
  assert.equal(page.next, null);
});

test('more than nine items are paged by eight and wrap around', () => {
  const items = [...'abcdefghijklmnopq']; // 17
  const p0 = menuPage(items, 0);
  assert.deepEqual(p0.entries.map((e) => e.item).join(''), 'abcdefgh');
  assert.equal(p0.next, 1);
  const p2 = menuPage(items, 2);
  assert.deepEqual(p2.entries.map((e) => `${e.key}${e.item}`), ['1q']);
  assert.equal(p2.next, 0);
});
