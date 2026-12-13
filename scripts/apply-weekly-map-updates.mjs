#!/usr/bin/env node
/**
 * GO BURGER 週間ニュース差分 -> 地図データ自動反映スクリプト
 * =====================================================================
 * data/diffs/latest-diff.json の一次ソース確認済みアイテムを読み込み、
 * 以下の安全検証をすべて通過したものだけ japan_shops_full.json / .js へ自動反映します:
 *   1. 除外チェーン（マクドナルド・モス・バーガーキング等）チェック
 *   2. 新店・移転: 住所チェック＋国土地理院 AddressSearch API で無料ジオコーディング
 *   3. 日本国内座標範囲チェック (20 <= lat <= 46, 122 <= lng <= 154)
 *   4. 閉店: 物理削除せず status: "closed" に安全更新（既存店舗が見つからない場合は要確認へ）
 *   5. 反映後に normalize-and-validate.js --apply & validate-shops.js を実行して整合性を保証
 *   6. ジオコーディング失敗・住所不備・対象不明の項目は自動反映せず needsReview に記録
 *
 * DRY_RUN !== 'false' の場合は japan_shops_full.json / .js を変更せず結果レポートのみ出力します。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const SHOPS_JSON = path.join(ROOT, 'japan_shops_full.json');
const SHOPS_JS = path.join(ROOT, 'japan_shops_full.js');
const BRAND_CONFIG_PATH = path.join(ROOT, 'config', 'brand-normalization.json');
const LATEST_DIFF_PATH = path.join(ROOT, 'data', 'diffs', 'latest-diff.json');

const DRY_RUN = process.env.DRY_RUN !== 'false';

const ALL_PREFS = new Set([
  '北海道', '青森県', '岩手県', '宮城県', '秋田県', '山形県', '福島県',
  '茨城県', '栃木県', '群馬県', '埼玉県', '千葉県', '東京都', '神奈川県',
  '新潟県', '富山県', '石川県', '福井県', '山梨県', '長野県', '岐阜県', '静岡県', '愛知県',
  '三重県', '滋賀県', '京都府', '大阪府', '兵庫県', '奈良県', '和歌山県',
  '鳥取県', '島根県', '岡山県', '広島県', '山口県',
  '徳島県', '香川県', '愛媛県', '高知県',
  '福岡県', '佐賀県', '長崎県', '熊本県', '大分県', '宮崎県', '鹿児島県', '沖縄県'
]);

function cleanStr(v) {
  return String(v || '').replace(/\u3000/g, ' ').replace(/\s+/g, ' ').trim();
}

function normKey(s) {
  return cleanStr(s).toLowerCase().replace(/[’`´'\s・\-_().（）]/g, '').replace(/店$/, '');
}

function isWithinJapan(lat, lng) {
  return typeof lat === 'number' && typeof lng === 'number' && lat >= 20 && lat <= 46 && lng >= 122 && lng <= 154;
}

function isExcludedChain(shopName, excludedKeywords) {
  const lower = cleanStr(shopName).toLowerCase();
  if (/shake\s*shack|シェイクシャック|クア・?アイナ|kua.?aina|a&w|ラッキーピエロ/i.test(lower)) {
    return false;
  }
  return excludedKeywords.some((k) => lower.includes(k.toLowerCase()));
}

function hasStreetAddress(addr) {
  const a = cleanStr(addr);
  return a.length >= 8 && /[0-9０-９]/.test(a);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function geocodeGsi(address) {
  const full = cleanStr(address);
  if (!full) return null;
  const simplified = full.replace(/\s+[^\s]+(ビル|タワー|館|階|1F|2F|3F|B1F|モール|プラザ).*$/i, '').trim();
  const candidates = [...new Set([full, simplified].filter(Boolean))];

  for (const q of candidates) {
    try {
      const url = `https://msearch.gsi.go.jp/address-search/AddressSearch?q=${encodeURIComponent(q)}`;
      const res = await fetch(url);
      if (!res.ok) continue;
      const data = await res.json();
      if (Array.isArray(data) && data.length > 0 && Array.isArray(data[0]?.geometry?.coordinates)) {
        const [lng, lat] = data[0].geometry.coordinates;
        if (isWithinJapan(lat, lng)) {
          return { lat: Number(lat.toFixed(6)), lng: Number(lng.toFixed(6)) };
        }
      }
    } catch {
      // ignore transient failure and try fallback
    }
    await sleep(120);
  }
  return null;
}

function findMatchingShop(shops, name, prefecture) {
  const targetKey = normKey(name);
  if (!targetKey) return null;
  return (
    shops.find((s) => {
      if (prefecture && s.prefecture && s.prefecture !== prefecture) return false;
      const sk = normKey(s.name);
      return sk === targetKey || (sk.length >= 4 && targetKey.length >= 4 && (sk.includes(targetKey) || targetKey.includes(sk)));
    }) || null
  );
}

async function main() {
  if (!fs.existsSync(LATEST_DIFF_PATH)) {
    console.log('ℹ️ data/diffs/latest-diff.json が見つからないため、地図自動更新をスキップします。');
    return;
  }

  const diff = JSON.parse(fs.readFileSync(LATEST_DIFF_PATH, 'utf8'));
  const addItems = Array.isArray(diff.add) ? diff.add : [];
  const closeItems = Array.isArray(diff.close) ? diff.close : [];
  const relocateItems = Array.isArray(diff.relocate) ? diff.relocate : [];
  const existingNeedsReview = Array.isArray(diff.needsReview) ? [...diff.needsReview] : [];

  if (addItems.length === 0 && closeItems.length === 0 && relocateItems.length === 0) {
    console.log('ℹ️ 今週の適用対象（新店・閉店・移転）が0件のため、地図データは変更なしです。');
    return;
  }

  const brandConfig = JSON.parse(fs.readFileSync(BRAND_CONFIG_PATH, 'utf8'));
  const excludedKeywords = brandConfig?.policy?.excludedChainKeywords || [];
  const shops = JSON.parse(fs.readFileSync(SHOPS_JSON, 'utf8'));
  let maxId = Math.max(...shops.map((s) => Number(s.id) || 0), 30000);

  const applied = { added: [], closed: [], relocated: [] };
  const addedReview = [];

  // 1. 新店 (add)
  for (const item of addItems) {
    const name = cleanStr(item.shopName);
    const pref = cleanStr(item.prefecture);
    const addr = cleanStr(item.address);
    const url = cleanStr(item.url);

    if (!name || isExcludedChain(name, excludedKeywords)) continue;
    if (!ALL_PREFS.has(pref) || !hasStreetAddress(addr)) {
      addedReview.push({
        type: 'new',
        shopName: name,
        prefecture: pref,
        address: addr,
        reason: '都道府県または番地付き住所が不完全なため自動反映を保留',
        sourceUrl: url
      });
      continue;
    }

    const dup = findMatchingShop(shops, name, pref);
    if (dup) {
      // 既に登録済みなら openedAt のみ補完（statusは既存優先）
      if (!dup.openedAt && /^\d{4}-\d{2}-\d{2}$/.test(cleanStr(item.date))) {
        dup.openedAt = cleanStr(item.date);
      }
      continue;
    }

    const coords = await geocodeGsi(addr);
    if (!coords) {
      addedReview.push({
        type: 'new',
        shopName: name,
        prefecture: pref,
        address: addr,
        reason: '国土地理院ジオコーディングで座標を特定できなかったため自動反映を保留',
        sourceUrl: url
      });
      continue;
    }

    maxId++;
    const record = {
      id: maxId,
      name,
      prefecture: pref,
      municipality: cleanStr(item.municipality),
      address: addr,
      lat: coords.lat,
      lng: coords.lng,
      hours: '',
      payment: '',
      website: url,
      openedAt: /^\d{4}-\d{2}-\d{2}$/.test(cleanStr(item.date)) ? cleanStr(item.date) : diff.generatedAt,
      status: 'open'
    };
    shops.push(record);
    applied.added.push({ id: record.id, name: record.name, prefecture: record.prefecture, address: record.address });
  }

  // 2. 閉店 (close) — 物理削除せず status: "closed" に更新
  for (const item of closeItems) {
    const name = cleanStr(item.shopName);
    const pref = cleanStr(item.prefecture);
    const url = cleanStr(item.url);
    if (!name || isExcludedChain(name, excludedKeywords)) continue;

    const match = findMatchingShop(shops, name, pref);
    if (!match) {
      addedReview.push({
        type: 'closed',
        shopName: name,
        prefecture: pref,
        reason: '既存データに一致する店舗が見つからなかったため要手動確認',
        sourceUrl: url
      });
      continue;
    }
    if (match.status !== 'closed') {
      match.status = 'closed';
      applied.closed.push({ id: match.id, name: match.name, prefecture: match.prefecture });
    }
  }

  // 3. 移転 (relocate) — 住所・座標を安全更新
  for (const item of relocateItems) {
    const name = cleanStr(item.shopName);
    const pref = cleanStr(item.prefecture);
    const addr = cleanStr(item.address);
    const url = cleanStr(item.url);
    if (!name || isExcludedChain(name, excludedKeywords)) continue;

    const match = findMatchingShop(shops, name, pref) || findMatchingShop(shops, name, '');
    if (!ALL_PREFS.has(pref) || !hasStreetAddress(addr)) {
      addedReview.push({
        type: 'relocated',
        shopName: name,
        prefecture: pref,
        address: addr,
        reason: '移転先の番地付き住所が不完全なため自動反映を保留',
        sourceUrl: url
      });
      continue;
    }
    const coords = await geocodeGsi(addr);
    if (!coords) {
      addedReview.push({
        type: 'relocated',
        shopName: name,
        prefecture: pref,
        address: addr,
        reason: '移転先住所のジオコーディングに失敗したため自動反映を保留',
        sourceUrl: url
      });
      continue;
    }

    if (match) {
      match.prefecture = pref;
      match.municipality = cleanStr(item.municipality);
      match.address = addr;
      match.lat = coords.lat;
      match.lng = coords.lng;
      match.status = 'open';
      if (url && !match.website) match.website = url;
      applied.relocated.push({ id: match.id, name: match.name, prefecture: pref, address: addr });
    } else {
      maxId++;
      const record = {
        id: maxId,
        name,
        prefecture: pref,
        municipality: cleanStr(item.municipality),
        address: addr,
        lat: coords.lat,
        lng: coords.lng,
        hours: '',
        payment: '',
        website: url,
        openedAt: /^\d{4}-\d{2}-\d{2}$/.test(cleanStr(item.date)) ? cleanStr(item.date) : diff.generatedAt,
        status: 'open'
      };
      shops.push(record);
      applied.relocated.push({ id: record.id, name: record.name, prefecture: pref, address: addr });
    }
  }

  const totalApplied = applied.added.length + applied.closed.length + applied.relocated.length;
  console.log('=== 週間地図自動更新サマリー ===');
  console.log(`モード: ${DRY_RUN ? 'DRY_RUN=true (保存なし)' : 'PRODUCTION (自動反映)'}`);
  console.log(`自動反映候補: 新店 ${applied.added.length}件 / 閉店 ${applied.closed.length}件 / 移転 ${applied.relocated.length}件`);
  console.log(`自動反映保留 (要手動確認へ追加): ${addedReview.length}件`);

  // Update diff report with applied/needsReview status
  const updatedDiff = {
    ...diff,
    autoApplied: applied,
    needsReview: [...existingNeedsReview, ...addedReview]
  };
  const datedDiffPath = path.join(ROOT, 'data', 'diffs', `${diff.generatedAt}-diff.json`);
  const diffStr = JSON.stringify(updatedDiff, null, 2) + '\n';
  fs.writeFileSync(LATEST_DIFF_PATH, diffStr, 'utf8');
  if (fs.existsSync(datedDiffPath)) {
    fs.writeFileSync(datedDiffPath, diffStr, 'utf8');
  }

  if (DRY_RUN || totalApplied === 0) {
    if (DRY_RUN && totalApplied > 0) {
      console.log('🧪 DRY_RUN=true のため japan_shops_full.json / .js への書き込みをスキップしました。');
    }
    return;
  }

  // Backup in memory in case validation fails
  const prevJson = fs.readFileSync(SHOPS_JSON, 'utf8');
  const prevJs = fs.readFileSync(SHOPS_JS, 'utf8');

  try {
    const outJson = JSON.stringify(shops, null, 4) + '\n';
    fs.writeFileSync(SHOPS_JSON, outJson, 'utf8');
    fs.writeFileSync(SHOPS_JS, `const FULL_JAPAN_SHOPS = ${outJson.trimEnd()};\n`, 'utf8');

    // Run full normalization + deduplication + strict validation
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'normalize-and-validate.js'), '--apply'], { stdio: 'inherit' });
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'validate-shops.js')], { stdio: 'inherit' });
    console.log('✅ 全検証を通過し、地図データ (japan_shops_full.json / .js) を自動更新しました！');
  } catch (err) {
    // Roll back on any validation failure so production map is never broken
    fs.writeFileSync(SHOPS_JSON, prevJson, 'utf8');
    fs.writeFileSync(SHOPS_JS, prevJs, 'utf8');
    console.error('❌ 検証に失敗したため地図データの自動更新をロールバックしました:', err.message);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('❌ apply-weekly-map-updates error:', err.message);
  process.exit(1);
});
