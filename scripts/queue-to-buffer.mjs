#!/usr/bin/env node
/**
 * Buffer無料プラン向け 安全キュー登録スクリプト (Buffer GraphQL API)
 * =====================================================================
 * 特徴:
 *  1. Buffer GraphQL API (https://api.buffer.com) を外部依存ゼロ (Node標準fetch) で呼び出し
 *  2. 無料プランのキュー上限（1チャンネル常時10件まで）を厳守:
 *     現在の予約残数を照会し、空き枠分 freeSlots = Math.max(0, 10 - scheduledCount) のみ登録
 *  3. 二重登録防止:
 *     既に同じ日付スロットまたは同一本文が予約済みの投稿は自動スキップ
 *  4. マルチチャンネル対応:
 *     BUFFER_CHANNEL_ID_X（メイン）に加え、将来の BUFFER_CHANNEL_ID_INSTAGRAM や
 *     BUFFER_CHANNEL_IDS（カンマ区切り）に対応
 *  5. 誤投稿防止:
 *     DRY_RUN !== 'false' の場合は一切 createPost を実行せずプレビュー出力のみ
 *
 * 使い方:
 *   DRY_RUN=true node scripts/queue-to-buffer.mjs
 *   DRY_RUN=false BUFFER_API_KEY=... BUFFER_ORGANIZATION_ID=... BUFFER_CHANNEL_ID_X=... node scripts/queue-to-buffer.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const BUFFER_API_URL = process.env.BUFFER_API_URL || 'https://api.buffer.com';
const DRY_RUN = process.env.DRY_RUN !== 'false';
const FREE_QUEUE_LIMIT = Number(process.env.BUFFER_QUEUE_LIMIT || 10);
const MAX_PER_RUN = Number(process.env.BUFFER_MAX_PER_RUN || 7);

const API_KEY = (process.env.BUFFER_API_KEY || '').trim();
const ORGANIZATION_ID = (process.env.BUFFER_ORGANIZATION_ID || '').trim();

const INPUT_PATH = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(ROOT, 'data', 'generated', 'latest-weekly-posts.json');

const FORBIDDEN_CTA_PATTERNS = [
  /情報提供/,
  /お待ちして(?:います|おります|ます)/,
  /DMで(?:教え|送って|連絡|お知らせ)/i,
  /教えてください/,
  /募集(?:中|しています|します)/,
  /リプで教え/,
  /タレコミ/,
  /ぜひコメントで/
];

function resolveChannels() {
  const channels = [];
  const xId = (process.env.BUFFER_CHANNEL_ID_X || '').trim();
  const igId = (process.env.BUFFER_CHANNEL_ID_INSTAGRAM || '').trim();
  const extraRaw = (process.env.BUFFER_CHANNEL_IDS || '').trim();

  if (xId) channels.push({ id: xId, label: 'X (Twitter)', kind: 'x', requiresMedia: false });
  if (igId) channels.push({ id: igId, label: 'Instagram', kind: 'instagram', requiresMedia: true });

  if (extraRaw) {
    for (const token of extraRaw.split(',').map((s) => s.trim()).filter(Boolean)) {
      if (!channels.some((c) => c.id === token)) {
        channels.push({ id: token, label: `Channel(${token})`, kind: 'custom', requiresMedia: false });
      }
    }
  }
  return channels;
}

function normalizeTextKey(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

function jstDateKey(isoUtc) {
  const ms = Date.parse(isoUtc);
  if (Number.isNaN(ms)) return '';
  const j = new Date(ms + 9 * 3600 * 1000);
  return `${j.getUTCFullYear()}-${String(j.getUTCMonth() + 1).padStart(2, '0')}-${String(j.getUTCDate()).padStart(2, '0')}`;
}

async function gql(query, variables = {}) {
  const res = await fetch(BUFFER_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${API_KEY}`
    },
    body: JSON.stringify({ query, variables })
  });
  const json = await res.json();
  if (!res.ok || json.errors) {
    throw new Error(`Buffer GraphQL error (${res.status}): ${JSON.stringify(json.errors || json)}`);
  }
  return json.data;
}

async function fetchScheduledPosts(organizationId, channelId) {
  const data = await gql(
    `
      query GetScheduledPosts($organizationId: OrganizationId!, $channelIds: [ChannelId!]) {
        posts(
          first: 20
          input: {
            organizationId: $organizationId
            filter: {
              status: [scheduled]
              channelIds: $channelIds
            }
          }
        ) {
          edges {
            node {
              id
              text
              dueAt
              status
              channelId
            }
          }
        }
      }
    `,
    { organizationId, channelIds: [channelId] }
  );
  return (data?.posts?.edges || []).map((e) => e.node).filter(Boolean);
}

async function createScheduledPost(channelId, text, dueAtUtc) {
  const data = await gql(
    `
      mutation CreateScheduledPost($input: CreatePostInput!) {
        createPost(input: $input) {
          ... on PostActionSuccess {
            post {
              id
              dueAt
              status
            }
          }
          ... on MutationError {
            message
          }
        }
      }
    `,
    {
      input: {
        channelId,
        text,
        schedulingType: 'automatic',
        mode: 'customScheduled',
        dueAt: dueAtUtc
      }
    }
  );
  const result = data?.createPost;
  if (result?.post?.id) {
    return { ok: true, post: result.post };
  }
  return { ok: false, message: result?.message || 'Unknown Buffer createPost error' };
}

function validateBatch(posts) {
  for (const p of posts) {
    for (const re of FORBIDDEN_CTA_PATTERNS) {
      if (re.test(p.text)) {
        throw new Error(`送信前ガードで禁止CTAを検知 (${p.slotKey}): ${re}`);
      }
    }
  }
}

async function main() {
  if (!fs.existsSync(INPUT_PATH)) {
    throw new Error(`投稿ファイルが見つかりません: ${INPUT_PATH}\n先に npm run posts:generate を実行してください。`);
  }

  const batch = JSON.parse(fs.readFileSync(INPUT_PATH, 'utf8'));
  const posts = batch.posts || [];
  if (posts.length === 0) {
    console.log('ℹ️ 登録対象の投稿が0件のため終了します。');
    return;
  }

  validateBatch(posts);
  const channels = resolveChannels();

  console.log('==============================================================');
  console.log(`🚀 GO BURGER -> Buffer Queue Dispatcher (${DRY_RUN ? 'DRY_RUN=true [送信なし]' : 'PRODUCTION [本番登録]'})`);
  console.log(`   対象週: ${batch.weekStartFridayJst} / 候補件数: ${posts.length}件`);
  console.log(`   無料枠キュー上限: ${FREE_QUEUE_LIMIT}件 / 1回あたり最大登録: ${MAX_PER_RUN}件`);
  console.log(`   設定チャンネル: ${channels.length > 0 ? channels.map((c) => `${c.label}`).join(', ') : '(未設定 - DRY_RUNプレビューのみ)'}`);
  console.log('==============================================================\n');

  if (DRY_RUN) {
    for (const p of posts.slice(0, MAX_PER_RUN)) {
      console.log(`🧪 [DRY_RUN] ${p.dayLabel} (${p.dueAtJst} / UTC: ${p.dueAtUtc}) [${p.category}]`);
      console.log(`   文字数: ${p.charCount}字 (${p.weightedLength}/280w) | 募集CTA禁止チェック: PASS`);
      console.log(p.text.split('\n').map((l) => `   | ${l}`).join('\n'));
      console.log('');
    }
    console.log('✅ DRY_RUN=true のため Buffer API への登録は実行しませんでした。');
    console.log('   本番登録へ切り替えるには GitHub Variables の DRY_RUN を false に設定してください。');
    return;
  }

  if (!API_KEY || !ORGANIZATION_ID || channels.length === 0) {
    throw new Error(
      '本番実行には環境変数 BUFFER_API_KEY, BUFFER_ORGANIZATION_ID, および BUFFER_CHANNEL_ID_X（または BUFFER_CHANNEL_IDS）が必須です。'
    );
  }

  for (const ch of channels) {
    console.log(`\n📡 チャンネル処理開始: ${ch.label} (${ch.id})`);
    if (ch.requiresMedia) {
      console.log('   ℹ️ Instagramチャンネルは画像添付が必須のため、テキスト専用投稿は自動スキップします（将来メディア生成連携時に自動有効化）。');
      continue;
    }

    const existing = await fetchScheduledPosts(ORGANIZATION_ID, ch.id);
    const existingDates = new Set(existing.map((e) => jstDateKey(e.dueAt)).filter(Boolean));
    const existingTexts = new Set(existing.map((e) => normalizeTextKey(e.text)).filter(Boolean));

    const freeSlots = Math.max(0, FREE_QUEUE_LIMIT - existing.length);
    const quota = Math.min(freeSlots, MAX_PER_RUN);
    console.log(`   現在の予約残数: ${existing.length}/${FREE_QUEUE_LIMIT}件 -> 空き枠: ${freeSlots}件 (今回上限: ${quota}件)`);

    if (quota === 0) {
      console.log('   ⚠️ 無料枠上限(10件)に達しているため、今回の新規登録を安全スキップしました。');
      continue;
    }

    let queuedCount = 0;
    let skippedDupes = 0;

    for (const p of posts) {
      if (queuedCount >= quota) {
        console.log(`   ⏹️ 空き枠上限 (${quota}件) に到達したため残りをスキップしました。`);
        break;
      }

      const dKey = jstDateKey(p.dueAtUtc);
      const tKey = normalizeTextKey(p.text);
      if (existingDates.has(dKey) || existingTexts.has(tKey)) {
        skippedDupes++;
        console.log(`   ⏭️ 二重登録防止スキップ: ${p.dayLabel} (${p.dueAtJst}) — 既に同日または同一本文が予約済み`);
        continue;
      }

      const res = await createScheduledPost(ch.id, p.text, p.dueAtUtc);
      if (res.ok) {
        queuedCount++;
        existingDates.add(dKey);
        existingTexts.add(tKey);
        console.log(`   ✅ 予約完了 [${queuedCount}/${quota}]: ${p.dayLabel} (${p.dueAtJst}) -> postId=${res.post.id}`);
      } else {
        console.error(`   ❌ 予約失敗 (${p.dayLabel} ${p.dueAtJst}): ${res.message}`);
      }
    }

    console.log(`   📊 チャンネル結果 (${ch.label}): 新規予約 ${queuedCount}件 / 重複スキップ ${skippedDupes}件`);
  }
}

main().catch((err) => {
  console.error('❌ queue-to-buffer error:', err.message);
  process.exit(1);
});
