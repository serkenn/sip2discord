// VOICEVOX API で案内の音声を作り、Asterisk から読める場所に置く。
// 同じ文章は 2 回目以降はファイルを使い回す。

import { createHash } from 'node:crypto';
import { mkdir, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const SAMPLE_RATE = 8000; // 電話 (G.711) と同じ。Asterisk が変換なしで再生できる。

export class Tts {
  constructor({ url, speaker, speed, cacheDir }, { log = console, post } = {}) {
    this.url = url;
    this.speaker = speaker;
    this.speed = speed;
    this.dir = path.join(cacheDir, 'prompts');
    this.log = log;
    this.post = post ?? ((p, body) => this.httpPost(p, body));
    this.pending = new Map();
  }

  /** 文章の音声ファイルのパス (拡張子なし)。Asterisk の sound: にそのまま渡せる。 */
  pathFor(text) {
    const key = createHash('sha256')
      .update(`${this.speaker}\n${this.speed}\n${text}`)
      .digest('hex')
      .slice(0, 32);
    return path.join(this.dir, key);
  }

  /** 音声を用意してパス (拡張子なし) を返す。作れなければ null。 */
  async prepare(text) {
    const base = this.pathFor(text);
    try {
      await stat(base + '.wav');
      return base;
    } catch {
      // まだ無い
    }
    if (!this.pending.has(base)) {
      const job = this.synthesizeTo(text, base)
        .then(() => base)
        .catch((error) => {
          this.log.warn(`tts: failed to synthesize "${text}": ${error.message}`);
          return null;
        })
        .finally(() => this.pending.delete(base));
      this.pending.set(base, job);
    }
    return this.pending.get(base);
  }

  async synthesizeTo(text, base) {
    this.log.info(`tts: synthesizing "${text}"`);
    const query = JSON.parse(
      (await this.post('/v1/audio_query', { text, speaker: this.speaker })).toString(),
    );
    query.outputSamplingRate = SAMPLE_RATE;
    query.outputStereo = false;
    query.speedScale = this.speed;
    // 前後の無音を詰めて、メニューの項目どうしが間延びしないようにする。
    query.prePhonemeLength = 0.05;
    query.postPhonemeLength = 0.15;
    const wav = await this.post('/v1/synthesis', { speaker: this.speaker, audioQuery: query });
    // Asterisk のコンテナが別のユーザーで読むので、ディレクトリもファイルも誰でも読めるようにする。
    await mkdir(this.dir, { recursive: true, mode: 0o755 });
    const tmp = `${base}.${process.pid}.tmp`;
    await writeFile(tmp, wav, { mode: 0o644 });
    await rename(tmp, base + '.wav');
  }

  async httpPost(p, body) {
    for (let attempt = 0; ; attempt++) {
      const response = await fetch(this.url + p, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'sip2discord' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30000),
      });
      // 429 はレート制限。少し待ってやり直す。
      if (response.status === 429 && attempt < 3) {
        await new Promise((resolve) => setTimeout(resolve, 5000 * (attempt + 1)));
        continue;
      }
      if (!response.ok) throw new Error(`VOICEVOX ${p}: ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    }
  }
}
