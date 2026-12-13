#!/usr/bin/env node
/**
 * GO BURGER 投稿用 1200x675 PNG カード画像自動生成スクリプト
 * =====================================================================
 * assets/x_card_template.jpg (16:9) の左余白エリア（x: 92..710, y: 92..502、
 * クマとフッターの Go Burger ロゴを避けた安全領域）へ投稿内容を合成し、
 * 1200 x 675 px の高精細 PNG カード画像を生成します。
 *
 * 日本語フォント:
 *   - GitHub Actions (Ubuntu): Noto Sans CJK JP (fonts-noto-cjk)
 *   - Windows ローカル: Noto Sans JP / Yu Gothic / Meiryo
 *
 * 環境変数:
 *   - THURSDAY_CARD_MODE: "card" (デフォルト: BURGER TIPSカード付き) | "text" (木曜のみ画像なし)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const TEMPLATE_PATH = path.join(ROOT, 'assets', 'x_card_template.jpg');
const LATEST_POSTS_PATH = path.join(ROOT, 'data', 'generated', 'latest-weekly-posts.json');
const OUTPUT_DIR = path.join(ROOT, 'data', 'generated', 'cards');

const THURSDAY_CARD_MODE = (process.env.THURSDAY_CARD_MODE || 'card').trim().toLowerCase();

const CARD_W = 1200;
const CARD_H = 675;

// 安全テキストエリア（左端〜クマの左星手前、上枠〜Go Burgerロゴ手前）
const SAFE_X = 94;
const SAFE_MAX_W = 612; // x: 94 .. 706

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function charUnits(ch) {
  const code = ch.codePointAt(0);
  return code <= 0x00ff ? 0.56 : 1.0;
}

function measureUnits(str) {
  let u = 0;
  for (const ch of String(str || '')) u += charUnits(ch);
  return u;
}

const KINSOKU_HEAD = new Set(['。', '、', '，', '．', '！', '？', '!', '?', '）', ')', '」', '』', '】', '・', 'ー', '…']);

/**
 * 日本語・英字混在テキストを指定「全角換算文字数」で自然に折り返す（行頭禁則対応）
 */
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
    const shouldBreak = units + cu > maxUnitsPerLine && current.length > 0 && !KINSOKU_HEAD.has(ch);

    if (shouldBreak) {
      lines.push(current.trim());
      if (lines.length >= maxLines) {
        const last = lines[lines.length - 1];
        if (measureUnits(last) > maxUnitsPerLine - 1) {
          lines[lines.length - 1] = [...last].slice(0, -1).join('') + '…';
        } else {
          lines[lines.length - 1] = last + '…';
        }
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

function discoverFontFiles() {
  const candidates = [
    // Linux (GitHub Actions: apt-get install fonts-noto-cjk)
    '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc',
    '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
    '/usr/share/fonts/opentype/noto/NotoSansCJK-Medium.ttc',
    '/usr/share/fonts/truetype/noto/NotoSansCJK-Bold.ttc',
    '/usr/share/fonts/noto-cjk/NotoSansCJK-Bold.ttc',
    // Windows
    'C:\\Windows\\Fonts\\meiryob.ttc',
    'C:\\Windows\\Fonts\\meiryo.ttc',
    'C:\\Windows\\Fonts\\YuGothB.ttc',
    'C:\\Windows\\Fonts\\YuGothM.ttc',
    'C:\\Windows\\Fonts\\NotoSansJP-VF.ttf',
    // macOS
    '/System/Library/Fonts/Hiragino Sans GB.ttc'
  ];
  return candidates.filter((p) => fs.existsSync(p));
}

function renderTopBadges(badgeText, tagText, hasPin) {
  const badgeW = Math.max(176, Math.round(measureUnits(badgeText) * 20 + 46));
  const badgeH = 44;
  const badgeX = SAFE_X;
  const badgeY = 98;

  const tagGap = 14;
  const tagX = badgeX + badgeW + tagGap;
  const availTagW = SAFE_X + SAFE_MAX_W - tagX;
  let tagFontSize = 20;
  let tagLabel = String(tagText || '').trim();
  const pinSpace = hasPin ? 24 : 0;

  while (tagFontSize > 14 && measureUnits(tagLabel) * tagFontSize + pinSpace + 34 > availTagW) {
    tagFontSize -= 1;
  }
  if (measureUnits(tagLabel) * tagFontSize + pinSpace + 34 > availTagW) {
    const maxUnits = Math.max(6, Math.floor((availTagW - pinSpace - 34) / tagFontSize) - 1);
    tagLabel = wrapText(tagLabel, maxUnits, 1)[0] || tagLabel;
  }

  const tagW = Math.min(availTagW, Math.round(measureUnits(tagLabel) * tagFontSize + pinSpace + 36));
  const tagH = 44;

  const pinSvg = hasPin
    ? `<g transform="translate(${tagX + 14}, ${badgeY + 11})">
        <path d="M9 0C4.03 0 0 4.03 0 9C0 15.25 9 22 9 22C9 22 18 15.25 18 9C18 4.03 13.97 0 9 0ZM9 12.2C7.23 12.2 5.8 10.77 5.8 9C5.8 7.23 7.23 5.8 9 5.8C10.77 5.8 12.2 7.23 12.2 9C12.2 10.77 10.77 12.2 9 12.2Z" fill="#DC2626"/>
      </g>`
    : '';

  return `
    <!-- Red Pill Badge -->
    <rect x="${badgeX}" y="${badgeY}" width="${badgeW}" height="${badgeH}" rx="22" fill="#DC2626" stroke="#111111" stroke-width="3"/>
    <text x="${badgeX + badgeW / 2}" y="${badgeY + 29}" text-anchor="middle" font-size="20" font-weight="900" fill="#FFFFFF" letter-spacing="0.5">${escapeXml(badgeText)}</text>

    <!-- Black-Bordered Location / Date Tag -->
    <rect x="${tagX}" y="${badgeY}" width="${tagW}" height="${tagH}" rx="12" fill="#FFFFFF" stroke="#111111" stroke-width="3"/>
    ${pinSvg}
    <text x="${tagX + (hasPin ? 38 : 18)}" y="${badgeY + 29}" font-size="${tagFontSize}" font-weight="800" fill="#111827">${escapeXml(tagLabel)}</text>
  `;
}

function renderShopBody(cardData) {
  const title = String(cardData.title || '').trim();
  const titleUnits = measureUnits(title);

  // 店名の長さに応じて文字サイズ・行数を自動調整
  let titleSize = 48;
  let maxTitleUnits = 12;
  if (titleUnits > 18) {
    titleSize = 36;
    maxTitleUnits = 16;
  } else if (titleUnits > 12) {
    titleSize = 42;
    maxTitleUnits = 14;
  }
  const titleLines = wrapText(title, maxTitleUnits, 2);
  const titleLineHeight = Math.round(titleSize * 1.28);
  const titleStartY = titleLines.length === 1 ? 248 : 226;

  const titleSvg = titleLines
    .map(
      (line, idx) =>
        `<text x="${SAFE_X}" y="${titleStartY + idx * titleLineHeight}" font-size="${titleSize}" font-weight="900" fill="#111827">${escapeXml(line)}</text>`
    )
    .join('\n');

  const dividerY = titleStartY + (titleLines.length - 1) * titleLineHeight + 30;

  // 特徴テキスト: 1行20字以内で自動折り返し、長すぎる場合は縮小
  const desc = String(cardData.description || '').trim();
  let descSize = 25;
  let descLines = wrapText(desc, 20, 2);
  if (measureUnits(desc) > 40) {
    descSize = 22;
    descLines = wrapText(desc, 22, 3);
  }
  const descStartY = dividerY + 46;
  const descLineH = Math.round(descSize * 1.5);

  const descSvg = descLines
    .map(
      (line, idx) =>
        `<text x="${SAFE_X}" y="${descStartY + idx * descLineH}" font-size="${descSize}" font-weight="700" fill="#334155">${escapeXml(line)}</text>`
    )
    .join('\n');

  const metaLine = String(cardData.metaLine || '').trim();
  const metaY = descStartY + descLines.length * descLineH + 14;
  const metaSvg =
    metaLine && metaY <= 488
      ? `<rect x="${SAFE_X}" y="${metaY - 26}" width="${Math.min(585, Math.round(measureUnits(metaLine) * 19 + 30))}" height="38" rx="10" fill="#F8FAFC" stroke="#CBD5E1" stroke-width="2"/>
         <text x="${SAFE_X + 14}" y="${metaY}" font-size="19" font-weight="800" fill="#475569">${escapeXml(wrapText(metaLine, 27, 1)[0] || metaLine)}</text>`
      : '';

  return `
    ${titleSvg}
    <line x1="${SAFE_X}" y1="${dividerY}" x2="${SAFE_X + 560}" y2="${dividerY}" stroke="#E2E8F0" stroke-width="3" stroke-linecap="round"/>
    ${descSvg}
    ${metaSvg}
  `;
}

function renderAreaBody(cardData) {
  const headline = String(cardData.title || '地方の注目バーガー3選');
  let headSize = measureUnits(headline) > 15 ? 34 : 38;
  const headLines = wrapText(headline, 17, 1);

  const items = (cardData.items || []).slice(0, 3);
  const rowsSvg = items
    .map((item, idx) => {
      const y = 266 + idx * 78;
      const nameText = wrapText(item.name, 19, 1)[0] || item.name;
      const locText = item.loc ? `（${item.loc}）` : '';
      return `
        <rect x="${SAFE_X}" y="${y - 36}" width="596" height="62" rx="14" fill="#FEF2F2" stroke="#111111" stroke-width="2.5"/>
        <circle cx="${SAFE_X + 26}" cy="${y - 5}" r="14" fill="#DC2626"/>
        <text x="${SAFE_X + 26}" y="${y + 1}" text-anchor="middle" font-size="17" font-weight="900" fill="#FFFFFF">${idx + 1}</text>
        <text x="${SAFE_X + 52}" y="${y - 7}" font-size="23" font-weight="900" fill="#111827">${escapeXml(nameText)}</text>
        <text x="${SAFE_X + 52}" y="${y + 16}" font-size="16" font-weight="700" fill="#64748B">${escapeXml(locText)}</text>
      `;
    })
    .join('\n');

  return `
    <text x="${SAFE_X}" y="206" font-size="${headSize}" font-weight="900" fill="#111827">${escapeXml(headLines[0])}</text>
    ${rowsSvg}
  `;
}

function renderNewsBody(cardData) {
  const openCount = Number(cardData.openCount || 0);
  const closeRelocateCount = Number(cardData.closeRelocateCount || 0);
  const focusAreas = wrapText(cardData.focusAreas || '全国47都道府県の最新動向', 24, 2);

  return `
    <text x="${SAFE_X}" y="218" font-size="42" font-weight="900" fill="#111827">今週の全国バーガーニュース</text>
    <line x1="${SAFE_X}" y1="244" x2="${SAFE_X + 580}" y2="244" stroke="#E2E8F0" stroke-width="3"/>

    <!-- OPEN Box -->
    <rect x="${SAFE_X}" y="270" width="276" height="114" rx="18" fill="#ECFDF5" stroke="#059669" stroke-width="3"/>
    <text x="${SAFE_X + 24}" y="308" font-size="20" font-weight="900" fill="#047857">NEW OPEN</text>
    <text x="${SAFE_X + 24}" y="362" font-size="44" font-weight="900" fill="#065F46">${openCount}<tspan font-size="24" font-weight="800"> 件</tspan></text>

    <!-- CLOSE / RELOCATE Box -->
    <rect x="${SAFE_X + 298}" y="270" width="292" height="114" rx="18" fill="#F8FAFC" stroke="#475569" stroke-width="3"/>
    <text x="${SAFE_X + 322}" y="308" font-size="20" font-weight="900" fill="#475569">CLOSE・移転</text>
    <text x="${SAFE_X + 322}" y="362" font-size="44" font-weight="900" fill="#1E293B">${closeRelocateCount}<tspan font-size="24" font-weight="800"> 件</tspan></text>

    <!-- Focus Area -->
    ${focusAreas
      .map(
        (line, idx) =>
          `<text x="${SAFE_X}" y="${432 + idx * 34}" font-size="24" font-weight="800" fill="#334155">${escapeXml(line)}</text>`
      )
      .join('\n')}
  `;
}

function renderTipsBody(cardData) {
  const topic = String(cardData.title || 'グルメバーガーの楽しみ方');
  const topicUnits = measureUnits(topic);
  let topicSize = 36;
  let topicMaxUnits = 16;
  if (topicUnits > 16 && topicUnits <= 19.5) {
    topicSize = 30;
    topicMaxUnits = 20;
  } else if (topicUnits > 19.5) {
    topicSize = 32;
    topicMaxUnits = 18;
  }
  const topicLines = wrapText(topic, topicMaxUnits, 2);
  const topicLineH = Math.round(topicSize * 1.28);

  const topicSvg = topicLines
    .map(
      (line, idx) =>
        `<text x="${SAFE_X}" y="${208 + idx * topicLineH}" font-size="${topicSize}" font-weight="900" fill="#111827">${escapeXml(line)}</text>`
    )
    .join('\n');

  const bodyTop = 208 + (topicLines.length - 1) * topicLineH + 28;
  const body = String(cardData.body || '').trim();
  const bodyLines = wrapText(body, 22, 5);
  const bodyFontSize = bodyLines.length >= 5 ? 22 : 24;
  const bodyLineH = Math.round(bodyFontSize * 1.5);

  const bodySvg = bodyLines
    .map(
      (line, idx) =>
        `<text x="${SAFE_X}" y="${bodyTop + 34 + idx * bodyLineH}" font-size="${bodyFontSize}" font-weight="700" fill="#334155">${escapeXml(line)}</text>`
    )
    .join('\n');

  return `
    ${topicSvg}
    <line x1="${SAFE_X}" y1="${bodyTop}" x2="${SAFE_X + 560}" y2="${bodyTop}" stroke="#FDE047" stroke-width="5" stroke-linecap="round"/>
    ${bodySvg}
  `;
}

function buildSvg(templateBase64, cardData, fontFamily) {
  const topBadges = renderTopBadges(cardData.badge, cardData.tag, Boolean(cardData.hasPin));
  let bodySvg = '';
  if (cardData.layout === 'area') bodySvg = renderAreaBody(cardData);
  else if (cardData.layout === 'news') bodySvg = renderNewsBody(cardData);
  else if (cardData.layout === 'tips') bodySvg = renderTipsBody(cardData);
  else bodySvg = renderShopBody(cardData);

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_W}" height="${CARD_H}" viewBox="0 0 ${CARD_W} ${CARD_H}">
  <style>
    text {
      font-family: ${fontFamily};
    }
  </style>
  <image href="data:image/jpeg;base64,${templateBase64}" x="0" y="0" width="${CARD_W}" height="${CARD_H}" preserveAspectRatio="xMidYMid slice"/>
  ${topBadges}
  ${bodySvg}
</svg>`;
}

function main() {
  if (!fs.existsSync(TEMPLATE_PATH)) {
    throw new Error(`テンプレート画像が見つかりません: ${TEMPLATE_PATH}`);
  }
  if (!fs.existsSync(LATEST_POSTS_PATH)) {
    throw new Error(`投稿JSONが見つかりません: ${LATEST_POSTS_PATH}（先に npm run posts:generate を実行してください）`);
  }

  const templateBase64 = fs.readFileSync(TEMPLATE_PATH).toString('base64');
  const batch = JSON.parse(fs.readFileSync(LATEST_POSTS_PATH, 'utf8'));
  const fontFiles = discoverFontFiles();

  // フォントファミリー優先順位（Ubuntu: Noto Sans CJK JP / Windows: Meiryo, Yu Gothic, Noto Sans JP）
  const fontFamily = "'Noto Sans CJK JP', 'Noto Sans JP', 'Meiryo', 'Yu Gothic', sans-serif";

  fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  let renderedCount = 0;
  for (const post of batch.posts || []) {
    if (post.dayKey === 'thu' && THURSDAY_CARD_MODE === 'text') {
      post.cardPath = null;
      console.log(`ℹ️ [木曜] THURSDAY_CARD_MODE=text のためカード画像生成をスキップしました。`);
      continue;
    }

    if (!post.cardData) {
      post.cardPath = null;
      continue;
    }

    const svg = buildSvg(templateBase64, post.cardData, fontFamily);
    const resvg = new Resvg(svg, {
      fitTo: { mode: 'width', value: CARD_W },
      font: {
        fontFiles,
        loadSystemFonts: true,
        defaultFontFamily: 'Noto Sans CJK JP'
      }
    });
    const pngData = resvg.render();
    const pngBuffer = pngData.asPng();

    const fileName = `card-${post.slotKey}.png`;
    const outPath = path.join(OUTPUT_DIR, fileName);
    fs.writeFileSync(outPath, pngBuffer);

    post.cardPath = path.relative(ROOT, outPath).replace(/\\/g, '/');
    renderedCount++;
    console.log(`🖼️ [${post.dayLabel}] ${CARD_W}x${CARD_H} PNG生成完了 -> ${post.cardPath} (${Math.round(pngBuffer.length / 1024)} KB)`);
  }

  // Save updated batch JSON with cardPath attached
  fs.writeFileSync(LATEST_POSTS_PATH, JSON.stringify(batch, null, 2) + '\n', 'utf8');
  const datedPath = path.join(ROOT, 'data', 'generated', `weekly-posts-${batch.weekStartFridayJst}.json`);
  if (fs.existsSync(datedPath)) {
    fs.writeFileSync(datedPath, JSON.stringify(batch, null, 2) + '\n', 'utf8');
  }

  console.log(`\n✅ カード画像 ${renderedCount} 枚を生成しました (fontFiles: ${fontFiles.length}件検出)`);
}

main();
