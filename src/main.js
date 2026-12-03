// sip2discord: 内線電話から音声案内で Discord のボイスチャンネルを選んで参加する。

import { Client, Events, GatewayIntentBits } from 'discord.js';
import { Ari } from './ari.js';
import { Call } from './call.js';
import { ConfigError, loadConfig } from './config.js';
import { Directory } from './directory.js';
import { handleCall } from './ivr.js';
import { PROMPTS, itemPrompt } from './prompts.js';
import { Sessions } from './sessions.js';
import { Tts } from './tts.js';

const log = {
  info: (msg) => console.log(msg),
  warn: (msg) => console.warn(`warning: ${msg}`),
  error: (msg) => console.error(`error: ${msg}`),
};

let config;
try {
  config = loadConfig();
} catch (error) {
  if (error instanceof ConfigError) {
    console.error(`sip2discord: ${error.message}`);
    process.exit(2);
  }
  throw error;
}

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
});
const ari = new Ari(config.ari, log);
const tts = new Tts({ ...config.voicevox, cacheDir: config.cacheDir }, { log });
const directory = new Directory(client, { guildIds: config.guildIds });
const sessions = new Sessions({ ari, client, config, log });
const calls = new Map();

// --- ARI のイベント -----------------------------------------------

ari.on('StasisStart', (event) => {
  const channel = event.channel;
  // 中継用の ExternalMedia チャネルは電話ではない。
  if (sessions.mediaChannels.has(channel.id) || channel.name.startsWith('UnicastRTP/')) return;
  const call = new Call({ ari, tts, log }, event);
  calls.set(call.id, call);
  if (!client.isReady()) {
    log.warn(`call ${call.id}: Discord is not connected yet`);
    call.hangup().catch(() => {});
    return;
  }
  handleCall(call, { directory, sessions, config, log }).finally(() => calls.delete(call.id));
});

ari.on('StasisEnd', (event) => {
  const call = calls.get(event.channel.id);
  if (!call) return;
  call.onEnd();
  call.session?.removeCaller(call);
});

ari.on('ChannelDtmfReceived', (event) => calls.get(event.channel.id)?.onDtmf(event.digit));

ari.on('PlaybackFinished', (event) => {
  const target = event.playback.target_uri ?? '';
  const call = calls.get(target.replace(/^channel:/, ''));
  call?.onPlaybackFinished(event.playback.id);
});

// --- Discord ------------------------------------------------------

// 誰かがボットを別のチャンネルへ移したら、そのチャンネルの中継として扱う。
client.on(Events.VoiceStateUpdate, (before, after) => {
  if (after.id !== client.user?.id) return;
  const session = sessions.get(after.guild.id);
  if (session && after.channelId && after.channelId !== session.channelId) {
    log.info(`vc: moved to ${after.channel?.name ?? after.channelId}`);
    session.channelId = after.channelId;
  }
});

/** よく使う案内を先に作っておき、初めての電話でも待たせないようにする。 */
async function prewarm() {
  const texts = [...Object.values(PROMPTS)];
  const guilds = directory.guilds();
  guilds.forEach((g, i) => texts.push(itemPrompt(String(i + 1), g.name)));
  for (const g of guilds) {
    directory.voiceChannels(g.id).forEach((c, i) => texts.push(itemPrompt(String((i % 8) + 1), c.name)));
  }
  for (let n = 1; n <= 10; n++) texts.push(`${n}人が参加中。`);
  // VOICEVOX API のレート制限 (60 秒に 30 回) に配慮して、1 つずつ順に作る。
  for (const text of new Set(texts)) await tts.prepare(text);
}

client.once(Events.ClientReady, async () => {
  log.info(`discord: logged in as ${client.user.tag}, ${client.guilds.cache.size} servers`);
  for (const g of directory.guilds()) {
    log.info(`discord: ${g.name}: ${directory.voiceChannels(g.id).length} voice channels`);
  }
  ari.connect();
  await prewarm().catch((error) => log.warn(`prewarm: ${error.message}`));
  setInterval(() => prewarm().catch(() => {}), 10 * 60 * 1000).unref();
});

async function shutdown(signal) {
  log.info(`received ${signal}, shutting down`);
  await sessions.closeAll();
  ari.close();
  await client.destroy();
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

await client.login(config.discordToken);
