# sip2discord

内線電話から Discord のボイスチャンネル (VC) に参加するサービス。内線で **500** をダイヤルすると、音声案内に従ってサーバーと VC をボタンで選び、そのまま電話機で Discord の会話を聞いて話せる。

```
「ディスコードにつなぎます。サーバーを選んでください。1番、〇〇。2番、△△。……」  → 1
「ボイスチャンネルを選んでください。1番、雑談。3人が参加中。2番、作業通話。……」 → 1
「接続しています。」「接続しました。終わるときは、受話器を置いてください。」
```

- 同じ VC を選んだ電話は、何台でも一緒に話せる。
- 電話が参加・退出すると、その VC のチャットに `📞 Kentaro Desk (101) が電話から参加しました` と書き込む (Discord 側に、電話で聞いている人がいることがわかるように)。
- 最後の電話が切れると、ボットは VC から抜ける。

## 仕組み

```mermaid
flowchart LR
    PH["内線電話機"] -->|"500 をダイヤル"| AST["Asterisk"]
    AST <-->|"ARI (127.0.0.1:8088)<br/>案内・ボタン・ブリッジ操作"| SVC["sip2discord"]
    AST <-->|"RTP slin16<br/>(ExternalMedia)"| SVC
    SVC <-->|"音声 (Opus, DAVE)"| DC(["Discord"])
    SVC -->|"音声合成"| VV(["VOICEVOX API"])
    SVC -->|"WAV を書き出す"| DIR[("/var/lib/sip2discord")]
    DIR -->|"再生"| AST
```

1. ダイヤルプランが通話を ARI の Stasis アプリ `sip2discord` に渡す。
2. sip2discord が案内を VOICEVOX API で合成し、Asterisk に再生させる。押されたボタン (DTMF) でサーバーと VC を選ぶ。
3. 選んだ VC ごとに Asterisk のミキシングブリッジを 1 つ作り、ExternalMedia チャネル (16 kHz の RTP) を入れる。電話もこのブリッジに入る。
4. sip2discord はブリッジの音声を 48 kHz の Opus にして Discord へ送り、Discord で話している人の声を混ぜて 16 kHz に落としてブリッジへ返す。

Discord のボットは 1 つのサーバーで 1 つの VC にしか入れない。同じサーバーの別の VC につながっているあいだに別の VC を選ぶと、「いま、〇〇につないでいます」と案内して選び直しになる。

### ボタン

| ボタン | 働き |
| --- | --- |
| `1`〜`9` | 番号の項目を選ぶ。10 件以上あるときは 1 ページ 8 件で、`9` が「ほかの候補」 |
| `*` | 案内をもう一度聞く |
| `0` | (VC 選びで) サーバー選びに戻る |

案内の途中でもボタンを押せる。何も押さないか、無い番号を 3 回押すと切れる。

## 設定

環境変数で指定する。

| 変数 | 既定値 | 内容 |
| --- | --- | --- |
| `SIP2DISCORD_TOKEN` | (必須) | Discord ボットのトークン |
| `SIP2DISCORD_ARI_PASSWORD` | (必須) | Asterisk の `ari.conf` に書いたパスワード |
| `SIP2DISCORD_GUILDS` | なし | メニューに出すサーバーの ID をカンマ区切りで。その順に 1 番、2 番…となる。省略するとボットが入っている全サーバーを名前順に並べる |
| `SIP2DISCORD_ANNOUNCE` | `1` | `0` にすると、VC のチャットへの書き込みをやめる |
| `SIP2DISCORD_MENU_TIMEOUT` | `7` | 案内のあと、ボタンを待つ秒数 |
| `SIP2DISCORD_ARI_URL` | `http://127.0.0.1:8088` | ARI |
| `SIP2DISCORD_ARI_USER` | `sip2discord` | ARI のユーザー名 |
| `SIP2DISCORD_APP` | `sip2discord` | Stasis アプリ名。ダイヤルプランの `Stasis()` と合わせる |
| `SIP2DISCORD_RTP_HOST` | `127.0.0.1` | Asterisk と RTP をやり取りするアドレス |
| `SIP2DISCORD_CACHE_DIR` | `/var/lib/sip2discord` | 案内の音声の置き場所。Asterisk から同じパスで読めること |
| `SIP2DISCORD_VOICEVOX_URL` | `https://voicevox-api.swiftlybot.com` | VOICEVOX API |
| `SIP2DISCORD_SPEAKER` | `3` | 話者 ID |
| `SIP2DISCORD_SPEED` | `1.0` | 話す速さ |
| `SIP2DISCORD_DEBUG` | なし | `1` にすると、Discord の音声接続 (暗号化の DAVE を含む) の詳しいログを出す |

案内の音声は文章ごとにファイルにして使い回す。起動時と 10 分おきに、決まった案内とサーバー・VC の名前を先回りして作っておく。VC の名前の絵文字や飾り記号 (`🔊｜` など) は読み上げない。

## セットアップ

Asterisk と同じホストで、Podman のコンテナとして動かす。

### 1. Discord のボットを作る

1. [Discord Developer Portal](https://discord.com/developers/applications) で「New Application」を作る。
2. 「Bot」でトークンを発行して控える (`SIP2DISCORD_TOKEN`)。特権インテント (Privileged Gateway Intents) は要らない。
3. 「OAuth2 → URL Generator」で、Scopes に `bot`、Bot Permissions に次の 4 つを選び、できた URL でボットをサーバーに招待する。
   - View Channels / Connect / Speak (VC に入って話すため)
   - Send Messages (電話の参加・退出を VC のチャットに書くため。`SIP2DISCORD_ANNOUNCE=0` なら不要)

   招待 URL は `https://discord.com/oauth2/authorize?client_id=<アプリの ID>&scope=bot&permissions=3148800` でもよい。

VC に入れる権限が無いチャンネルは、メニューに出てこない。

### 2. Asterisk 側

ARI を有効にする。設定例は `asterisk/` にある。

- `http.conf`: HTTP サーバーを `127.0.0.1:8088` だけで待ち受ける。
- `ari.conf`: ユーザー `sip2discord` とパスワード。
- `extensions-sip2discord.conf`: ダイヤルプラン。内線用のコンテキストから `include => sip2discord` する。

案内の音声ファイルを Asterisk のコンテナから読めるよう、Asterisk の Quadlet ファイルに 1 行足して再起動する。

```ini
Volume=/var/lib/sip2discord:/var/lib/sip2discord:ro,z
```

### 3. 取得とビルド

非公開リポジトリなので、サーバー用の鍵を作り、公開鍵をこのリポジトリの Deploy keys に登録する (書き込み権限は付けない)。GitHub のデプロイキーは 1 つの鍵を複数のリポジトリに登録できないので、ほかのリポジトリで使っている鍵とは別に作る。

```sh
ssh-keygen -t ed25519 -N "" -C sip2discord -f /root/.ssh/sip2discord
cat /root/.ssh/sip2discord.pub
```

登録したら取得して、コンテナイメージを作る。

```sh
mkdir -p /var/lib/sip2discord
GIT_SSH_COMMAND="ssh -i /root/.ssh/sip2discord -o IdentitiesOnly=yes" \
  git clone git@github.com:serkenn/sip2discord.git /opt/sip2discord
git -C /opt/sip2discord config core.sshCommand "ssh -i /root/.ssh/sip2discord -o IdentitiesOnly=yes"
podman build --network host -t localhost/sip2discord /opt/sip2discord
```

### 4. 設定

`/etc/sip2discord.env` を作る。

```
SIP2DISCORD_TOKEN=<ボットのトークン>
SIP2DISCORD_ARI_PASSWORD=<ari.conf のパスワード>
```

```sh
chmod 600 /etc/sip2discord.env
```

### 5. 起動

```sh
cp /opt/sip2discord/deploy/sip2discord.container /etc/containers/systemd/
systemctl daemon-reload
systemctl start sip2discord
journalctl -u sip2discord -e
```

`discord: logged in as ...` と `ari: connected, app sip2discord registered` が出れば準備完了。Asterisk 側では次で確かめられる。

```sh
podman exec asterisk asterisk -rx "ari show apps"     # sip2discord が出る
```

sip2discord が止まっているときに 500 をダイヤルすると、話中音が鳴る。

### 更新

```sh
git -C /opt/sip2discord pull
podman build --network host -t localhost/sip2discord /opt/sip2discord
systemctl restart sip2discord
```

## トラブルシューティング

| 症状 | 見るところ |
| --- | --- |
| 500 で話中音 | sip2discord が動いているか。`ari show apps` に `sip2discord` があるか |
| ログに `ari: ... 401` | `SIP2DISCORD_ARI_PASSWORD` と `ari.conf` のパスワード |
| 案内が流れず無音のまま | ログの `tts: failed`。Asterisk の Quadlet に `/var/lib/sip2discord` の `Volume=` があるか |
| 片方向しか聞こえない | 通話中は 10 秒ごとに `stats 10s:` が出る。どの数が 0 かで、途切れている区間がわかる |
| 「接続できませんでした」 | ログの `could not join`。ボットにその VC の Connect / Speak 権限があるか |
| Discord の声が聞こえない / 電話の声が届かない | RTP は `127.0.0.1` の中だけで流れる。`pjsip`/`rtp` のログより、sip2discord のログを先に見る |

## 開発

Node.js 22.12 以降。

```sh
npm install
npm test
```

## クレジット

- 音声: **VOICEVOX:ずんだもん**
