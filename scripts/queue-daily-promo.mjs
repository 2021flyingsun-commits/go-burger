#!/usr/bin/env node
/**
 * GO BURGER 毎日20:00 JST リリース宣伝ツイート自動予約スクリプト (Buffer無料プラン向け)
 * ====================================================================================
 * 特徴:
 *  - 毎日 19:30 JST に GitHub Actions から起動し、「当日 20:00 JST」の1件だけを
 *    Buffer 無料枠の空きスロット（上限10件）へ登録することで、既存の日中投稿(7件)と
 *    合わせて常時最大8件に収め、完全無料で「1日2投稿」を実現します。
 *  - config/promo-posts.json の10パターンを日替わりローテーション（X重複投稿防止）。
 *  - URL (https://go-burger.vercel.app/) 付き（Buffer経由なので無料）。
 *  - 1200x675 PNG 宣伝カード画像を assets/x_card_template.jpg から自動生成して添付
 *    （PROMO_ATTACH_CARD=false で画像なし・URLのみにも切替可能）。
 *  - 募集系CTA禁止ガード・X文字数上限チェック・同一日時スロット二重登録防止を内蔵。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const PROMO_CONFIG_PATH = path.join(ROOT, 'config', 'promo-posts.json');
const TEMPLATE_PATH = path.join(ROOT, 'assets', 'x_card_template.jpg');
const OUTPUT_DIR = path.join(ROOT, 'data', 'generated', 'cards');

const BUFFER_API_URL = process.env.BUFFER_API_URL || 'https://api.buffer.com';
const BUFFER_UPLOAD_URL = process.env.BUFFER_UPLOAD_URL || 'https://uploads.buffer.com/uploads';
const DRY_RUN = process.env.DRY_RUN !== 'false';
const ATTACH_CARD = process.env.PROMO_ATTACH_CARD === 'true';
const FREE_QUEUE_LIMIT = Number(process.env.BUFFER_QUEUE_LIMIT || 10);

const API_KEY = (process.env.BUFFER_API_KEY || '').trim();
const ORGANIZATION_ID = (process.env.BUFFER_ORGANIZATION_ID || '').trim();
const CHANNEL_ID_X = (process.env.BUFFER_CHANNEL_ID_X || '').trim();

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

const CARD_W = 1200;
const CARD_H = 675;
const SAFE_X = 94;
const SAFE_MAX_W = 612;
const KINSOKU_HEAD = new Set(['。', '、', '，', '．', '！', '？', '!', '?', '）', ')', '」', '』', '】', '・', 'ー', '…']);

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function charUnits(ch) {
  return ch.codePointAt(0) <= 0x00ff ? 0.56 : 1.0;
}

function measureUnits(str) {
  let u = 0;
  for (const ch of String(str || '')) u += charUnits(ch);
  return u;
}

function wrapText(text, maxUnitsPerLine, maxLines) {
  const raw = String(text || '').replace(/\s+/g, ' ').trim();
  if (!raw) return [];
  const chars = [...raw];
  const lines = [];
  let current = '';
  let units = 0;
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const cu = charUnits(ch);
    if (units + cu > maxUnitsPerLine && current.length > 0 && !KINSOKU_HEAD.has(ch)) {
      lines.push(current.trim());
      if (lines.length >= maxLines) {
        const last = lines[lines.length - 1];
        lines[lines.length - 1] = (measureUnits(last) > maxUnitsPerLine - 1 ? [...last].slice(0, -1).join('') : last) + '…';
        return lines;
      }
      current = ch === ' ' ? '' : ch;
      units = ch === ' ' ? 0 : cu;
    } else {
      current += ch;
      units += cu;
    }
  }
  if (current.trim()) lines.push(current.trim());
  return lines.slice(0, maxLines);
}

/**
 * X公式ルールに準拠した加重文字数（URLは長さに関係なく23文字換算）
 */
function getWeightedTweetLengthWithUrl(text) {
  const urlRe = /https?:\/\/\S+/g;
  const urls = text.match(urlRe) || [];
  const withoutUrls = text.replace(urlRe, '');
  let weight = urls.length * 23;
  for (const ch of withoutUrls) {
    weight += ch.codePointAt(0) <= 0x00ff ? 1 : 2;
  }
  return weight;
}

function assertCleanPromo(text) {
  for (const re of FORBIDDEN_CTA_PATTERNS) {
    if (re.test(text)) {
      throw new Error(`禁止CTA違反: ${re}`);
    }
  }
  const weighted = getWeightedTweetLengthWithUrl(text);
  const raw = [...text].length;
  if (weighted > 280 || raw > 155) {
    throw new Error(`文字数超過: ${raw}字 (${weighted}/280w)\n${text}`);
  }
  return { raw, weighted };
}

function getNext20JstTarget() {
  const now = new Date();
  const jstMs = now.getTime() + 9 * 3600 * 1000;
  const jst = new Date(jstMs);
  const y = jst.getUTCFullYear();
  const m = jst.getUTCMonth();
  const d = jst.getUTCDate();
  const mins = jst.getUTCHours() * 60 + jst.getUTCMinutes();

  // 19:55 JST より前なら当日20:00 JST、過ぎていれば翌日20:00 JST
  const dayOffset = mins < 19 * 60 + 55 ? 0 : 1;
  const targetUtcMs = Date.UTC(y, m, d + dayOffset, 20 - 9, 0, 0);
  const targetUtc = new Date(targetUtcMs);
  const targetJst = new Date(targetUtcMs + 9 * 3600 * 1000);
  const dateStr = `${targetJst.getUTCFullYear()}-${String(targetJst.getUTCMonth() + 1).padStart(2, '0')}-${String(targetJst.getUTCDate()).padStart(2, '0')}`;
  const dayNumber = Math.floor(Date.UTC(targetJst.getUTCFullYear(), targetJst.getUTCMonth(), targetJst.getUTCDate()) / 86400000);

  return {
    dueAtUtc: targetUtc.toISOString(),
    dueAtJst: `${dateStr} 20:00 JST`,
    dateStr,
    slotHourKey: `${dateStr}T20`,
    dayNumber
  };
}

function jstDateHourKey(isoUtc) {
  const ms = Date.parse(isoUtc);
  if (Number.isNaN(ms)) return '';
  const j = new Date(ms + 9 * 3600 * 1000);
  return `${j.getUTCFullYear()}-${String(j.getUTCMonth() + 1).padStart(2, '0')}-${String(j.getUTCDate()).padStart(2, '0')}T${String(j.getUTCHours()).padStart(2, '0')}`;
}

function discoverFontFiles() {
  return [
    '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc',
    '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
    '/usr/share/fonts/opentype/noto/NotoSansCJK-Medium.ttc',
    '/usr/share/fonts/truetype/noto/NotoSansCJK-Bold.ttc',
    'C:\\Windows\\Fonts\\meiryob.ttc',
    'C:\\Windows\\Fonts\\meiryo.ttc',
    'C:\\Windows\\Fonts\\YuGothB.ttc',
    'C:\\Windows\\Fonts\\NotoSansJP-VF.ttf'
  ].filter((p) => fs.existsSync(p));
}

async function renderPromoCardPng(promo, dateStr) {
  const { Resvg } = await import('@resvg/resvg-js');
  const templateBase64 = fs.readFileSync(TEMPLATE_PATH).toString('base64');
  const fontFiles = discoverFontFiles();
  const fontFamily = "'Noto Sans CJK JP', 'Noto Sans JP', 'Meiryo', 'Yu Gothic', sans-serif";

  const badgeW = Math.max(150, Math.round(measureUnits(promo.badge) * 20 + 44));
  const tagX = SAFE_X + badgeW + 14;
  const tagFontSize = 19;
  const tagW = Math.min(SAFE_X + SAFE_MAX_W - tagX, Math.round(measureUnits(promo.tag) * tagFontSize + 36));

  const titleUnits = measureUnits(promo.cardTitle);
  const titleSize = titleUnits > 13 ? 38 : 44;
  const titleLines = wrapText(promo.cardTitle, titleUnits > 13 ? 15 : 13, 2);
  const titleLineH = Math.round(titleSize * 1.28);
  const titleY = titleLines.length === 1 ? 236 : 216;
  const dividerY = titleY + (titleLines.length - 1) * titleLineH + 28;

  const descLines = wrapText(promo.cardDesc, 21, 3);
  const descStartY = dividerY + 44;
  const descLineH = 36;

  const chipText = promo.cardChip || 'https://go-burger.vercel.app/';
  const chipY = Math.min(480, descStartY + descLines.length * descLineH + 14);
  const chipW = Math.min(585, Math.round(measureUnits(chipText) * 20 + 36));

  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_W}" height="${CARD_H}" viewBox="0 0 ${CARD_W} ${CARD_H}">
  <style>text { font-family: ${fontFamily}; }</style>
  <image href="data:image/jpeg;base64,${templateBase64}" x="0" y="0" width="${CARD_W}" height="${CARD_H}" preserveAspectRatio="xMidYMid slice"/>

  <rect x="${SAFE_X}" y="98" width="${badgeW}" height="44" rx="22" fill="#DC2626" stroke="#111111" stroke-width="3"/>
  <text x="${SAFE_X + badgeW / 2}" y="127" text-anchor="middle" font-size="20" font-weight="900" fill="#FFFFFF" letter-spacing="0.5">${escapeXml(promo.badge)}</text>

  <rect x="${tagX}" y="98" width="${tagW}" height="44" rx="12" fill="#FFFFFF" stroke="#111111" stroke-width="3"/>
  <text x="${tagX + 18}" y="127" font-size="${tagFontSize}" font-weight="800" fill="#111827">${escapeXml(promo.tag)}</text>

  ${titleLines
    .map((l, i) => `<text x="${SAFE_X}" y="${titleY + i * titleLineH}" font-size="${titleSize}" font-weight="900" fill="#111827">${escapeXml(l)}</text>`)
    .join('\n')}

  <line x1="${SAFE_X}" y1="${dividerY}" x2="${SAFE_X + 560}" y2="${dividerY}" stroke="#FDE047" stroke-width="5" stroke-linecap="round"/>

  ${descLines
    .map((l, i) => `<text x="${SAFE_X}" y="${descStartY + i * descLineH}" font-size="24" font-weight="700" fill="#334155">${escapeXml(l)}</text>`)
    .join('\n')}

  <rect x="${SAFE_X}" y="${chipY - 27}" width="${chipW}" height="40" rx="10" fill="#FEF2F2" stroke="#DC2626" stroke-width="2.5"/>
  <text x="${SAFE_X + 16}" y="${chipY}" font-size="20" font-weight="900" fill="#B91C1C">${escapeXml(chipText)}</text>
</svg>`;

  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: CARD_W },
    font: { fontFiles, loadSystemFonts: true, defaultFontFamily: 'Noto Sans CJK JP' }
  });
  const pngBuffer = resvg.render().asPng();
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  const outPath = path.join(OUTPUT_DIR, `promo-${dateStr}.png`);
  fs.writeFileSync(outPath, pngBuffer);
  return { absPath: outPath, relPath: path.relative(ROOT, outPath).replace(/\\/g, '/'), sizeKb: Math.round(pngBuffer.length / 1024) };
}

async function gql(query, variables = {}) {
  const res = await fetch(BUFFER_API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${API_KEY}` },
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
          input: { organizationId: $organizationId, filter: { status: [scheduled], channelIds: $channelIds } }
        ) {
          edges { node { id text dueAt status channelId } }
        }
      }
    `,
    { organizationId, channelIds: [channelId] }
  );
  return (data?.posts?.edges || []).map((e) => e.node).filter(Boolean);
}

async function uploadImageToBuffer(absFilePath, organizationId) {
  const bytes = fs.readFileSync(absFilePath);
  const fileName = path.basename(absFilePath);
  const metaHeader = [
    `filename ${Buffer.from(fileName, 'utf8').toString('base64')}`,
    `organizationId ${Buffer.from(organizationId, 'utf8').toString('base64')}`
  ].join(',');

  const res = await fetch(BUFFER_UPLOAD_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${API_KEY}`,
      'Tus-Resumable': '1.0.0',
      'Content-Type': 'application/offset+octet-stream',
      'Upload-Length': String(bytes.length),
      'Upload-Metadata': metaHeader
    },
    body: bytes
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`TUS upload HTTP ${res.status}: ${text.slice(0, 250)}`);
  try {
    const json = JSON.parse(text);
    const id = json?.id || json?.asset?.id || json?.data?.id || null;
    if (id) return String(id);
  } catch {
    // fallback to Location header
  }
  const loc = res.headers.get('location') || '';
  return loc.split('/').filter(Boolean).pop() || null;
}

async function createScheduledPost(channelId, text, dueAtUtc, imageAssetId = null) {
  const input = {
    channelId,
    text,
    schedulingType: 'automatic',
    mode: 'customScheduled',
    dueAt: dueAtUtc
  };
  if (imageAssetId) input.assets = [{ image: { id: imageAssetId } }];

  const data = await gql(
    `
      mutation CreateScheduledPost($input: CreatePostInput!) {
        createPost(input: $input) {
          ... on PostActionSuccess { post { id dueAt status } }
          ... on MutationError { message }
        }
      }
    `,
    { input }
  );
  const result = data?.createPost;
  return result?.post?.id ? { ok: true, post: result.post } : { ok: false, message: result?.message || 'Unknown error' };
}

async function main() {
  const promos = JSON.parse(fs.readFileSync(PROMO_CONFIG_PATH, 'utf8'));
  const target = getNext20JstTarget();
  const promo = promos[target.dayNumber % promos.length];
  const { raw, weighted } = assertCleanPromo(promo.text);

  let card = null;
  if (ATTACH_CARD && fs.existsSync(TEMPLATE_PATH)) {
    card = await renderPromoCardPng(promo, target.dateStr);
  }

  console.log('==============================================================');
  console.log(`📢 GO BURGER 毎日20:00 JST リリース宣伝 (${DRY_RUN ? 'DRY_RUN=true [送信なし]' : 'PRODUCTION [本番予約]'})`);
  console.log(`   予約予定: ${target.dueAtJst} (UTC: ${target.dueAtUtc})`);
  console.log(`   採用パターン: #${(target.dayNumber % promos.length) + 1}/${promos.length} (${promo.id})`);
  console.log(`   文字数: ${raw}字 (${weighted}/280w ※URLは23w換算) | CTA禁止: PASS`);
  console.log(`   カード画像: ${card ? `🖼️ ${card.relPath} (${card.sizeKb} KB)` : '📝 テキスト＋URLのみ'}`);
  console.log('--------------------------------------------------------------');
  console.log(promo.text);
  console.log('==============================================================');

  if (DRY_RUN) {
    console.log('✅ DRY_RUN=true のため Buffer API への登録をスキップしました。');
    return;
  }

  if (!API_KEY || !ORGANIZATION_ID || !CHANNEL_ID_X) {
    throw new Error('本番実行には BUFFER_API_KEY, BUFFER_ORGANIZATION_ID, BUFFER_CHANNEL_ID_X が必須です。');
  }

  const existing = await fetchScheduledPosts(ORGANIZATION_ID, CHANNEL_ID_X);
  console.log(`📡 現在のBuffer予約残数: ${existing.length}/${FREE_QUEUE_LIMIT}件`);

  if (existing.length >= FREE_QUEUE_LIMIT) {
    console.log('⚠️ 無料枠上限(10件)に達しているため、本日の20:00宣伝予約を安全スキップしました。');
    return;
  }

  const alreadyBooked = existing.some(
    (e) => jstDateHourKey(e.dueAt) === target.slotHourKey || String(e.text || '').trim() === promo.text.trim()
  );
  if (alreadyBooked) {
    console.log(`⏭️ 二重登録防止スキップ: ${target.dueAtJst} はすでに予約済みです。`);
    return;
  }

  let assetId = null;
  if (card) {
    try {
      assetId = await uploadImageToBuffer(card.absPath, ORGANIZATION_ID);
      console.log(`⬆️ 宣伝カード画像アップロード完了 -> assetId=${assetId}`);
    } catch (err) {
      console.warn(`⚠️ 画像アップロード失敗 (${err.message}) -> テキスト＋URLのみで続行します`);
    }
  }

  let res = await createScheduledPost(CHANNEL_ID_X, promo.text, target.dueAtUtc, assetId);
  if (!res.ok && assetId) {
    console.warn(`⚠️ 画像付き予約がエラー (${res.message}) -> テキスト＋URLのみで再試行します`);
    res = await createScheduledPost(CHANNEL_ID_X, promo.text, target.dueAtUtc, null);
  }

  if (!res.ok) {
    throw new Error(`Buffer 予約失敗: ${res.message}`);
  }
  console.log(`✅ 本日20:00宣伝の予約完了: ${target.dueAtJst} ${assetId ? '[画像＋URL]' : '[テキスト＋URL]'} -> postId=${res.post.id}`);
}

main().catch((err) => {
  console.error('❌ queue-daily-promo error:', err.message);
  process.exit(1);
});
