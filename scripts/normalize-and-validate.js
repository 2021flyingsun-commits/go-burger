#!/usr/bin/env node
/**
 * GO BURGER 店舗データ正規化・重複検知・バリデーションスクリプト
 * ============================================================
 * config/brand-normalization.json を読み込み、以下を実行します:
 *  1. 除外チェーン（マクドナルド・モス・バーガーキング等）の検知
 *  2. 複数店舗ブランド名の表記統一（例: KUA'AINA/クアアイナ -> クア・アイナ、シェイクシャック -> Shake Shack）
 *  3. 住所からの市区町村 (municipality) 自動抽出・補完
 *  4. 重複候補の自動検知（同一正規化店名 / 同一正規化住所 / 半径80m以内の近接座標＋類似店名）
 *  5. 品質検証（N/A・欠損・住所抜け・都道府県別サマリー出力）
 *
 * 使い方:
 *   node scripts/normalize-and-validate.js           (レポートのみ / dry-run)
 *   node scripts/normalize-and-validate.js --apply   (正規化・重複統合を適用して JSON & JS 保存)
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DATA_JSON = path.join(ROOT, 'japan_shops_full.json');
const DATA_JS = path.join(ROOT, 'japan_shops_full.js');
const CONFIG_PATH = path.join(ROOT, 'config', 'brand-normalization.json');
const APPLY = process.argv.includes('--apply');

const ALL_PREFS = [
    '北海道', '青森県', '岩手県', '宮城県', '秋田県', '山形県', '福島県',
    '茨城県', '栃木県', '群馬県', '埼玉県', '千葉県', '東京都', '神奈川県',
    '新潟県', '富山県', '石川県', '福井県', '山梨県', '長野県', '岐阜県',
    '静岡県', '愛知県', '三重県', '滋賀県', '京都府', '大阪府', '兵庫県',
    '奈良県', '和歌山県', '鳥取県', '島根県', '岡山県', '広島県', '山口県',
    '徳島県', '香川県', '愛媛県', '高知県', '福岡県', '佐賀県', '長崎県',
    '熊本県', '大分県', '宮崎県', '鹿児島県', '沖縄県'
];
const PREF_SET = new Set(ALL_PREFS);
const NA_PATTERN = /^(n\/a|null|undefined|-|ー|不明|なし)$/i;

function haversineMeters(lat1, lng1, lat2, lng2) {
    const R = 6371000;
    const toRad = d => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function cleanStr(val) {
    if (val === null || val === undefined) return '';
    const s = String(val).replace(/\u3000/g, ' ').replace(/\s+/g, ' ').trim();
    return NA_PATTERN.test(s) ? '' : s;
}

function normalizeBrandName(rawName, brands) {
    let name = cleanStr(rawName);
    if (!name) return '';

    // Normalize apostrophes and full-width spaces
    name = name.replace(/[’`´]/g, "'").replace(/\u3000/g, ' ').replace(/\s+/g, ' ').trim();

    for (const rule of brands) {
        const sortedAliases = [...rule.aliases].sort((a, b) => b.length - a.length);
        for (const alias of sortedAliases) {
            const normAlias = alias.replace(/[’`´]/g, "'");
            const re = new RegExp('^' + escapeRegex(normAlias) + '(?:\\s*[-‐ー・]?\\s*(.*))?$', 'i');
            const m = name.match(re);
            if (!m) continue;

            let branch = (m[1] || '').trim();
            // Remove redundant Japanese/English reading in parentheses at start of branch
            branch = branch.replace(/^\([^)]*\)\s*/, '').trim();
            // Clean extra punctuation
            branch = branch.replace(/^[-‐ー・\s]+/, '').trim();

            if (!branch) {
                return rule.canonical;
            }
            if (rule.appendTen && !/(店|本店|総本店|タワー|TOWER|ヒルズ|広場)$/i.test(branch)) {
                branch = branch + '店';
            }
            return `${rule.canonical} ${branch}`;
        }
    }

    return name;
}

function extractMunicipality(address, prefecture) {
    const addr = cleanStr(address);
    if (!addr) return '';
    let rest = addr;
    if (prefecture && rest.startsWith(prefecture)) {
        rest = rest.slice(prefecture.length).trim();
    } else {
        for (const p of ALL_PREFS) {
            if (rest.startsWith(p)) {
                rest = rest.slice(p.length).trim();
                break;
            }
        }
    }
    // Match city/ward/town/village (e.g. 渋谷区, 横浜市西区, 宮城郡松島町, 北佐久郡軽井沢町, 函館市)
    const m = rest.match(/^([^0-9０-９\s]{1,8}?市[^0-9０-９\s]{1,5}?区|[^0-9０-９\s]{1,6}?郡[^0-9０-９\s]{1,6}?[町村]|[^0-9０-９\s]{1,8}?[市区町村])/);
    return m ? m[1] : '';
}

function normalizeAddressKey(addr) {
    return cleanStr(addr)
        .replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
        .replace(/[ー−―‐]/g, '-')
        .replace(/丁目|番地|番|号/g, '-')
        .replace(/\s+/g, '')
        .replace(/-+/g, '-')
        .replace(/-$/, '')
        .toLowerCase();
}

function normalizeNameKey(name) {
    return cleanStr(name)
        .toLowerCase()
        .replace(/[’`´'\s・\-_().（）]/g, '')
        .replace(/店$/, '');
}

function scoreShopCompleteness(shop) {
    let score = 0;
    const addr = cleanStr(shop.address);
    if (addr && addr.length > 10 && /[0-9０-９]/.test(addr)) score += 4;
    else if (addr) score += 1;
    if (PREF_SET.has(shop.prefecture)) score += 2;
    if (cleanStr(shop.hours)) score += 2;
    if (cleanStr(shop.website)) score += 2;
    if (cleanStr(shop.payment)) score += 1;
    if (shop.openedAt) score += 2;
    if (shop.status === 'closed') score += 3; // preserve confirmed closed mark
    const isDefaultTokyo = Math.abs((shop.lat || 0) - 35.68944) < 0.0001 && Math.abs((shop.lng || 0) - 139.69167) < 0.0001;
    if (!isDefaultTokyo) score += 3;
    return score;
}

function main() {
    const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    const shops = JSON.parse(fs.readFileSync(DATA_JSON, 'utf8').replace(/^\uFEFF/, ''));

    let renamedCount = 0;
    let municipalityAdded = 0;
    const excludedFound = [];
    const renamedSamples = [];

    const processed = shops.map(shop => {
        const copy = { ...shop };
        const beforeName = copy.name;
        const afterName = normalizeBrandName(copy.name, config.brands);
        if (afterName && afterName !== beforeName) {
            copy.name = afterName;
            renamedCount++;
            if (renamedSamples.length < 30) {
                renamedSamples.push({ id: copy.id, before: beforeName, after: afterName });
            }
        }

        const lower = (copy.name || '').toLowerCase();
        const isAllowedBrand = config.policy.allowedChainBrands.some(b => copy.name.startsWith(b));
        if (!isAllowedBrand && config.policy.excludedChainKeywords.some(k => lower.includes(k))) {
            excludedFound.push({ id: copy.id, name: copy.name });
        }

        const muni = extractMunicipality(copy.address, copy.prefecture);
        if (muni && copy.municipality !== muni) {
            copy.municipality = muni;
            municipalityAdded++;
        } else if (!copy.municipality) {
            copy.municipality = '';
        }

        return copy;
    });

    // Duplicate detection: exact normalized name OR (same normalized address & same brand/similar name) OR (within 80m & same normalized name)
    const duplicateGroups = [];
    const removedIds = new Set();

    // Group by normalized name key first
    const byNameKey = new Map();
    for (const s of processed) {
        const nk = normalizeNameKey(s.name);
        if (!nk) continue;
        if (!byNameKey.has(nk)) byNameKey.set(nk, []);
        byNameKey.get(nk).push(s);
    }

    for (const [nk, list] of byNameKey.entries()) {
        if (list.length <= 1) continue;
        // Only merge if same prefecture (or one is missing pref) and not clearly different cities (>3km apart unless one is default Tokyo coord)
        const sorted = list.slice().sort((a, b) => scoreShopCompleteness(b) - scoreShopCompleteness(a));
        const keeper = sorted[0];
        const dupes = [];
        for (let i = 1; i < sorted.length; i++) {
            const cand = sorted[i];
            const samePref = !keeper.prefecture || !cand.prefecture || keeper.prefecture === cand.prefecture;
            if (!samePref) continue;
            const dist = haversineMeters(keeper.lat, keeper.lng, cand.lat, cand.lng);
            const candIsDefault = Math.abs(cand.lat - 35.68944) < 0.0001 && Math.abs(cand.lng - 139.69167) < 0.0001;
            const keeperIsDefault = Math.abs(keeper.lat - 35.68944) < 0.0001 && Math.abs(keeper.lng - 139.69167) < 0.0001;
            if (dist <= 1500 || candIsDefault || keeperIsDefault) {
                // Merge useful fields into keeper if missing
                if (!keeper.hours && cand.hours) keeper.hours = cand.hours;
                if (!keeper.payment && cand.payment) keeper.payment = cand.payment;
                if (!keeper.website && cand.website) keeper.website = cand.website;
                if (!keeper.openedAt && cand.openedAt) keeper.openedAt = cand.openedAt;
                if (cand.status === 'closed') keeper.status = 'closed';
                removedIds.add(cand.id);
                dupes.push(cand);
            }
        }
        if (dupes.length > 0) {
            duplicateGroups.push({
                reason: 'same-normalized-name',
                keeper: `${keeper.id}:${keeper.name}`,
                removed: dupes.map(d => `${d.id}:${d.name}`)
            });
        }
    }

    // Second dedupe pass: same street-level normalized address OR within 45m with same brand/prefix
    function streetKey(addr) {
        const k = normalizeAddressKey(addr);
        // Extract up to chome-ban-go (digits separated by hyphens)
        const m = k.match(/^([^0-9]+[0-9]+(?:-[0-9]+){1,2})/);
        return m ? m[1] : '';
    }

    function brandPrefix(name) {
        const n = cleanStr(name);
        for (const rule of config.brands) {
            if (n === rule.canonical || n.startsWith(rule.canonical + ' ')) {
                return rule.canonical;
            }
        }
        return '';
    }

    const active = processed.filter(s => !removedIds.has(s.id));
    active.sort((a, b) => scoreShopCompleteness(b) - scoreShopCompleteness(a));

    for (let i = 0; i < active.length; i++) {
        const keeper = active[i];
        if (removedIds.has(keeper.id)) continue;
        const kStreet = streetKey(keeper.address);
        const kBrand = brandPrefix(keeper.name);
        const kNorm = normalizeNameKey(keeper.name);
        const kIsDefault = Math.abs(keeper.lat - 35.68944) < 0.0001 && Math.abs(keeper.lng - 139.69167) < 0.0001;

        for (let j = i + 1; j < active.length; j++) {
            const cand = active[j];
            if (removedIds.has(cand.id)) continue;
            if (keeper.prefecture && cand.prefecture && keeper.prefecture !== cand.prefecture) continue;

            const cStreet = streetKey(cand.address);
            const cBrand = brandPrefix(cand.name);
            const cNorm = normalizeNameKey(cand.name);
            const cIsDefault = Math.abs(cand.lat - 35.68944) < 0.0001 && Math.abs(cand.lng - 139.69167) < 0.0001;
            const dist = (!kIsDefault && !cIsDefault) ? haversineMeters(keeper.lat, keeper.lng, cand.lat, cand.lng) : 999999;

            const sameBrand = kBrand && cBrand && kBrand === cBrand;
            const nameContained = kNorm.length >= 4 && cNorm.length >= 4 && (kNorm.includes(cNorm) || cNorm.includes(kNorm));
            const sameStreet = kStreet && cStreet && kStreet === cStreet;

            if ((sameStreet && (sameBrand || nameContained)) || (dist <= 45 && (sameBrand || nameContained))) {
                // Keep the more specific name (e.g. "Burger Mania 恵比寿店" over "Burger Mania")
                if (sameBrand && cand.name.length > keeper.name.length && cand.name.startsWith(kBrand + ' ')) {
                    keeper.name = cand.name;
                }
                if (!keeper.hours && cand.hours) keeper.hours = cand.hours;
                if (!keeper.payment && cand.payment) keeper.payment = cand.payment;
                if (!keeper.website && cand.website) keeper.website = cand.website;
                if (!keeper.openedAt && cand.openedAt) keeper.openedAt = cand.openedAt;
                if (cand.status === 'closed') keeper.status = 'closed';
                removedIds.add(cand.id);
                duplicateGroups.push({
                    reason: sameStreet ? 'same-street-and-brand' : 'near-coord-and-brand',
                    keeper: `${keeper.id}:${keeper.name}`,
                    removed: [`${cand.id}:${cand.name}`]
                });
            }
        }
    }

    const finalShops = processed.filter(s => !removedIds.has(s.id));

    // Also check near-duplicate coordinates (<= 60m) for reporting (without aggressive blind deletion)
    const nearCoordPairs = [];
    for (let i = 0; i < finalShops.length; i++) {
        const a = finalShops[i];
        if (Math.abs(a.lat - 35.68944) < 0.0001 && Math.abs(a.lng - 139.69167) < 0.0001) continue;
        for (let j = i + 1; j < finalShops.length; j++) {
            const b = finalShops[j];
            if (Math.abs(b.lat - 35.68944) < 0.0001 && Math.abs(b.lng - 139.69167) < 0.0001) continue;
            const d = haversineMeters(a.lat, a.lng, b.lat, b.lng);
            if (d <= 60) {
                nearCoordPairs.push({ distM: Math.round(d), a: `${a.id}:${a.name}`, b: `${b.id}:${b.name}` });
            }
        }
    }

    if (APPLY) {
        const jsonStr = JSON.stringify(finalShops, null, 4);
        fs.writeFileSync(DATA_JSON, jsonStr, 'utf8');
        fs.writeFileSync(DATA_JS, 'const FULL_JAPAN_SHOPS = ' + jsonStr + ';\n', 'utf8');
    }

    console.log(`=== Normalization & Deduplication (${APPLY ? 'APPLIED' : 'DRY RUN'}) ===`);
    console.log(`Input shops:              ${shops.length}`);
    console.log(`Brand names normalized:   ${renamedCount}`);
    console.log(`Municipalities populated: ${municipalityAdded}`);
    console.log(`Duplicates merged:        ${removedIds.size} (${duplicateGroups.length} groups)`);
    console.log(`Output shops:             ${finalShops.length}`);
    console.log(`Excluded chain matches:   ${excludedFound.length}`);
    console.log(`Near-coord pairs (<=60m): ${nearCoordPairs.length}`);

    if (renamedSamples.length > 0) {
        console.log('\n[Sample brand normalizations]');
        renamedSamples.slice(0, 15).forEach(r => console.log(`  #${r.id} "${r.before}" -> "${r.after}"`));
    }
    if (duplicateGroups.length > 0) {
        console.log('\n[Merged duplicate groups (first 20)]');
        duplicateGroups.slice(0, 20).forEach(g => console.log(`  keep ${g.keeper} | drop ${g.removed.join(', ')}`));
    }

    // Prefecture Summary
    const prefCounts = {};
    ALL_PREFS.forEach(p => { prefCounts[p] = 0; });
    let unknownPref = 0;
    for (const s of finalShops) {
        if (prefCounts[s.prefecture] !== undefined) prefCounts[s.prefecture]++;
        else unknownPref++;
    }
    const zeroPrefs = ALL_PREFS.filter(p => prefCounts[p] === 0);
    console.log(`\nPrefectures with 0 shops (${zeroPrefs.length}): ${zeroPrefs.join(', ') || 'なし'}`);
    console.log(`Unknown prefecture count: ${unknownPref}`);
}

main();
