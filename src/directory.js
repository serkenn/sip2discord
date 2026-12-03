// メニューに並べる Discord のサーバーとボイスチャンネル。

import { ChannelType, PermissionFlagsBits } from 'discord.js';

const NEEDED = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.Connect,
  PermissionFlagsBits.Speak,
];

export class Directory {
  constructor(client, { guildIds = [] } = {}) {
    this.client = client;
    this.guildIds = guildIds;
  }

  /** 選べるサーバー。SIP2DISCORD_GUILDS があればその順、無ければ名前順。 */
  guilds() {
    const cache = this.client.guilds.cache;
    const guilds = this.guildIds.length
      ? this.guildIds.map((id) => cache.get(id)).filter(Boolean)
      : [...cache.values()].sort((a, b) => a.name.localeCompare(b.name, 'ja'));
    return guilds.map((g) => ({ id: g.id, name: g.name }));
  }

  /** ボットが入って話せるボイスチャンネル。Discord の並び順。 */
  voiceChannels(guildId) {
    const guild = this.client.guilds.cache.get(guildId);
    if (!guild?.members.me) return [];
    const me = guild.members.me;
    return [...guild.channels.cache.values()]
      .filter((c) => c.type === ChannelType.GuildVoice)
      .filter((c) => c.permissionsFor(me)?.has(NEEDED))
      // 満員のチャンネルは、ボットが既に入っているときだけ選べる。
      .filter((c) => !c.full || c.members.has(me.id))
      .sort((a, b) => a.rawPosition - b.rawPosition)
      .map((c) => ({
        id: c.id,
        name: c.name,
        members: c.members.filter((m) => m.id !== me.id).size,
      }));
  }
}
