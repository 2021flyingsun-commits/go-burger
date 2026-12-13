#!/usr/bin/env node
/**
 * GO BURGER 週刊ニュース自動収集スクリプト (Gemini API + Google Search Grounding)
 * ==============================================================================
 * 過去7日間の全国グルメバーガー専門店・個人店＋Shake Shack＋クア・アイナの
 * 「開店・閉店・移転」ニュースを一次ソース付きで収集し、以下を出力します:
 *   1. data/diffs/YYYY-MM-DD-diff.json  (マップ更新用の差分＋要手動確認リスト)
 *   2. data/weekly-news.json            (検証済みニュースがある場合のみ追記・更新)
 *   3. news.html                        (scripts/build-news.js で自動再ビルド)
 *
 * 使い方:
 *   GEMINI_API_KEY="..." node scripts/collect-weekly-news.mjs
 *   node scripts/collect-weekly-news.mjs --offline   (APIを叩かず既存最新号で動作確認)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const WEEKLY_NEWS_PATH = path.join(ROOT, 'data', 'weekly-news.json');
const DIFFS_DIR = path.join(ROOT, 'data', 'diffs');
const BRAND_CONFIG_PATH = path.join(ROOT, 'config', 'brand-normalization.json');

const OFFLINE = process.argv.includes('--offline') || process.env.SKIP_NEWS_FETCH === 'true';
const DRY_RUN = process.env.DRY_RUN !== 'false';
const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || '').trim();
const GEMINI_MODELS = (process.env.GEMINI_MODEL
  ? [process.env.GEMINI_MODEL, 'gemini-2.5-flash-lite', 'gemini-2.0-flash']
  : ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash']
).filter((v, i, a) => v && a.indexOf(v) === i);

function getJstDate(offsetDays = 0) {
  const now = new Date();
  const jstMs = now.getTime() + 9 * 60 * 60 * 1000 + offsetDays * 86400000;
  return new Date(jstMs);
}

function fmtDate(d) {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getIsoWeekId(d) {
  const tmp = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = tmp.getUTCDay() || 7;
  tmp.setUTCDate(tmp.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((tmp - yearStart) / 86400000 + 1) / 7);
  return `${tmp.getUTCFullYear()}-w${String(weekNo).padStart(2, '0')}`;
}

function getWeekOfMonthLabel(d) {
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + 1;
  const weekOfMonth = Math.ceil(d.getUTCDate() / 7);
  return `${y}年${m}月第${weekOfMonth}週号`;
}

function extractJsonBlock(rawText) {
  const fenced = rawText.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : rawText.trim();
  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  if (firstBrace === -1 || lastBrace === -1) {
    throw new Error('Gemini応答からJSONオブジェクトを抽出できませんでした。');
  }
  return JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
}

function isExcludedChain(shopName, excludedKeywords) {
  const lower = String(shopName || '').toLowerCase();
  if (/shake\s*shack|シェイクシャック|クア・?アイナ|kua.?aina|a&w|ラッキーピエロ/i.test(lower)) {
    return false;
  }
  return excludedKeywords.some((k) => lower.includes(k.toLowerCase()));
}

async function fetchWeeklyNewsFromGemini(startDateStr, endDateStr, modelName) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;

  const prompt = `
あなたは日本全国のグルメバーガー・クラフトバーガー専門店ガイド「GO BURGER」の編集者です。
Google検索を使い、${startDateStr} 〜 ${endDateStr} の過去1週間（直近発表を含む）に日本全国で確認された、
ハンバーガー専門店の「新規開店」「閉店」「移転」ニュースを正確に調査してください。

【対象店舗】
- 日本全国の個人経営店・グルメバーガー／クラフトバーガー専門店
- 例外として許可するチェーン: Shake Shack、クア・アイナ（KUA'AINA）、A&W、ラッキーピエロ

【厳格な除外対象】
- マクドナルド、モスバーガー、バーガーキング、ウェンディーズ、ファーストキッチン、ロッテリア、ゼッテリア、フレッシュネスバーガー、カールスジュニア、ドムドム、ケンタッキー等の大手ファストフードチェーン
- 期間限定ポップアップ、キッチンカーの単発イベント出店、コンビニ商品、ハンバーグ専門店（ハンバーガー専門店でないもの）

【厳格な事実確認ルール】
1. 推測・架空の店名・架空の住所・架空のURLは絶対に出力しないでください。
2. 公式サイト・公式Instagram・プレスリリース・食べログ・地域ニュース等の一次/信頼ソースURLが確認できたものだけ "verifiedItems" に入れてください。
3. 公式サイトが404リンク切れになっただけでは閉店と断定せず、食べログやSNSで閉店確認できた場合のみ閉店としてください。
4. 情報はあるが日付や住所や営業状況の裏付けが不十分なものは "needsReview" に分けてください。
5. 募集系フレーズ（「情報提供お待ちしています」「DMで教えてください」等）は一切書かないでください。

以下のJSON形式のみを出力してください（余計な前置きは不要）:
{
  "title": "今週の見出し（40〜65文字程度）",
  "summary": "今週の要約（80〜120文字程度）",
  "editorial": "編集部コメント（150〜220文字程度、募集系CTAは書かない）",
  "verifiedItems": [
    {
      "type": "new | closed | relocated",
      "shopName": "店舗名",
      "area": "都道府県＋市区町村（例: 大阪府大阪市中央区）",
      "prefecture": "都道府県名（例: 大阪府）",
      "municipality": "市区町村名（例: 大阪市中央区）",
      "date": "YYYY-MM-DD",
      "headline": "短い見出し（30〜50文字）",
      "description": "事実に基づく解説（80〜140文字）",
      "address": "確認できた住所（不明なら空文字）",
      "url": "一次ソースまたは食べログ・公式SNSのURL"
    }
  ],
  "needsReview": [
    {
      "type": "new | closed | relocated",
      "shopName": "店舗名",
      "prefecture": "都道府県名",
      "reason": "未確認の理由（例: 開店日未確定・住所未公表・リンク切れのため食べログ要確認）",
      "sourceUrl": "参考URL（あれば）"
    }
  ]
}
`.trim();

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      tools: [{ google_search: {} }],
      generationConfig: {
        temperature: 0.2
      }
    })
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini API HTTP ${res.status}: ${errText.slice(0, 400)}`);
  }

  const data = await res.json();
  const textParts = (data?.candidates?.[0]?.content?.parts || [])
    .map((p) => p.text || '')
    .filter(Boolean);
  const fullText = textParts.join('\n');
  return extractJsonBlock(fullText);
}

async function main() {
  const todayJst = getJstDate(0);
  const weekAgoJst = getJstDate(-6);
  const todayStr = fmtDate(todayJst);
  const weekAgoStr = fmtDate(weekAgoJst);
  const issueId = getIsoWeekId(todayJst);

  const brandConfig = JSON.parse(fs.readFileSync(BRAND_CONFIG_PATH, 'utf8'));
  const excludedKeywords = brandConfig?.policy?.excludedChainKeywords || [];

  fs.mkdirSync(DIFFS_DIR, { recursive: true });
  const diffPath = path.join(DIFFS_DIR, `${todayStr}-diff.json`);
  const latestDiffPath = path.join(DIFFS_DIR, 'latest-diff.json');

  if (OFFLINE || !GEMINI_API_KEY) {
    const reason = OFFLINE ? '--offline / SKIP_NEWS_FETCH=true' : 'GEMINI_API_KEY 未設定';
    console.log(`ℹ️ ニュース収集をスキップ (${reason})。既存の data/weekly-news.json 最新号を使用します。`);
    const existing = JSON.parse(fs.readFileSync(WEEKLY_NEWS_PATH, 'utf8'));
    const latest = existing.issues?.[0] || null;
    const offlineDiff = {
      generatedAt: todayStr,
      mode: 'offline-fallback',
      issueId: latest?.id || issueId,
      period: latest?.period || `${weekAgoStr} 〜 ${todayStr}`,
      add: [],
      close: [],
      relocate: [],
      needsReview: [],
      note: 'オフラインまたはAPIキー未設定のため新規収集をスキップしました。'
    };
    const serialized = JSON.stringify(offlineDiff, null, 2) + '\n';
    fs.writeFileSync(diffPath, serialized, 'utf8');
    fs.writeFileSync(latestDiffPath, serialized, 'utf8');
    console.log(`✅ 差分ファイルを出力: ${path.relative(ROOT, diffPath)}`);
    return;
  }

  let collected = null;
  let lastError = null;
  for (const modelName of GEMINI_MODELS) {
    try {
      console.log(`🔍 Gemini API (${modelName}) で ${weekAgoStr} 〜 ${todayStr} の全国ハンバーガーニュースを収集中...`);
      collected = await fetchWeeklyNewsFromGemini(weekAgoStr, todayStr, modelName);
      break;
    } catch (err) {
      lastError = err;
      const isRetryable = /HTTP (429|404|503)|RESOURCE_EXHAUSTED|NOT_FOUND/i.test(err.message);
      console.warn(`⚠️ ${modelName} 呼び出し失敗: ${err.message.slice(0, 180)}`);
      if (!isRetryable) break;
      await new Promise((r) => setTimeout(r, 1500));
    }
  }

  if (!collected) {
    console.warn('⚠️ Gemini API の全候補モデルがクォータ制限または一時エラーのため、新規ニュース収集を安全スキップします。');
    console.warn('   既存の data/weekly-news.json 最新号を維持し、投稿生成・カード画像生成・Buffer予約は正常に続行します。');
    const existing = JSON.parse(fs.readFileSync(WEEKLY_NEWS_PATH, 'utf8'));
    const latest = existing.issues?.[0] || null;
    const fallbackDiff = {
      generatedAt: todayStr,
      mode: 'gemini-quota-fallback',
      issueId: latest?.id || issueId,
      period: latest?.period || `${weekAgoStr} 〜 ${todayStr}`,
      add: [],
      close: [],
      relocate: [],
      needsReview: [],
      note: `Gemini API制限のため自動収集をスキップ (${lastError ? lastError.message.slice(0, 120) : 'unknown'})`
    };
    const serialized = JSON.stringify(fallbackDiff, null, 2) + '\n';
    fs.writeFileSync(diffPath, serialized, 'utf8');
    fs.writeFileSync(latestDiffPath, serialized, 'utf8');
    return;
  }

  const verifiedItems = (collected.verifiedItems || []).filter((item) => {
    if (!item || !item.shopName || !item.url || !/^https?:\/\//.test(item.url)) return false;
    if (isExcludedChain(item.shopName, excludedKeywords)) return false;
    return true;
  });

  const needsReview = (collected.needsReview || []).filter((item) => {
    if (!item || !item.shopName) return false;
    return !isExcludedChain(item.shopName, excludedKeywords);
  });

  const diffData = {
    generatedAt: todayStr,
    issueId,
    period: `${weekAgoStr} 〜 ${todayStr}`,
    add: verifiedItems.filter((i) => i.type === 'new'),
    close: verifiedItems.filter((i) => i.type === 'closed'),
    relocate: verifiedItems.filter((i) => i.type === 'relocated'),
    needsReview
  };

  const diffSerialized = JSON.stringify(diffData, null, 2) + '\n';
  fs.writeFileSync(diffPath, diffSerialized, 'utf8');
  fs.writeFileSync(latestDiffPath, diffSerialized, 'utf8');
  console.log(`✅ マップ差分JSONを出力: ${path.relative(ROOT, diffPath)}`);
  console.log(`   verified: ${verifiedItems.length}件 (new:${diffData.add.length}, closed:${diffData.close.length}, relocated:${diffData.relocate.length}) / needsReview: ${needsReview.length}件`);

  if (verifiedItems.length === 0) {
    console.log('ℹ️ 今週は一次ソース確認済みの新店・閉店・移転ニュースが0件のため、weekly-news.json は更新せず維持します。');
    return;
  }

  if (DRY_RUN) {
    console.log('🧪 DRY_RUN=true のため data/weekly-news.json および news.html への書き込みをスキップしました。');
    return;
  }

  const weeklyNews = JSON.parse(fs.readFileSync(WEEKLY_NEWS_PATH, 'utf8'));
  const newIssue = {
    id: issueId,
    weekLabel: getWeekOfMonthLabel(todayJst),
    publishedAt: todayStr,
    period: `${weekAgoStr.replace(/-/g, '/')}〜${todayStr.replace(/-/g, '/')}`,
    title: collected.title || `全国グルメバーガー新店・閉店ニュース（${getWeekOfMonthLabel(todayJst)}）`,
    summary: collected.summary || '直近1週間に確認された日本全国のグルメバーガー専門店・例外チェーンの新規開店・閉店・移転まとめです。',
    editorial: collected.editorial || '一次ソースで確認できた最新の出店・閉店・移転情報をまとめました。訪問前に各店舗の公式SNSで最新営業時間をご確認ください。',
    items: verifiedItems.map((i) => ({
      type: i.type === 'relocated' ? 'info' : i.type,
      shopName: i.shopName,
      area: i.area || `${i.prefecture || ''}${i.municipality || ''}`,
      prefecture: i.prefecture || '',
      date: i.date || todayStr,
      headline: i.headline || '',
      description: i.description || '',
      address: i.address || '',
      url: i.url
    }))
  };

  const existingIdx = (weeklyNews.issues || []).findIndex((iss) => iss.id === issueId);
  if (existingIdx >= 0) {
    weeklyNews.issues[existingIdx] = newIssue;
  } else {
    weeklyNews.issues = [newIssue, ...(weeklyNews.issues || [])];
  }
  weeklyNews.updatedAt = todayStr;

  fs.writeFileSync(WEEKLY_NEWS_PATH, JSON.stringify(weeklyNews, null, 2) + '\n', 'utf8');
  console.log(`✅ data/weekly-news.json を更新しました (issue: ${issueId})`);

  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-news.js')], { stdio: 'inherit' });
  console.log('✅ news.html を再ビルドしました。');
}

main().catch((err) => {
  console.error('❌ collect-weekly-news error:', err.message);
  process.exit(1);
});
