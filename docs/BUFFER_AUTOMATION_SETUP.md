# GO BURGER Buffer無料プラン自動運用セットアップガイド

X API の従量課金を使わず、**Buffer の Free プラン（最大3チャンネル・常時10件キュー・GraphQL API無料）** と **GitHub Actions** を組み合わせて、完全無料で「毎日1投稿」を自動運用するための手順書です。

---

## 1. 週間ローテーション（毎週金曜 12:00 JST に7日分を自動生成・予約）

| 曜日 | 予約時刻 (JST) | コンテンツ内容 |
|---|---|---|
| **金** | 18:00 | 直近1週間の全国「開店・閉店・移転」ニュースまとめ（一次ソース確認済みのみ） |
| **土** | 12:00 | 全国登録店舗からランダム1軒紹介（直近紹介済みは自動除外） |
| **日** | 11:30 | 週末ランチ向けのおすすめ1軒 |
| **月** | 12:00 | 全国登録店舗からランダム1軒紹介 |
| **火** | 18:00 | 東京以外の地方エリア3選（都道府県別ピックアップ） |
| **水** | 12:00 | 全国登録店舗からランダム1軒紹介 |
| **木** | 18:00 | グルメバーガー豆知識・ひとこと解説（100〜140字） |

- **募集系CTA禁止ガード**：全投稿に対して「情報提供お待ちしています」「DMで教えてください」「募集」などの文言を自動ブロックします。
- **無料枠上限ガード**：送信前に現在の予約残数を取得し、`空き枠 = max(0, 10 - 予約残数)` の範囲（最大7件）だけを登録するため、無料プラン上限（10件）を超えません。
- **二重登録防止**：すでに同じ日付（JST）または同一本文が予約済みの場合は自動スキップします。

---

## 2. Buffer側の準備（5分で完了）

1. **[Buffer](https://buffer.com/) に無料プランで登録**し、投稿先の **X（旧Twitter）アカウント** を接続します。
2. ログイン後、Bufferのアカウント設定 → **API / Developer Settings** から **Personal API Key** を発行します。
3. ローカルPC（PowerShell）で以下を実行し、`BUFFER_ORGANIZATION_ID` と `BUFFER_CHANNEL_ID_X` を取得します：
   ```powershell
   $env:BUFFER_API_KEY="発行したAPIキー"
   npm run buffer:channels
   ```
   出力例：
   ```text
   Organization: My Organization
     BUFFER_ORGANIZATION_ID = org_xxxxxxxxxxxx
     - [twitter] @your_handle
       BUFFER_CHANNEL_ID_X = ch_xxxxxxxxxxxx
   ```

---

## 3. GitHub側の設定（Settings → Secrets and variables → Actions）

### Repository Secrets（機密値）
| Secret名 | 必須/任意 | 内容 |
|---|---|---|
| `GEMINI_API_KEY` | 必須 | Google AI Studio で取得した Gemini API キー（週刊ニュース自動収集用） |
| `BUFFER_API_KEY` | 本番時必須 | Buffer で発行した Personal API Key |
| `BUFFER_ORGANIZATION_ID` | 本番時必須 | `npm run buffer:channels` で確認した Organization ID |
| `BUFFER_CHANNEL_ID_X` | 本番時必須 | `npm run buffer:channels` で確認した X チャンネル ID |
| `BUFFER_CHANNEL_ID_INSTAGRAM` | 任意（将来用） | 将来 Instagram チャンネルも連携する場合に設定 |

### Repository Variables（動作モード）
| Variable名 | 初期推奨値 | 内容 |
|---|---|---|
| `DRY_RUN` | `true` | `true` = テストモード（投稿文ログ確認のみ・Buffer送信なし）<br>`false` = 本番モード（Bufferキューへ自動登録＆PR作成） |

---

## 4. ローカル＆GitHub Actions での動作確認手順

### ① ローカルでのテスト実行（Buffer送信なし・完全安全）
```powershell
npm run pipeline:dry-run
```
- 7日分の生成投稿文・文字数・CTA検査結果・予約予定日時（JST/UTC）がコンソールと `data/generated/latest-weekly-posts.json` に出力されます。

### ② GitHub Actions でのテスト実行
1. GitHub リポジトリの **Actions** タブ → **Weekly Burger News & Buffer 7-Day Queue** を開く。
2. **Run workflow** をクリックし、`dry_run: true` のまま実行。
3. 実行ログと生成 Artifact（`weekly-buffer-output-*`）で7日分の投稿文を確認。

### ③ 本番運用へ切り替え
問題がなければ、GitHub の **Settings → Secrets and variables → Actions → Variables** で `DRY_RUN` を `false` に変更してください。以降は毎週金曜 12:00 JST に完全自動で回ります。
