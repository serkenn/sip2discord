// 音声データの変換。電話側は 8 kHz モノラル (slin)、Discord 側は 48 kHz ステレオ。
//
// 電話側を 16 kHz (slin16) にしないのは、Asterisk の ExternalMedia が動的ペイロード番号
// (slin16 は 118) で届いた RTP を捨ててしまい、Discord → 電話の音声が出なくなるため。
// slin は静的な番号 (10) なので受け取ってもらえる。電話機は ulaw (8 kHz) なので音質は変わらない。

export const PHONE_RATE = 8000;
export const DISCORD_RATE = 48000;
export const FRAME_MS = 20;
export const PHONE_FRAME = (PHONE_RATE * FRAME_MS) / 1000; // 160 サンプル
export const DISCORD_FRAME = (DISCORD_RATE * FRAME_MS) / 1000; // 960 サンプル
const RATIO = DISCORD_RATE / PHONE_RATE; // 6

/** 窓関数法のローパスフィルタ係数。cutoff は標本化周波数に対する比。 */
export function lowpass(taps, cutoff) {
  const h = new Float64Array(taps);
  const mid = (taps - 1) / 2;
  let sum = 0;
  for (let i = 0; i < taps; i++) {
    const x = i - mid;
    const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
    const window = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (taps - 1)); // Hamming
    h[i] = sinc * window;
    sum += h[i];
  }
  for (let i = 0; i < taps; i++) h[i] /= sum;
  return h;
}

// 48 kHz で 3.6 kHz より上を落とす (8 kHz の上限 4 kHz に余裕を持たせる)。
const FILTER = lowpass(96, 3600 / DISCORD_RATE);

function clamp16(v) {
  return v > 32767 ? 32767 : v < -32768 ? -32768 : Math.round(v);
}

/** 48 kHz → 8 kHz。フレームをまたいでフィルタの状態を持つ。 */
export class Downsampler {
  constructor() {
    this.history = new Float64Array(FILTER.length - 1);
  }

  reset() {
    this.history.fill(0);
  }

  process(input) {
    const h = FILTER;
    const hist = this.history;
    const n = hist.length;
    const out = new Int16Array(Math.floor(input.length / RATIO));
    const at = (i) => (i < 0 ? hist[n + i] : input[i]);
    for (let o = 0; o < out.length; o++) {
      const base = o * RATIO + RATIO - 1;
      let acc = 0;
      for (let k = 0; k < h.length; k++) acc += h[k] * at(base - k);
      out[o] = clamp16(acc);
    }
    // 入力の末尾を次回のために残す。
    const keep = Math.min(n, input.length);
    hist.copyWithin(0, keep);
    for (let i = 0; i < keep; i++) hist[n - keep + i] = input[input.length - keep + i];
    return out;
  }
}

/** 8 kHz → 48 kHz。0 を挟んでからローパスを掛ける (ポリフェーズ)。 */
export class Upsampler {
  constructor() {
    this.history = new Float64Array(Math.ceil(FILTER.length / RATIO));
  }

  reset() {
    this.history.fill(0);
  }

  process(input) {
    const h = FILTER;
    const hist = this.history;
    const n = hist.length;
    const out = new Int16Array(input.length * RATIO);
    const at = (i) => (i < 0 ? hist[n + i] : input[i]);
    for (let m = 0; m < input.length; m++) {
      for (let p = 0; p < RATIO; p++) {
        let acc = 0;
        for (let j = 0, k = p; k < h.length; j++, k += RATIO) acc += h[k] * at(m - j);
        out[m * RATIO + p] = clamp16(acc * RATIO);
      }
    }
    const keep = Math.min(n, input.length);
    hist.copyWithin(0, keep);
    for (let i = 0; i < keep; i++) hist[n - keep + i] = input[input.length - keep + i];
    return out;
  }
}

/** ネットワークバイトオーダー (ビッグエンディアン) の 16 bit PCM を読む。 */
export function fromBigEndian(buf) {
  const out = new Int16Array(buf.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = buf.readInt16BE(i * 2);
  return out;
}

export function toBigEndian(samples) {
  const buf = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) buf.writeInt16BE(samples[i], i * 2);
  return buf;
}

/** Opus デコーダの出力 (リトルエンディアン・ステレオ交互) をモノラルにする。 */
export function stereoLeToMono(buf) {
  const out = new Int16Array(buf.length >> 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = (buf.readInt16LE(i * 4) + buf.readInt16LE(i * 4 + 2)) >> 1;
  }
  return out;
}

/** モノラルを Opus エンコーダの入力 (リトルエンディアン・ステレオ交互) にする。 */
export function monoToStereoLe(samples) {
  const buf = Buffer.alloc(samples.length * 4);
  for (let i = 0; i < samples.length; i++) {
    buf.writeInt16LE(samples[i], i * 4);
    buf.writeInt16LE(samples[i], i * 4 + 2);
  }
  return buf;
}

/** 複数のフレームを足し合わせる。 */
export function mix(frames, length) {
  const acc = new Int32Array(length);
  for (const frame of frames) {
    for (let i = 0; i < length; i++) acc[i] += frame[i];
  }
  const out = new Int16Array(length);
  for (let i = 0; i < length; i++) out[i] = clamp16(acc[i]);
  return out;
}

export function rms(samples) {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / (samples.length || 1));
}

/**
 * サンプルの FIFO。ネットワークの揺らぎを吸収する。
 * 溜まりすぎたら古いものを捨てて遅延が伸びないようにする。
 */
export class SampleQueue {
  constructor({ frame, startFrames = 2, maxFrames = 10 }) {
    this.frame = frame;
    this.startFrames = startFrames;
    this.maxFrames = maxFrames;
    this.chunks = [];
    this.length = 0;
    this.offset = 0;
    this.running = false;
  }

  push(samples) {
    this.chunks.push(samples);
    this.length += samples.length;
    const max = this.frame * this.maxFrames;
    while (this.length > max) {
      const drop = Math.min(this.length - max, this.chunks[0].length - this.offset);
      this.offset += drop;
      this.length -= drop;
      if (this.offset >= this.chunks[0].length) {
        this.chunks.shift();
        this.offset = 0;
      }
    }
  }

  /** 1 フレーム取り出す。溜まりきっていない、または空なら null。 */
  shift() {
    if (!this.running) {
      if (this.length < this.frame * this.startFrames) return null;
      this.running = true;
    }
    if (this.length < this.frame) {
      this.running = false;
      return null;
    }
    const out = new Int16Array(this.frame);
    let filled = 0;
    while (filled < this.frame) {
      const chunk = this.chunks[0];
      const take = Math.min(this.frame - filled, chunk.length - this.offset);
      out.set(chunk.subarray(this.offset, this.offset + take), filled);
      filled += take;
      this.offset += take;
      if (this.offset >= chunk.length) {
        this.chunks.shift();
        this.offset = 0;
      }
    }
    this.length -= this.frame;
    return out;
  }
}

/**
 * 電話からの音声が話し声かどうか。無音のあいだ Discord に送らないことで、
 * Discord 側で「話している」表示がつきっぱなしにならないようにする。
 */
export class VoiceGate {
  constructor({ threshold = 200, hangoverFrames = 25 } = {}) {
    this.threshold = threshold;
    this.hangoverFrames = hangoverFrames;
    this.remaining = 0;
  }

  update(samples) {
    if (rms(samples) >= this.threshold) this.remaining = this.hangoverFrames;
    else if (this.remaining > 0) this.remaining--;
    return this.remaining > 0;
  }
}
