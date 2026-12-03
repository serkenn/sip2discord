// 環境変数から設定を読む。

const DEFAULTS = {
  SIP2DISCORD_ARI_URL: 'http://127.0.0.1:8088',
  SIP2DISCORD_ARI_USER: 'sip2discord',
  SIP2DISCORD_APP: 'sip2discord',
  SIP2DISCORD_RTP_HOST: '127.0.0.1',
  SIP2DISCORD_CACHE_DIR: '/var/lib/sip2discord',
  SIP2DISCORD_VOICEVOX_URL: 'https://voicevox-api.swiftlybot.com',
  SIP2DISCORD_SPEAKER: '3',
  SIP2DISCORD_SPEED: '1.0',
  SIP2DISCORD_ANNOUNCE: '1',
  SIP2DISCORD_MENU_TIMEOUT: '7',
};

export class ConfigError extends Error {}

function required(env, name) {
  const value = env[name];
  if (!value) throw new ConfigError(`${name} is not set`);
  return value;
}

function number(env, name) {
  const raw = env[name] ?? DEFAULTS[name];
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new ConfigError(`${name} is not a number: ${raw}`);
  return value;
}

function list(value) {
  return (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function loadConfig(env = process.env) {
  const get = (name) => env[name] ?? DEFAULTS[name];
  return {
    discordToken: required(env, 'SIP2DISCORD_TOKEN'),
    // 空ならボットが入っているすべてのサーバー。指定すればその順でメニューに並ぶ。
    guildIds: list(env.SIP2DISCORD_GUILDS),
    ari: {
      url: get('SIP2DISCORD_ARI_URL').replace(/\/+$/, ''),
      user: get('SIP2DISCORD_ARI_USER'),
      password: required(env, 'SIP2DISCORD_ARI_PASSWORD'),
      app: get('SIP2DISCORD_APP'),
    },
    rtpHost: get('SIP2DISCORD_RTP_HOST'),
    cacheDir: get('SIP2DISCORD_CACHE_DIR'),
    voicevox: {
      url: get('SIP2DISCORD_VOICEVOX_URL').replace(/\/+$/, ''),
      speaker: number(env, 'SIP2DISCORD_SPEAKER'),
      speed: number(env, 'SIP2DISCORD_SPEED'),
    },
    announce: get('SIP2DISCORD_ANNOUNCE') !== '0',
    menuTimeoutMs: number(env, 'SIP2DISCORD_MENU_TIMEOUT') * 1000,
    // Discord の音声接続 (DAVE を含む) の詳しいログを出す。
    debug: env.SIP2DISCORD_DEBUG === '1',
  };
}
