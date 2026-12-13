#!/usr/bin/env node
/**
 * GO BURGER 店舗データ検証スクリプト
 * ---------------------------------------------------------
 * japan_shops_full.json の品質をチェックし、以下を検出します:
 *  - "N/A", "null", "undefined", "-", "不明" などの機械的欠損表記
 *  - 住所の欠損・都道府県のみ・極端に短い住所
 *  - 都道府県フィールドの欠損・不正値
 *  - 座標の欠損・日本国外・初期座標(東京都庁)の固定
 *  - ID の重複
 *
 * 使い方:
 *   npm run validate:shops
 *   node scripts/validate-shops.js --strict   (問題があれば終了コード1を返す)
 */
const fs = require('fs');
const path = require('path');

const DATA_PATH = path.join(__dirname, '..', 'japan_shops_full.json');
const STRICT = process.argv.includes('--strict');

const VALID_PREFS = new Set([
    '北海道', '青森県', '岩手県', '宮城県', '秋田県', '山形県', '福島県',
    '茨城県', '栃木県', '群馬県', '埼玉県', '千葉県', '東京都', '神奈川県',
    '新潟県', '富山県', '石川県', '福井県', '山梨県', '長野県', '岐阜県',
    '静岡県', '愛知県', '三重県', '滋賀県', '京都府', '大阪府', '兵庫県',
    '奈良県', '和歌山県', '鳥取県', '島根県', '岡山県', '広島県', '山口県',
    '徳島県', '香川県', '愛媛県', '高知県', '福岡県', '佐賀県', '長崎県',
    '熊本県', '大分県', '宮崎県', '鹿児島県', '沖縄県'
]);

const NA_PATTERN = /^(n\/a|null|undefined|-|ー|不明|なし)$/i;

function main() {
    const raw = fs.readFileSync(DATA_PATH, 'utf8').replace(/^\uFEFF/, '');
    const shops = JSON.parse(raw);

    const issues = {
        duplicateIds: [],
        naValues: [],
        missingAddress: [],
        shortAddress: [],
        invalidPrefecture: [],
        invalidCoords: [],
        defaultTokyoCoords: []
    };

    const seenIds = new Set();

    for (const shop of shops) {
        if (seenIds.has(shop.id)) {
            issues.duplicateIds.push({ id: shop.id, name: shop.name });
        }
        seenIds.add(shop.id);

        for (const field of ['name', 'address', 'hours', 'payment', 'website', 'prefecture', 'description']) {
            const val = shop[field];
            if (typeof val === 'string' && NA_PATTERN.test(val.trim())) {
                issues.naValues.push({ id: shop.id, name: shop.name, field, value: val });
            }
        }

        const addr = String(shop.address || '').trim();
        if (!addr) {
            issues.missingAddress.push({ id: shop.id, name: shop.name });
        } else if (VALID_PREFS.has(addr) || addr.length <= 7) {
            issues.shortAddress.push({ id: shop.id, name: shop.name, address: addr });
        }

        const pref = String(shop.prefecture || '').trim();
        if (pref && !VALID_PREFS.has(pref)) {
            issues.invalidPrefecture.push({ id: shop.id, name: shop.name, prefecture: pref });
        } else if (!pref) {
            issues.invalidPrefecture.push({ id: shop.id, name: shop.name, prefecture: '(empty)' });
        }

        if (typeof shop.lat !== 'number' || typeof shop.lng !== 'number' ||
            Number.isNaN(shop.lat) || Number.isNaN(shop.lng) ||
            shop.lat < 20 || shop.lat > 46 || shop.lng < 122 || shop.lng > 154) {
            issues.invalidCoords.push({ id: shop.id, name: shop.name, lat: shop.lat, lng: shop.lng });
        } else if (Math.abs(shop.lat - 35.68944) < 0.0001 && Math.abs(shop.lng - 139.69167) < 0.0001) {
            issues.defaultTokyoCoords.push({ id: shop.id, name: shop.name, address: addr });
        }
    }

    console.log('=== GO BURGER Shop Dataset Validation ===');
    console.log(`Total shops:              ${shops.length}`);
    console.log(`Duplicate IDs:            ${issues.duplicateIds.length}`);
    console.log(`N/A or placeholder vals:  ${issues.naValues.length}`);
    console.log(`Missing addresses:        ${issues.missingAddress.length}`);
    console.log(`Short/pref-only address:  ${issues.shortAddress.length}`);
    console.log(`Invalid prefectures:      ${issues.invalidPrefecture.length}`);
    console.log(`Out-of-range coords:      ${issues.invalidCoords.length}`);
    console.log(`Default Tokyo coords:     ${issues.defaultTokyoCoords.length}`);

    if (issues.naValues.length > 0) {
        console.log('\n[N/A or placeholder values (first 10)]');
        issues.naValues.slice(0, 10).forEach(i => console.log(`  #${i.id} ${i.name} -> ${i.field}=${JSON.stringify(i.value)}`));
    }
    if (issues.shortAddress.length > 0) {
        console.log('\n[Short / prefecture-only addresses]');
        issues.shortAddress.forEach(i => console.log(`  #${i.id} ${i.name} -> ${JSON.stringify(i.address)}`));
    }

    const criticalCount = issues.duplicateIds.length + issues.naValues.length + issues.missingAddress.length + issues.invalidCoords.length;
    if (STRICT && criticalCount > 0) {
        process.exit(1);
    }
}

main();
