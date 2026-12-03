// 電話がかかってきてから Discord のボイスチャンネルにつなぐまでの流れ。

import { Hangup } from './call.js';
import { PROMPTS, busyPrompt, itemPrompt, membersPrompt, menuPage } from './prompts.js';
import { BusyError } from './sessions.js';

export const BACK = Symbol('back');
const MAX_MISSES = 3;

/**
 * メニューから 1 つ選ばせる。選ばれた項目、0 番 (戻る) なら BACK、
 * 何度聞いても選ばれなければ null を返す。
 */
export async function choose(call, { intro = [], heading, items, describe, allowBack, timeoutMs }) {
  let page = 0;
  let misses = 0;
  let prefix = [...intro, heading];
  while (misses < MAX_MISSES) {
    const { entries, next } = menuPage(items, page);
    const texts = [
      ...prefix,
      ...entries.flatMap((entry) => describe(entry.key, entry.item)),
      next !== null ? PROMPTS.nextPage : null,
      allowBack ? PROMPTS.backHint : null,
      PROMPTS.repeatHint,
    ];
    prefix = [heading];

    const digit = await call.ask(texts, timeoutMs);
    if (digit === null) {
      misses++;
      continue;
    }
    if (digit === '*') continue;
    if (digit === '9' && next !== null) {
      page = next;
      continue;
    }
    if (digit === '0' && allowBack) return BACK;
    const entry = entries.find((e) => e.key === digit);
    if (entry) return entry.item;
    misses++;
    call.digits.length = 0;
    await call.play([PROMPTS.invalid], { interruptible: false });
  }
  return null;
}

/** 1 本の電話を最後まで扱う。 */
export async function handleCall(call, { directory, sessions, config, log = console }) {
  try {
    await call.answer();
    log.info(`call ${call.id}: from ${call.label}`);
    await runMenus(call, { directory, sessions, config, log });
  } catch (error) {
    if (!(error instanceof Hangup)) log.error(`call ${call.id}: ${error.stack ?? error}`);
  } finally {
    await call.hangup().catch(() => {});
    log.info(`call ${call.id}: ended`);
  }
}

async function runMenus(call, { directory, sessions, config, log }) {
  const timeoutMs = config.menuTimeoutMs;
  let intro = [PROMPTS.welcome];

  for (;;) {
    // --- サーバー ---
    const guilds = directory.guilds();
    if (guilds.length === 0) {
      await call.play([...intro, PROMPTS.noGuilds], { interruptible: false });
      return;
    }
    let guild = guilds[0];
    if (guilds.length > 1) {
      guild = await choose(call, {
        intro,
        heading: PROMPTS.chooseGuild,
        items: guilds,
        describe: (key, g) => [itemPrompt(key, g.name)],
        allowBack: false,
        timeoutMs,
      });
      intro = [];
      if (guild === null) {
        await call.play([PROMPTS.goodbye], { interruptible: false });
        return;
      }
    }

    // --- ボイスチャンネル ---
    for (;;) {
      const channels = directory.voiceChannels(guild.id);
      if (channels.length === 0) {
        await call.play([...intro, PROMPTS.noChannels], { interruptible: false });
        intro = [];
        if (guilds.length > 1) break; // サーバー選びに戻る
        return;
      }
      const channel = await choose(call, {
        intro,
        heading: PROMPTS.chooseChannel,
        items: channels,
        describe: (key, c) => [itemPrompt(key, c.name), membersPrompt(c.members)],
        allowBack: guilds.length > 1,
        timeoutMs,
      });
      intro = [];
      if (channel === BACK) break;
      if (channel === null) {
        await call.play([PROMPTS.goodbye], { interruptible: false });
        return;
      }

      const connected = await connect(call, { guild, channel, sessions, log });
      if (connected) return;
    }
  }
}

/** 選んだチャンネルにつなぎ、電話が切れるまで待つ。つなげなかったら false。 */
async function connect(call, { guild, channel, sessions, log }) {
  log.info(`call ${call.id}: joining ${guild.name} / ${channel.name}`);
  let session;
  try {
    // Discord への接続と「接続しています」の案内を同時に進める。
    const joining = sessions.join(guild.id, channel.id);
    joining.catch(() => {}); // 案内の途中で失敗しても未処理扱いにしない
    await call.play([PROMPTS.connecting], { interruptible: false });
    session = await joining;
  } catch (error) {
    if (error instanceof Hangup) throw error;
    if (error instanceof BusyError) {
      await call.play([busyPrompt(error.channelName)], { interruptible: false });
    } else {
      log.error(`call ${call.id}: could not join: ${error.stack ?? error}`);
      await call.play([PROMPTS.failed], { interruptible: false });
    }
    return false;
  }

  try {
    await call.play([PROMPTS.connected], { interruptible: false });
    await session.addCaller(call);
  } finally {
    session.release();
  }
  await call.waitForEnd();
  return true;
}
