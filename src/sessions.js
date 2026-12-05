// Discord のボイスチャンネル 1 つぶんの中継。
//
//   電話機 ─┐
//   電話機 ─┼─ Asterisk のミキシングブリッジ ─ ExternalMedia (RTP slin) ─ このプロセス ─ Discord
//
// 同じチャンネルを選んだ電話はすべて同じブリッジに入るので、何台でも一緒に話せる。
// Discord のボットは 1 サーバーにつき 1 チャンネルにしか入れないため、中継もサーバーごとに 1 つ。

import dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import { performance } from 'node:perf_hooks';
import {
  EndBehaviorType,
  VoiceConnectionStatus,
  entersState,
  joinVoiceChannel,
} from '@discordjs/voice';
import OpusScript from 'opusscript';
import { AriError, ignoreMissing } from './ari.js';
import { Hangup } from './call.js';
import {
  DISCORD_FRAME,
  DISCORD_RATE,
  Downsampler,
  FRAME_MS,
  PHONE_FRAME,
  SampleQueue,
  Upsampler,
  VoiceGate,
  fromBigEndian,
  mix,
  monoToStereoLe,
  stereoLeToMono,
  toBigEndian,
} from './audio.js';
import { PROMPTS } from './prompts.js';
import { RtpPacketizer, parseRtp } from './rtp.js';

// Asterisk が slin (8 kHz) に割り当てている静的な RTP ペイロード番号。受信したパケットの値があればそちらに合わせる。
// slin16 などの動的な番号は、Asterisk の ExternalMedia が受け取らずに捨てる (audio.js を参照)。
const SLIN_PAYLOAD_TYPE = 10;
const OPUS_SILENCE = Buffer.from([0xf8, 0xff, 0xfe]);

export class BusyError extends Error {
  constructor(channelName) {
    super(`the bot is already in another voice channel of this server: ${channelName}`);
    this.channelName = channelName;
  }
}

export class Sessions {
  constructor({ ari, client, config, log = console }) {
    this.ari = ari;
    this.client = client;
    this.config = config;
    this.log = log;
    this.byGuild = new Map();
    // ExternalMedia のチャネルも Stasis アプリに入ってくるので、電話と区別するために覚えておく。
    this.mediaChannels = new Set();
  }

  get(guildId) {
    return this.byGuild.get(guildId);
  }

  /** チャンネルの中継を用意する (既にあれば使い回す)。使い終わったら release() すること。 */
  async join(guildId, channelId) {
    let session = this.byGuild.get(guildId);
    if (session && session.channelId !== channelId) throw new BusyError(session.channelName);
    if (!session) {
      session = new VcSession({ sessions: this, guildId, channelId });
      this.byGuild.set(guildId, session);
      session.once('closed', () => {
        if (this.byGuild.get(guildId) === session) this.byGuild.delete(guildId);
      });
      session.opening = session.open().catch(async (error) => {
        await session.close();
        throw error;
      });
    }
    session.holds++;
    try {
      await session.opening;
    } catch (error) {
      session.holds--;
      throw error;
    }
    return session;
  }

  async closeAll() {
    await Promise.allSettled([...this.byGuild.values()].map((s) => s.close()));
  }
}

class VcSession extends EventEmitter {
  constructor({ sessions, guildId, channelId }) {
    super();
    this.ari = sessions.ari;
    this.client = sessions.client;
    this.config = sessions.config;
    this.log = sessions.log;
    this.mediaChannels = sessions.mediaChannels;
    this.guildId = guildId;
    this.channelId = channelId;
    this.holds = 0;
    this.callers = new Set();
    this.users = new Map(); // Discord のユーザー ID → { queue, decoder, stream }
    this.closing = null;

    this.uplink = new SampleQueue({ frame: PHONE_FRAME, startFrames: 2, maxFrames: 6 });
    this.upsampler = new Upsampler();
    this.downsampler = new Downsampler();
    this.downActive = false;
    this.gate = new VoiceGate();
    this.trailingSilence = 0;
    this.encoder = new OpusScript(DISCORD_RATE, 2, OpusScript.Application.VOIP);
    this.packetizer = new RtpPacketizer({ payloadType: SLIN_PAYLOAD_TYPE });
    this.rtpTarget = null;
    // 音声がどこで途切れているかを調べるための数。一定時間ごとにログに出す。
    this.stats = newStats();
  }

  get channel() {
    return this.client.channels.cache.get(this.channelId);
  }

  get channelName() {
    return this.channel?.name ?? '';
  }

  get tag() {
    return `vc ${this.channelName || this.channelId}`;
  }

  async open() {
    const guild = this.client.guilds.cache.get(this.guildId);
    if (!guild) throw new Error(`unknown guild ${this.guildId}`);

    // RTP を受ける UDP ソケット。送るのも同じソケットから (Asterisk の strictrtp に合わせる)。
    this.udp = dgram.createSocket('udp4');
    this.udp.on('message', (msg, rinfo) => this.onRtp(msg, rinfo));
    this.udp.on('error', (error) => this.log.warn(`${this.tag}: udp: ${error.message}`));
    await new Promise((resolve) => this.udp.bind(0, this.config.rtpHost, resolve));
    const port = this.udp.address().port;

    this.bridge = await this.ari.request('POST', '/bridges', {
      type: 'mixing',
      name: `discord-${this.channelId}`,
    });
    const media = await this.ari.request('POST', '/channels/externalMedia', {
      app: this.config.ari.app,
      external_host: `${this.config.rtpHost}:${port}`,
      format: 'slin',
      encapsulation: 'rtp',
      transport: 'udp',
      direction: 'both',
    });
    this.mediaChannelId = media.id;
    this.mediaChannels.add(media.id);
    const vars = media.channelvars ?? {};
    if (vars.UNICASTRTP_LOCAL_PORT) {
      const address = vars.UNICASTRTP_LOCAL_ADDRESS;
      this.rtpTarget = {
        address: !address || address === '0.0.0.0' ? this.config.rtpHost : address,
        port: Number(vars.UNICASTRTP_LOCAL_PORT),
      };
    }
    await this.ari.request('POST', `/bridges/${this.bridge.id}/addChannel`, { channel: media.id });

    this.connection = joinVoiceChannel({
      guildId: this.guildId,
      channelId: this.channelId,
      adapterCreator: guild.voiceAdapterCreator,
      selfDeaf: false,
      selfMute: false,
      debug: this.config.debug,
    });
    if (this.config.debug) {
      this.connection.on('debug', (message) => this.log.info(`${this.tag}: voice debug: ${message}`));
    }
    this.connection.on(VoiceConnectionStatus.Disconnected, async () => {
      // 別のチャンネルへ移されたときなどは自動でつなぎ直る。戻らなければ終わりにする。
      try {
        await Promise.race([
          entersState(this.connection, VoiceConnectionStatus.Signalling, 5000),
          entersState(this.connection, VoiceConnectionStatus.Connecting, 5000),
        ]);
      } catch {
        this.connection.destroy();
      }
    });
    this.connection.on(VoiceConnectionStatus.Destroyed, () => this.close({ discordLost: true }));
    this.connection.on('error', (error) => this.log.warn(`${this.tag}: voice: ${error.message}`));
    await entersState(this.connection, VoiceConnectionStatus.Ready, 20000);

    const receiver = this.connection.receiver;
    receiver.speaking.on('start', (userId) => {
      this.stats.speakingStarts++;
      this.subscribe(userId);
    });

    this.startClock();
    this.statsTimer = setInterval(() => this.logStats(), 10000);
    this.log.info(`${this.tag}: open (rtp ${this.config.rtpHost}:${port})`);
  }

  // --- 電話 ---------------------------------------------------------

  async addCaller(call) {
    if (this.closing) throw new Error('session is closing');
    if (call.ended) throw new Hangup();
    try {
      await this.ari.request('POST', `/bridges/${this.bridge.id}/addChannel`, { channel: call.id });
    } catch (error) {
      // ブリッジに入れる直前に切られた
      if (error instanceof AriError && error.status === 404 && call.ended) throw new Hangup();
      throw error;
    }
    this.callers.add(call);
    call.session = this;
    this.log.info(`${this.tag}: ${call.label} joined (${this.callers.size} on the phone)`);
    this.announce(`📞 ${call.label} が電話から参加しました`);
  }

  removeCaller(call) {
    if (!this.callers.delete(call)) return;
    call.session = null;
    this.log.info(`${this.tag}: ${call.label} left (${this.callers.size} on the phone)`);
    this.announce(`📞 ${call.label} が退出しました`);
    this.closeIfIdle();
  }

  release() {
    this.holds--;
    this.closeIfIdle();
  }

  closeIfIdle() {
    if (this.holds <= 0 && this.callers.size === 0) this.close();
  }

  announce(text) {
    if (!this.config.announce) return;
    const channel = this.channel;
    if (!channel?.isTextBased?.()) return;
    channel.send({ content: text, allowedMentions: { parse: [] } }).catch((error) => {
      this.log.warn(`${this.tag}: could not post to the channel chat: ${error.message}`);
    });
  }

  // --- 音声 ---------------------------------------------------------

  onRtp(msg, rinfo) {
    const packet = parseRtp(msg);
    if (!packet || packet.payload.length === 0) return;
    // 返送先と番号は、実際に届いたパケットに合わせる。
    this.rtpTarget = { address: rinfo.address, port: rinfo.port };
    this.packetizer.payloadType = packet.payloadType;
    this.stats.rtpIn++;
    this.uplink.push(fromBigEndian(packet.payload));
  }

  subscribe(userId) {
    if (this.users.has(userId) || userId === this.client.user.id) return;
    const stream = this.connection.receiver.subscribe(userId, {
      end: { behavior: EndBehaviorType.AfterSilence, duration: 1000 },
    });
    const user = {
      stream,
      decoder: new OpusScript(DISCORD_RATE, 2, OpusScript.Application.VOIP),
      queue: new SampleQueue({ frame: DISCORD_FRAME, startFrames: 3, maxFrames: 10 }),
    };
    this.users.set(userId, user);
    this.stats.subscriptions++;
    if (this.config.debug) this.log.info(`${this.tag}: listening to user ${userId}`);
    stream.on('data', (packet) => {
      this.stats.opusIn++;
      try {
        user.queue.push(stereoLeToMono(user.decoder.decode(packet)));
      } catch (error) {
        // 壊れたパケットは捨てる
        this.stats.decodeErrors++;
        this.stats.lastError = `opus decode: ${error.message}`;
      }
    });
    const done = () => {
      if (this.users.get(userId) !== user) return;
      this.users.delete(userId);
      user.decoder.delete();
    };
    stream.once('end', done);
    stream.once('close', done);
    stream.on('error', (error) => {
      this.stats.streamErrors++;
      this.stats.lastError = `receive stream: ${error.message}`;
    });
  }

  startClock() {
    let start = performance.now();
    let n = 0;
    const loop = () => {
      if (this.closing) return;
      try {
        this.tick();
      } catch (error) {
        this.log.error(`${this.tag}: ${error.stack ?? error}`);
      }
      n++;
      let wait = start + n * FRAME_MS - performance.now();
      if (wait < -100) {
        // 大きく遅れたら追いつこうとせず、今から数え直す。
        start = performance.now();
        n = 0;
        wait = 0;
      }
      this.timer = setTimeout(loop, Math.max(0, wait));
    };
    loop();
  }

  /** 20 ms ごとに、両方向の音声を 1 フレームずつ送る。 */
  tick() {
    // Discord → 電話: 話している人の声を足し合わせる。
    const frames = [];
    for (const user of this.users.values()) {
      const frame = user.queue.shift();
      if (frame) frames.push(frame);
    }
    if (frames.length > 0 && this.rtpTarget) {
      const pcm = this.downsampler.process(mix(frames, DISCORD_FRAME));
      const packet = this.packetizer.packet(toBigEndian(pcm), PHONE_FRAME);
      this.udp.send(packet, this.rtpTarget.port, this.rtpTarget.address);
      this.stats.rtpOut++;
      this.downActive = true;
    } else {
      this.packetizer.skip(PHONE_FRAME);
      if (this.downActive) this.downsampler.reset();
      this.downActive = false;
    }

    // 電話 → Discord: 声があるときだけ送り、黙ったら無音を 5 つ送って「話し中」表示を消す。
    const frame = this.uplink.shift();
    const voice = frame ? this.upsampler.process(frame) : null;
    if (frame && this.gate.update(frame)) {
      const opus = this.encoder.encode(monoToStereoLe(voice), DISCORD_FRAME);
      this.connection.setSpeaking(true);
      this.connection.playOpusPacket(opus);
      this.stats.opusOut++;
      this.trailingSilence = 5;
    } else if (this.trailingSilence > 0) {
      this.connection.playOpusPacket(OPUS_SILENCE);
      if (--this.trailingSilence === 0) this.connection.setSpeaking(false);
    }
  }

  logStats() {
    const s = this.stats;
    const target = this.rtpTarget ? `${this.rtpTarget.address}:${this.rtpTarget.port}` : 'unknown';
    this.log.info(
      `${this.tag}: stats 10s: phone->discord rtp in ${s.rtpIn}, opus out ${s.opusOut}` +
        ` | discord->phone speaking ${s.speakingStarts}, subscribed ${s.subscriptions},` +
        ` opus in ${s.opusIn}, decode errors ${s.decodeErrors}, stream errors ${s.streamErrors},` +
        ` rtp out ${s.rtpOut} to ${target} pt ${this.packetizer.payloadType}` +
        (s.lastError ? ` | last error: ${s.lastError}` : ''),
    );
    this.stats = newStats();
  }

  // --- 後片付け -----------------------------------------------------

  close({ discordLost = false } = {}) {
    if (!this.closing) this.closing = this.shutdown(discordLost);
    return this.closing;
  }

  async shutdown(discordLost) {
    clearTimeout(this.timer);
    clearInterval(this.statsTimer);
    this.log.info(`${this.tag}: closing${discordLost ? ' (Discord connection lost)' : ''}`);
    const callers = [...this.callers];
    this.callers.clear();
    if (discordLost) {
      await Promise.allSettled(
        callers.map((c) => c.play([PROMPTS.disconnected], { interruptible: false })),
      );
    }
    await Promise.allSettled(callers.map((c) => c.hangup()));

    if (this.connection && this.connection.state.status !== VoiceConnectionStatus.Destroyed) {
      this.connection.destroy();
    }
    const cleanup = [];
    if (this.mediaChannelId) {
      cleanup.push(ignoreMissing(this.ari.request('DELETE', `/channels/${this.mediaChannelId}`)));
    }
    if (this.bridge) {
      cleanup.push(ignoreMissing(this.ari.request('DELETE', `/bridges/${this.bridge.id}`)));
    }
    const results = await Promise.allSettled(cleanup);
    for (const r of results) {
      if (r.status === 'rejected') this.log.warn(`${this.tag}: cleanup: ${r.reason.message}`);
    }
    if (this.mediaChannelId) this.mediaChannels.delete(this.mediaChannelId);
    this.udp?.close();
    for (const user of this.users.values()) {
      user.stream.destroy();
      user.decoder.delete();
    }
    this.users.clear();
    this.encoder.delete();
    this.emit('closed');
  }
}

function newStats() {
  return {
    rtpIn: 0,
    opusOut: 0,
    speakingStarts: 0,
    subscriptions: 0,
    opusIn: 0,
    decodeErrors: 0,
    streamErrors: 0,
    rtpOut: 0,
    lastError: null,
  };
}
