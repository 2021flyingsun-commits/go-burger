#!/usr/bin/env node
/**
 * GO BURGER 翌週7日分SNS投稿文ジェネレーター (Buffer無料プラン向け)
 * =====================================================================
 * 毎週金曜 12:00 JST 実行を前提に、当日金曜18:00 JST〜翌木曜18:00 JSTまでの
 * 7日分（1日1投稿）を自動生成します:
 *   - 金 18:00 JST: 直近1週間の全国「開店・閉店・移転」ニュースまとめ
 *   - 土 12:00 JST: 全国登録店舗からランダム1軒紹介（直近紹介済み除外）
 *   - 日 11:30 JST: 週末ランチ向けのおすすめ1軒
 *   - 月 12:00 JST: 全国登録店舗からランダム1軒紹介
 *   - 火 18:00 JST: 東京以外の地方エリア3選（都道府県別ピックアップ）
 *   - 水 12:00 JST: 全国登録店舗からランダム1軒紹介
 *   - 木 18:00 JST: グルメバーガー豆知識・ひとこと解説（100〜140字）
 *
 * 厳守ガード:
 *   - 全投稿に対し募集系CTA（「情報提供お待ちしています」「DMで教えてください」等）を禁止
 *   - X文字数上限（280加重文字 = 全角140文字）を超えないよう自動検証・調整
 *
 * 使い方:
 *   node scripts/generate-weekly-posts.mjs
 *   node scripts/generate-weekly-posts.mjs --commit-history   (履歴ファイルを更新)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const SHOPS_PATH = path.join(ROOT, 'japan_shops_full.json');
const NEWS_PATH = path.join(ROOT, 'data', 'weekly-news.json');
const TRIVIA_PATH = path.join(ROOT, 'config', 'burger-trivia.json');
const HISTORY_PATH = path.join(ROOT, 'data', 'post-history.json');
const GENERATED_DIR = path.join(ROOT, 'data', 'generated');

const COMMIT_HISTORY = process.argv.includes('--commit-history') || process.env.DRY_RUN === 'false';
const START_FROM_TODAY = process.argv.includes('--from-today') || process.env.START_FROM_TODAY === 'true';

// 厳守事項: 募集系CTAを完全にブロックするパターン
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

const NON_TOKYO_REGIONS = [
  { name: '北海道', prefs: ['北海道'] },
  { name: '東北', prefs: ['青森県', '岩手県', '宮城県', '秋田県', '山形県', '福島県'] },
  { name: '北関東', prefs: ['茨城県', '栃木県', '群馬県'] },
  { name: '南関東（東京除く）', prefs: ['埼玉県', '千葉県', '神奈川県'] },
  { name: '甲信越・北陸', prefs: ['新潟県', '富山県', '石川県', '福井県', '山梨県', '長野県'] },
  { name: '東海', prefs: ['岐阜県', '静岡県', '愛知県', '三重県'] },
  { name: '関西', prefs: ['滋賀県', '京都府', '大阪府', '兵庫県', '奈良県', '和歌山県'] },
  { name: '中国', prefs: ['鳥取県', '島根県', '岡山県', '広島県', '山口県'] },
  { name: '四国', prefs: ['徳島県', '香川県', '愛媛県', '高知県'] },
  { name: '九州', prefs: ['福岡県', '佐賀県', '長崎県', '熊本県', '大分県', '宮崎県', '鹿児島県'] },
  { name: '沖縄', prefs: ['沖縄県'] }
];

const MAX_RAW_CHARS = 135;
const MAX_WEIGHTED_CHARS = 260;

function getRawCharCount(text) {
  return [...text].length;
}

function getWeightedTweetLength(text) {
  let weight = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0);
    // ASCII / half-width = 1, CJK / emoji / full-width = 2
    weight += code <= 0x00ff ? 1 : 2;
  }
  return weight;
}

function fitsTweetLimit(text) {
  return getRawCharCount(text) <= MAX_RAW_CHARS && getWeightedTweetLength(text) <= MAX_WEIGHTED_CHARS;
}

function assertCleanPost(text, slotLabel) {
  for (const re of FORBIDDEN_CTA_PATTERNS) {
    if (re.test(text)) {
      throw new Error(`禁止CTA違反 (${slotLabel}): マッチ=${re}`);
    }
  }
  const rawLen = getRawCharCount(text);
  const weight = getWeightedTweetLength(text);
  if (rawLen > 140 || weight > 280) {
    throw new Error(`文字数上限超過 (${slotLabel}): ${rawLen}字 / ${weight}/280w\n${text}`);
  }
  return weight;
}

function getScheduleAnchorFridayJst() {
  const now = new Date();
  const jstMs = now.getTime() + 9 * 60 * 60 * 1000;
  const jst = new Date(jstMs);
  const dow = jst.getUTCDay(); // 0=Sun..5=Fri..6=Sat
  const mins = jst.getUTCHours() * 60 + jst.getUTCMinutes();

  if (START_FROM_TODAY) {
    // 今日を含む週の直前の金曜を基準点にし、今日(まだ投稿時刻前)〜次の木曜の残り日だけを出力
    const daysSinceFri = (dow - 5 + 7) % 7;
    return {
      anchorFri: new Date(Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate() - daysSinceFri)),
      nowUtcMs: now.getTime()
    };
  }

  // 通常（金曜定期実行）: 実行日が金曜(5)で18:20未満なら当日金曜(18:30投稿)を起点、それ以降や別曜日なら次の金曜を起点
  let daysUntilFri = (5 - dow + 7) % 7;
  if (daysUntilFri === 0 && mins >= 18 * 60 + 20) {
    daysUntilFri = 7;
  }
  return {
    anchorFri: new Date(Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate() + daysUntilFri)),
    nowUtcMs: now.getTime()
  };
}

function toUtcIsoFromJst(jstMidnightUtcDate, offsetDays, hourJst, minuteJst) {
  const utcMs =
    Date.UTC(
      jstMidnightUtcDate.getUTCFullYear(),
      jstMidnightUtcDate.getUTCMonth(),
      jstMidnightUtcDate.getUTCDate() + offsetDays,
      hourJst - 9,
      minuteJst,
      0
    );
  const d = new Date(utcMs);
  return {
    dueAtUtc: d.toISOString(),
    dueAtJst: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')} ${String(hourJst).padStart(2, '0')}:${String(minuteJst).padStart(2, '0')} JST`
      // Recompute date cleanly in JST
      .replace(/^\d{4}-\d{2}-\d{2}/, () => {
        const j = new Date(utcMs + 9 * 3600 * 1000);
        return `${j.getUTCFullYear()}-${String(j.getUTCMonth() + 1).padStart(2, '0')}-${String(j.getUTCDate()).padStart(2, '0')}`;
      })
  };
}

function fmtDateJst(d) {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

function shortDate(iso) {
  const m = String(iso || '').match(/^\d{4}-(\d{2})-(\d{2})$/);
  return m ? `${Number(m[1])}/${Number(m[2])}` : '';
}

function cleanStr(v) {
  return String(v || '').trim();
}

function formatArea(shop) {
  const pref = cleanStr(shop.prefecture);
  const muni = cleanStr(shop.municipality);
  if (pref && muni) return `${pref}・${muni}`;
  return pref || muni || '全国';
}

function pickRandom(list) {
  if (!list.length) return null;
  return list[Math.floor(Math.random() * list.length)];
}

function buildShopFeatureLine(shop) {
  const hours = cleanStr(shop.hours)
    .replace(/\bMo-Su\b/gi, '毎日')
    .replace(/\bMo-Fr\b/gi, '平日')
    .replace(/\bSa-Su\b/gi, '土日');
  const payment = cleanStr(shop.payment);
  const area = formatArea(shop);
  if (hours && hours.length <= 28) {
    return `${area}で味わう本格グルメバーガー。営業時間：${hours}`;
  }
  if (payment && /PayPay|Suica|VISA/i.test(payment)) {
    return `${area}で人気のハンバーガー専門店。キャッシュレス決済にも対応。`;
  }
  if (shop.name.startsWith('クア・アイナ')) {
    return `${area}でハワイアン・グルメバーガーを楽しめる常設店。`;
  }
  if (shop.name.startsWith('Shake Shack')) {
    return `${area}でアンガスビーフ100%のバーガーを楽しめる注目店。`;
  }
  return `${area}エリアでチェックしておきたいこだわりのハンバーガー専門店。`;
}

function trimToWeight(text, maxWeight = MAX_WEIGHTED_CHARS, maxRaw = MAX_RAW_CHARS) {
  if (getWeightedTweetLength(text) <= maxWeight && getRawCharCount(text) <= maxRaw) return text;
  let out = '';
  let w = 0;
  let r = 0;
  for (const ch of text) {
    const cw = ch.codePointAt(0) <= 0x00ff ? 1 : 2;
    if (w + cw > maxWeight - 2 || r + 1 > maxRaw - 1) break;
    out += ch;
    w += cw;
    r += 1;
  }
  return out.trimEnd() + '…';
}

function buildFridayNewsPost(weeklyNews) {
  const latest = weeklyNews?.issues?.[0];
  const rawItems = (latest?.items || []).filter((i) => ['new', 'closed', 'relocated', 'info'].includes(i.type));
  const typeLabel = (t) => {
    if (t === 'new') return '【開店】';
    if (t === 'closed') return '【閉店】';
    if (t === 'relocated') return '【移転】';
    return '【注目】';
  };

  if (rawItems.length === 0) {
    const fallback = [
      '【週刊バーガーニュース🍔】',
      '全国47都道府県のグルメバーガー最新マップを更新中。',
      '詳細はプロフィールリンクから #GOBURGER'
    ].join('\n');
    return {
      text: trimToWeight(fallback),
      meta: { issueId: latest?.id || null, itemCount: 0 }
    };
  }

  const header = `【今週のバーガーニュース🍔】`;
  const footer = '全国マップはプロフィールから #GOBURGER';
  const lines = [header];

  for (const item of rawItems.slice(0, 3)) {
    const dt = shortDate(item.date);
    const areaShort = cleanStr(item.area || item.prefecture).replace(/^(東京都|大阪府|京都府|北海道|.{2,3}県)(.+)$/, (_, p, rest) => `${p.replace(/[都府県]$/, '')}・${rest}`);
    const nameShort = cleanStr(item.shopName).replace(/（.*?）/g, '');
    const line = `${typeLabel(item.type)}${nameShort}（${areaShort}${dt ? `・${dt}` : ''}）`;
    const candidate = [...lines, line, footer].join('\n');
    if (fitsTweetLimit(candidate)) {
      lines.push(line);
    }
  }
  lines.push(footer);
  return {
    text: trimToWeight(lines.join('\n')),
    meta: { issueId: latest?.id || null, itemCount: rawItems.length }
  };
}

function buildRandomShopPost(shop, mode = 'standard') {
  const area = formatArea(shop);
  const feature = buildShopFeatureLine(shop);
  const addrShort = cleanStr(shop.address).replace(/^〒?\d{3}-?\d{4}\s*/, '');
  const isCleanAddr = addrShort && addrShort.length <= 22 && /[0-9０-９]/.test(addrShort) && !addrShort.endsWith(shop.name);
  const tagPref = cleanStr(shop.prefecture).replace(/[都府県]$/, '');

  const candidates =
    mode === 'weekend-lunch'
      ? [
          [
            '【日曜ランチにおすすめ🍔】',
            `${shop.name}（${area}）`,
            feature,
            `マップはプロフィールから #${tagPref}グルメ #GOBURGER`
          ].join('\n'),
          [
            '【日曜ランチにおすすめ🍔】',
            `${shop.name}（${area}）`,
            '週末に行きたいこだわりの一軒。',
            `#${tagPref}グルメ #GOBURGER`
          ].join('\n')
        ]
      : [
          [
            '【注目バーガー店ピックアップ🍔】',
            `${shop.name}（${area}）`,
            feature,
            isCleanAddr ? `📍${addrShort}` : '詳細はプロフィールリンクから',
            `#${tagPref}グルメ #GOBURGER`
          ].join('\n'),
          [
            '【注目バーガー店ピックアップ🍔】',
            `${shop.name}（${area}）`,
            feature,
            `#${tagPref}グルメ #GOBURGER`
          ].join('\n'),
          [
            '【注目バーガー店🍔】',
            `${shop.name}（${area}）`,
            '詳細はプロフィールリンクから',
            `#${tagPref}グルメ #GOBURGER`
          ].join('\n')
        ];

  for (const text of candidates) {
    if (fitsTweetLimit(text)) return text;
  }
  return trimToWeight(candidates[candidates.length - 1]);
}

function buildRegionalTop3Post(region, picks) {
  const header = `【地方バーガー3選🍔｜${region.name}】`;
  const bullets = picks.map((s) => {
    const prefShort = cleanStr(s.prefecture).replace(/[都府県]$/, '');
    const muni = cleanStr(s.municipality);
    const loc = muni ? `${prefShort}・${muni}` : prefShort;
    return `・${s.name}（${loc}）`;
  });
  const candidates = [
    [header, ...bullets, '全国マップはプロフィールから #GOBURGER'].join('\n'),
    [header, ...bullets, '#GOBURGER'].join('\n')
  ];
  for (const text of candidates) {
    if (fitsTweetLimit(text)) return text;
  }
  return trimToWeight(candidates[candidates.length - 1]);
}

function selectUniqueShop(pool, usedIds) {
  const fresh = pool.filter((s) => !usedIds.has(s.id));
  const targetPool = fresh.length > 0 ? fresh : pool;
  const chosen = pickRandom(targetPool);
  if (chosen) usedIds.add(chosen.id);
  return chosen;
}

function main() {
  const shops = JSON.parse(fs.readFileSync(SHOPS_PATH, 'utf8'));
  const weeklyNews = JSON.parse(fs.readFileSync(NEWS_PATH, 'utf8'));
  const triviaList = JSON.parse(fs.readFileSync(TRIVIA_PATH, 'utf8'));
  const history = fs.existsSync(HISTORY_PATH)
    ? JSON.parse(fs.readFileSync(HISTORY_PATH, 'utf8'))
    : { updatedAt: null, recentShopIds: [], recentRegions: [], recentTriviaIds: [], queuedLog: [] };

  const activeShops = shops.filter((s) => s.status !== 'closed' && cleanStr(s.name) && cleanStr(s.prefecture));
  const nonTokyoShops = activeShops.filter((s) => s.prefecture !== '東京都');
  const lunchRichShops = activeShops.filter((s) => cleanStr(s.hours) && cleanStr(s.address));

  const usedIds = new Set(history.recentShopIds || []);

  // 店舗選定: 土・月・水（全国からバランスよく、うち最低2件は地方優先）、日（営業時間付きランチ向け）
  const satShop = selectUniqueShop(nonTokyoShops.length >= 10 ? nonTokyoShops : activeShops, usedIds);
  const sunShop = selectUniqueShop(lunchRichShops.length >= 10 ? lunchRichShops : activeShops, usedIds);
  const monShop = selectUniqueShop(activeShops, usedIds);
  const wedShop = selectUniqueShop(nonTokyoShops.length >= 10 ? nonTokyoShops : activeShops, usedIds);

  // 火曜: 東京以外の地方エリア3選（直近選んだ地方を除外し、なるべく異なる都道府県から3軒）
  const recentRegionSet = new Set((history.recentRegions || []).slice(-6));
  const candidateRegions = NON_TOKYO_REGIONS.filter((r) => !recentRegionSet.has(r.name));
  const pickedRegion = pickRandom(candidateRegions.length ? candidateRegions : NON_TOKYO_REGIONS);
  const regionPool = nonTokyoShops.filter((s) => pickedRegion.prefs.includes(s.prefecture));
  const byPref = new Map();
  for (const s of regionPool) {
    if (!byPref.has(s.prefecture)) byPref.set(s.prefecture, []);
    byPref.get(s.prefecture).push(s);
  }
  const regionPicks = [];
  const shuffledPrefs = [...byPref.keys()].sort(() => Math.random() - 0.5);
  for (const pref of shuffledPrefs) {
    if (regionPicks.length >= 3) break;
    const picked = selectUniqueShop(byPref.get(pref), usedIds);
    if (picked) regionPicks.push(picked);
  }
  while (regionPicks.length < 3 && regionPool.length > regionPicks.length) {
    const picked = selectUniqueShop(regionPool, usedIds);
    if (!picked) break;
    regionPicks.push(picked);
  }

  // 木曜: 豆知識（直近使用したIDを除外）
  const recentTriviaSet = new Set((history.recentTriviaIds || []).slice(-12));
  const freshTrivia = triviaList.filter((t) => !recentTriviaSet.has(t.id));
  const pickedTrivia = pickRandom(freshTrivia.length ? freshTrivia : triviaList);

  const { anchorFri: fridayBase, nowUtcMs } = getScheduleAnchorFridayJst();
  const fridayDateStr = fmtDateJst(fridayBase);
  const friNews = buildFridayNewsPost(weeklyNews);
  const latestIssue = weeklyNews?.issues?.[0] || null;
  const latestItems = latestIssue?.items || [];
  const openCount = latestItems.filter((i) => i.type === 'new').length;
  const closeRelocateCount = latestItems.filter((i) => i.type === 'closed' || i.type === 'relocated').length;
  const focusPrefs = [...new Set(latestItems.map((i) => cleanStr(i.prefecture).replace(/[都府県]$/, '')).filter(Boolean))].slice(0, 4);
  const issueDateTag = `${fridayBase.getUTCMonth() + 1}/${fridayBase.getUTCDate()}号`;

  const makeShopCard = (shop, mode) => {
    const area = formatArea(shop);
    const feature = buildShopFeatureLine(shop);
    return {
      layout: 'shop',
      badge: mode === 'weekend-lunch' ? 'WEEKEND LUNCH' : "TODAY'S PICKUP",
      tag: area,
      hasPin: true,
      title: shop.name,
      description: feature
    };
  };

  const scheduleSpec = [
    {
      dayKey: 'fri',
      dayLabel: '金曜',
      category: 'weekly-news',
      offsetDays: 0,
      hourJst: 18,
      minuteJst: 30,
      text: friNews.text,
      meta: friNews.meta,
      cardData: {
        layout: 'news',
        badge: 'WEEKLY NEWS',
        tag: issueDateTag,
        hasPin: false,
        title: '今週の全国バーガーニュース',
        openCount,
        closeRelocateCount,
        focusAreas: focusPrefs.length > 0 ? `注目エリア：${focusPrefs.join('・')}` : '全国47都道府県の最新動向'
      }
    },
    {
      dayKey: 'sat',
      dayLabel: '土曜',
      category: 'random-shop',
      offsetDays: 1,
      hourJst: 12,
      minuteJst: 0,
      text: buildRandomShopPost(satShop, 'standard'),
      meta: { shopId: satShop.id, shopName: satShop.name, prefecture: satShop.prefecture },
      cardData: makeShopCard(satShop, 'standard')
    },
    {
      dayKey: 'sun',
      dayLabel: '日曜',
      category: 'weekend-lunch',
      offsetDays: 2,
      hourJst: 11,
      minuteJst: 30,
      text: buildRandomShopPost(sunShop, 'weekend-lunch'),
      meta: { shopId: sunShop.id, shopName: sunShop.name, prefecture: sunShop.prefecture },
      cardData: makeShopCard(sunShop, 'weekend-lunch')
    },
    {
      dayKey: 'mon',
      dayLabel: '月曜',
      category: 'random-shop',
      offsetDays: 3,
      hourJst: 12,
      minuteJst: 0,
      text: buildRandomShopPost(monShop, 'standard'),
      meta: { shopId: monShop.id, shopName: monShop.name, prefecture: monShop.prefecture },
      cardData: makeShopCard(monShop, 'standard')
    },
    {
      dayKey: 'tue',
      dayLabel: '火曜',
      category: 'regional-top3',
      offsetDays: 4,
      hourJst: 18,
      minuteJst: 0,
      text: buildRegionalTop3Post(pickedRegion, regionPicks),
      meta: {
        region: pickedRegion.name,
        shopIds: regionPicks.map((s) => s.id),
        shops: regionPicks.map((s) => `${s.name}(${s.prefecture})`)
      },
      cardData: {
        layout: 'area',
        badge: 'AREA PICKUP',
        tag: pickedRegion.prefs.length === 1 ? pickedRegion.prefs[0] : `${pickedRegion.name}エリア`,
        hasPin: true,
        title: `${pickedRegion.name}の注目バーガー3選`,
        items: regionPicks.map((s) => ({
          name: s.name,
          loc: cleanStr(s.municipality)
            ? `${cleanStr(s.prefecture).replace(/[都府県]$/, '')}・${cleanStr(s.municipality)}`
            : cleanStr(s.prefecture)
        }))
      }
    },
    {
      dayKey: 'wed',
      dayLabel: '水曜',
      category: 'random-shop',
      offsetDays: 5,
      hourJst: 12,
      minuteJst: 0,
      text: buildRandomShopPost(wedShop, 'standard'),
      meta: { shopId: wedShop.id, shopName: wedShop.name, prefecture: wedShop.prefecture },
      cardData: makeShopCard(wedShop, 'standard')
    },
    {
      dayKey: 'thu',
      dayLabel: '木曜',
      category: 'burger-trivia',
      offsetDays: 6,
      hourJst: 18,
      minuteJst: 0,
      text: pickedTrivia.text,
      meta: { triviaId: pickedTrivia.id, topic: pickedTrivia.topic },
      cardData: {
        layout: 'tips',
        badge: 'BURGER TIPS',
        tag: 'グルメバーガー豆知識',
        hasPin: false,
        title: pickedTrivia.topic,
        body: pickedTrivia.text.replace(/^【グルメバーガー豆知識🍔】/, '').trim()
      }
    }
  ];

  const allPosts = scheduleSpec.map((item) => {
    const times = toUtcIsoFromJst(fridayBase, item.offsetDays, item.hourJst, item.minuteJst);
    const weightedLength = assertCleanPost(item.text, `${item.dayLabel}/${item.category}`);
    return {
      slotKey: `${times.dueAtJst.slice(0, 10)}_${item.dayKey}`,
      dayKey: item.dayKey,
      dayLabel: item.dayLabel,
      category: item.category,
      dueAtUtc: times.dueAtUtc,
      dueAtJst: times.dueAtJst,
      charCount: [...item.text].length,
      weightedLength,
      ctaGuardPassed: true,
      text: item.text,
      meta: item.meta,
      cardData: item.cardData
    };
  });

  // START_FROM_TODAY=true の場合は、現在時刻より未来（5分以上先）のスロットだけを残す（例: 月〜木の残り4日分）
  const posts = START_FROM_TODAY
    ? allPosts.filter((p) => Date.parse(p.dueAtUtc) > nowUtcMs + 5 * 60 * 1000)
    : allPosts;

  fs.mkdirSync(GENERATED_DIR, { recursive: true });
  const outPath = path.join(GENERATED_DIR, `weekly-posts-${fridayDateStr}.json`);
  const latestPath = path.join(GENERATED_DIR, 'latest-weekly-posts.json');
  const payload = {
    generatedAt: new Date().toISOString(),
    weekStartFridayJst: fridayDateStr,
    postCount: posts.length,
    posts
  };
  fs.writeFileSync(outPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  fs.writeFileSync(latestPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');

  if (COMMIT_HISTORY) {
    const newShopIds = [satShop.id, sunShop.id, monShop.id, wedShop.id, ...regionPicks.map((s) => s.id)];
    const mergedShopIds = [...new Set([...(history.recentShopIds || []), ...newShopIds])].slice(-120);
    const mergedRegions = [...(history.recentRegions || []), pickedRegion.name].slice(-12);
    const mergedTrivia = [...(history.recentTriviaIds || []), pickedTrivia.id].slice(-20);
    const updatedHistory = {
      updatedAt: new Date().toISOString(),
      recentShopIds: mergedShopIds,
      recentRegions: mergedRegions,
      recentTriviaIds: mergedTrivia,
      queuedLog: [
        ...(history.queuedLog || []).slice(-20),
        { weekStartFridayJst: fridayDateStr, generatedAt: payload.generatedAt, count: posts.length }
      ]
    };
    fs.writeFileSync(HISTORY_PATH, JSON.stringify(updatedHistory, null, 2) + '\n', 'utf8');
  }

  console.log(`✅ 翌週7日分の投稿文を生成・検証しました (${path.relative(ROOT, outPath)})`);
  console.log(`   履歴更新: ${COMMIT_HISTORY ? 'APPLIED' : 'SKIPPED (DRY_RUN)'}`);
  console.log('');
  for (const p of posts) {
    console.log(`--- [${p.dayLabel}] ${p.dueAtJst} | ${p.category} | ${p.charCount}字 (${p.weightedLength}/280w) | CTA検査OK ---`);
    console.log(p.text);
    console.log('');
  }
}

main();
