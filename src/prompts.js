// 音声案内の文章。

export const PROMPTS = {
  welcome: 'ディスコードにつなぎます。',
  chooseGuild: 'サーバーを選んでください。',
  chooseChannel: 'ボイスチャンネルを選んでください。',
  nextPage: '9番、ほかの候補。',
  repeatHint: 'もう一度聞くときは、米印を押してください。',
  backHint: 'サーバーを選び直すときは、0を押してください。',
  invalid: 'その番号はありません。',
  noGuilds: '接続できるサーバーがありません。',
  noChannels: 'このサーバーには、接続できるボイスチャンネルがありません。',
  connecting: '接続しています。',
  connected: '接続しました。終わるときは、受話器を置いてください。',
  failed: '接続できませんでした。',
  goodbye: '通話を終わります。',
  disconnected: 'ディスコードとの接続が切れました。',
};

/** 読み上げられない絵文字や飾り記号を除く。何も残らなければ null。 */
export function speakableName(name) {
  const cleaned = name
    .replace(/\p{Extended_Pictographic}|\p{Emoji_Modifier}|[‍︎️⃣]/gu, ' ')
    .replace(/[|｜┃│¦•・‧∙★☆♪♫#＃【】「」『』[\]{}<>＜＞〈〉《》=＝_＿-]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  return /[\p{L}\p{N}]/u.test(cleaned) ? cleaned : null;
}

export function itemPrompt(key, name) {
  return `${key}番、${speakableName(name) ?? '名前のないチャンネル'}。`;
}

export function membersPrompt(count) {
  return count > 0 ? `${count}人が参加中。` : null;
}

export function busyPrompt(channelName) {
  const name = speakableName(channelName);
  return name
    ? `このサーバーでは、いま、${name}、につないでいます。`
    : 'このサーバーでは、いま、ほかのボイスチャンネルにつないでいます。';
}

const PAGE_SIZE = 8;

/**
 * メニューの 1 ページぶん。9 件までなら 1〜9 番に全部並べる。
 * それより多ければ 1 ページ 8 件にして、9 番で次のページへ進む (最後まで行ったら最初に戻る)。
 */
export function menuPage(items, page) {
  if (items.length <= 9) {
    return { entries: items.map((item, i) => ({ key: String(i + 1), item })), next: null };
  }
  const pages = Math.ceil(items.length / PAGE_SIZE);
  const current = ((page % pages) + pages) % pages;
  const slice = items.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE);
  return {
    entries: slice.map((item, i) => ({ key: String(i + 1), item })),
    next: (current + 1) % pages,
  };
}
