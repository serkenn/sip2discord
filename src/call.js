// 電話 1 本ぶんの操作。案内を流し、押されたボタン (DTMF) を受け取る。

import { randomUUID } from 'node:crypto';
import { AriError, ignoreMissing } from './ari.js';

/** 相手が電話を切った。 */
export class Hangup extends Error {
  constructor() {
    super('caller hung up');
  }
}

export class Call {
  constructor({ ari, tts, log = console }, event) {
    this.ari = ari;
    this.tts = tts;
    this.log = log;
    this.id = event.channel.id;
    this.callerName = event.channel.caller?.name ?? '';
    this.callerNumber = event.channel.caller?.number ?? '';
    // ダイヤルプランから渡される発信元のエンドポイント名 (内線番号か拠点トランク名)
    this.source = event.args?.[0] ?? '';
    this.digits = [];
    this.finishedPlaybacks = new Set();
    this.waiters = [];
    this.ended = false;
    this.session = null;
  }

  get label() {
    const number = this.callerNumber || this.source;
    if (this.callerName && this.callerName !== number) return `${this.callerName} (${number})`;
    return number || '電話';
  }

  // --- ARI のイベントから呼ばれる -------------------------------

  onDtmf(digit) {
    this.digits.push(digit);
    this.notify();
  }

  onPlaybackFinished(id) {
    this.finishedPlaybacks.add(id);
    this.notify();
  }

  onEnd() {
    this.ended = true;
    this.notify();
  }

  // --- 待ち合わせ -------------------------------------------------

  notify() {
    const waiters = this.waiters;
    this.waiters = [];
    for (const wake of waiters) wake();
  }

  /** check() が undefined 以外を返すまで待つ。時間切れなら undefined。切られたら Hangup。 */
  async waitUntil(check, timeoutMs = Infinity) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (this.ended) throw new Hangup();
      const value = check();
      if (value !== undefined) return value;
      const left = deadline - Date.now();
      if (left <= 0) return undefined;
      await new Promise((resolve) => {
        this.waiters.push(resolve);
        if (left !== Infinity) setTimeout(resolve, left);
      });
    }
  }

  async waitForEnd() {
    await this.waitUntil(() => undefined).catch((error) => {
      if (!(error instanceof Hangup)) throw error;
    });
  }

  // --- 操作 -------------------------------------------------------

  async channelRequest(method, path, query) {
    if (this.ended) throw new Hangup();
    try {
      return await this.ari.request(method, `/channels/${this.id}${path}`, query);
    } catch (error) {
      // チャネルがもう無いのは、相手が切ったとき。
      if (error instanceof AriError && error.status === 404) {
        this.onEnd();
        throw new Hangup();
      }
      throw error;
    }
  }

  answer() {
    return this.channelRequest('POST', '/answer');
  }

  async hangup() {
    if (this.ended) return;
    await ignoreMissing(this.ari.request('DELETE', `/channels/${this.id}`));
  }

  /**
   * 文章を順に読み上げる。interruptible なら、ボタンが押された時点で止める。
   * 押されたボタンは digits に残るので、続けて readDigit() で受け取れる。
   */
  async play(texts, { interruptible = true } = {}) {
    const paths = (await Promise.all(texts.filter(Boolean).map((t) => this.tts.prepare(t)))).filter(
      Boolean,
    );
    if (paths.length === 0) return;
    if (interruptible && this.digits.length > 0) return;

    const id = randomUUID();
    await this.channelRequest('POST', `/play/${id}`, {
      media: paths.map((p) => `sound:${p}`).join(','),
    });
    try {
      await this.waitUntil(() => {
        if (this.finishedPlaybacks.has(id)) return true;
        if (interruptible && this.digits.length > 0) return true;
        return undefined;
      });
    } finally {
      if (!this.finishedPlaybacks.delete(id)) {
        await ignoreMissing(this.ari.request('DELETE', `/playbacks/${id}`)).catch(() => {});
      }
    }
  }

  /** ボタンを 1 つ受け取る。時間切れなら null。 */
  async readDigit(timeoutMs) {
    const digit = await this.waitUntil(() => this.digits.shift(), timeoutMs);
    return digit ?? null;
  }

  /** 案内を流し、そのあいだか後に押されたボタンを返す。 */
  async ask(texts, timeoutMs) {
    this.digits.length = 0;
    await this.play(texts);
    return this.readDigit(timeoutMs);
  }
}
