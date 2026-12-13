#!/usr/bin/env node
/**
 * GO BURGER 週刊ニュース 静的HTML同期スクリプト
 * ---------------------------------------------------------
 * data/weekly-news.json の内容を元に、以下を自動同期します:
 *  1. news.html 内のクローラー向け初期静的HTML (一覧＋全記事詳細)
 *  2. news.html 内の構造化データ (JSON-LD)
 *  3. index.html 内の最新週刊ニュースプレビュー (存在する場合)
 *
 * 使い方:
 *   node scripts/build-news.js
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DATA_PATH = path.join(ROOT, 'data', 'weekly-news.json');
const NEWS_HTML_PATH = path.join(ROOT, 'news.html');
const INDEX_HTML_PATH = path.join(ROOT, 'index.html');

function escapeHtml(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function badgeMeta(type) {
    if (type === 'new') {
        return { label: 'NEW 新店', cls: 'bg-emerald-100 text-emerald-800 border-emerald-200' };
    }
    if (type === 'closed') {
        return { label: '閉店確認', cls: 'bg-slate-200 text-slate-700 border-slate-300' };
    }
    return { label: 'トピック', cls: 'bg-amber-100 text-amber-800 border-amber-200' };
}

function renderIssueArticleHtml(issue, idx) {
    const newCount = (issue.items || []).filter(i => i.type === 'new').length;
    const closedCount = (issue.items || []).filter(i => i.type === 'closed').length;
    const infoCount = (issue.items || []).filter(i => i.type !== 'new' && i.type !== 'closed').length;

    const itemsHtml = (issue.items || []).map(item => {
        const badge = badgeMeta(item.type);
        const mapsUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(item.shopName + ' ' + (item.address || item.area || ''))}`;
        return `
            <div class="rounded-2xl border border-slate-200/80 bg-slate-50/70 p-4 sm:p-5 space-y-2.5" data-item-type="${escapeHtml(item.type)}" data-item-pref="${escapeHtml(item.prefecture || '')}">
                <div class="flex flex-wrap items-center gap-2 text-xs">
                    <span class="inline-flex items-center px-2.5 py-0.5 rounded-full font-bold border ${badge.cls}">${badge.label}</span>
                    <span class="inline-flex items-center px-2 py-0.5 rounded-md bg-white border border-slate-200 font-semibold text-slate-700">📍 ${escapeHtml(item.area)}</span>
                    <time datetime="${escapeHtml(item.date)}" class="text-slate-500 font-medium ml-auto">${escapeHtml(item.date)}</time>
                </div>
                <h3 class="text-base sm:text-lg font-extrabold text-slate-900 leading-snug">${escapeHtml(item.shopName)}</h3>
                <p class="text-xs sm:text-sm font-bold text-slate-700">${escapeHtml(item.headline)}</p>
                <p class="text-xs sm:text-sm text-slate-600 leading-relaxed">${escapeHtml(item.description)}</p>
                <div class="pt-1 flex flex-wrap items-center gap-2 text-xs">
                    ${item.address ? `<span class="text-slate-500">住所: ${escapeHtml(item.address)}</span>` : ''}
                    <div class="flex flex-wrap gap-2 sm:ml-auto">
                        <a href="${mapsUrl}" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white border border-slate-200 text-slate-700 font-bold hover:border-brand-300 hover:text-brand-600 transition">🗺️ Googleマップで開く</a>
                        ${item.url ? `<a href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-900 text-white font-bold hover:bg-brand-600 transition">詳細・参考リンク ↗</a>` : ''}
                    </div>
                </div>
            </div>`;
    }).join('\n');

    return `
        <article id="issue-${escapeHtml(issue.id)}" data-issue-id="${escapeHtml(issue.id)}" class="bg-white rounded-3xl border border-slate-200/80 shadow-sm overflow-hidden">
            <div class="p-6 sm:p-8 border-b border-slate-100 space-y-3">
                <div class="flex flex-wrap items-center gap-2 text-xs">
                    ${idx === 0 ? '<span class="px-2.5 py-0.5 rounded-full bg-brand-600 text-white font-extrabold tracking-wide">LATEST</span>' : ''}
                    <span class="px-2.5 py-0.5 rounded-full bg-brand-50 text-brand-700 font-bold">${escapeHtml(issue.weekLabel)}</span>
                    <span class="text-slate-500 font-medium">対象期間: ${escapeHtml(issue.period)}</span>
                    <time datetime="${escapeHtml(issue.publishedAt)}" class="text-slate-400 font-medium sm:ml-auto">公開日: ${escapeHtml(issue.publishedAt)}</time>
                </div>
                <h2 class="text-xl sm:text-2xl font-black text-slate-900 leading-tight tracking-tight">
                    <a href="?issue=${escapeHtml(issue.id)}" class="hover:text-brand-600 transition">${escapeHtml(issue.title)}</a>
                </h2>
                <p class="text-sm text-slate-600 leading-relaxed">${escapeHtml(issue.summary)}</p>
                <div class="flex flex-wrap gap-2 pt-1 text-xs font-bold">
                    <span class="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-100">新店 ${newCount}件</span>
                    <span class="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 border border-slate-200">閉店確認 ${closedCount}件</span>
                    ${infoCount > 0 ? `<span class="px-2.5 py-1 rounded-lg bg-amber-50 text-amber-700 border border-amber-100">移転・トピック ${infoCount}件</span>` : ''}
                </div>
            </div>
            <div class="p-6 sm:p-8 space-y-6">
                <div class="rounded-2xl bg-brand-50/50 border border-brand-100 p-4 sm:p-5">
                    <p class="text-xs font-extrabold text-brand-700 mb-1.5">編集部まとめ</p>
                    <p class="text-sm text-slate-700 leading-relaxed">${escapeHtml(issue.editorial)}</p>
                </div>
                <div class="grid grid-cols-1 gap-4">
                    ${itemsHtml}
                </div>
            </div>
        </article>`;
}

function renderIndexPreviewHtml(issues) {
    const latest = issues.slice(0, 3);
    return latest.map((issue, idx) => {
        const newCount = (issue.items || []).filter(i => i.type === 'new').length;
        const closedCount = (issue.items || []).filter(i => i.type === 'closed').length;
        return `
            <a href="/news.html?issue=${escapeHtml(issue.id)}" class="group block rounded-2xl bg-slate-50 hover:bg-white border border-slate-200/80 hover:border-brand-300 p-5 transition-all hover:shadow-md space-y-2">
                <div class="flex items-center justify-between gap-2 text-xs">
                    <span class="font-extrabold ${idx === 0 ? 'text-brand-600' : 'text-slate-600'}">${escapeHtml(issue.weekLabel)}</span>
                    <time datetime="${escapeHtml(issue.publishedAt)}" class="text-slate-400">${escapeHtml(issue.publishedAt)}</time>
                </div>
                <h3 class="font-bold text-slate-900 group-hover:text-brand-600 transition text-sm leading-snug line-clamp-2">${escapeHtml(issue.title)}</h3>
                <p class="text-xs text-slate-600 leading-relaxed line-clamp-2">${escapeHtml(issue.summary)}</p>
                <div class="flex items-center gap-2 pt-1 text-[11px] font-bold">
                    <span class="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800">新店 ${newCount}</span>
                    <span class="px-2 py-0.5 rounded bg-slate-200 text-slate-700">閉店 ${closedCount}</span>
                </div>
            </a>`;
    }).join('\n');
}

function renderJsonLd(data) {
    const jsonLd = {
        "@context": "https://schema.org",
        "@type": "CollectionPage",
        "name": "週刊・新店／閉店バーガーニュース - GO BURGER",
        "description": "全国のグルメバーガー・クラフトバーガー専門店の最新オープン情報・閉店確認情報を週ごとにまとめたニュースアーカイブ。",
        "url": "https://go-burger.vercel.app/news.html",
        "mainEntity": {
            "@type": "ItemList",
            "itemListElement": (data.issues || []).map((issue, index) => ({
                "@type": "ListItem",
                "position": index + 1,
                "item": {
                    "@type": "NewsArticle",
                    "headline": issue.title,
                    "datePublished": issue.publishedAt,
                    "description": issue.summary,
                    "author": { "@type": "Organization", "name": "GO BURGER 編集事務局" },
                    "url": `https://go-burger.vercel.app/news.html?issue=${issue.id}`
                }
            }))
        }
    };
    return `<script type="application/ld+json">\n${JSON.stringify(jsonLd, null, 2)}\n</script>`;
}

function replaceBetween(content, startMarker, endMarker, replacement) {
    const startIdx = content.indexOf(startMarker);
    const endIdx = content.indexOf(endMarker);
    if (startIdx === -1 || endIdx === -1) return null;
    return content.slice(0, startIdx + startMarker.length) + '\n' + replacement + '\n' + content.slice(endIdx);
}

function main() {
    const data = JSON.parse(fs.readFileSync(DATA_PATH, 'utf8'));
    const issues = data.issues || [];

    if (fs.existsSync(NEWS_HTML_PATH)) {
        let newsHtml = fs.readFileSync(NEWS_HTML_PATH, 'utf8');
        const staticHtml = issues.map((issue, idx) => renderIssueArticleHtml(issue, idx)).join('\n');
        const updated1 = replaceBetween(newsHtml, '<!-- WEEKLY_NEWS_STATIC_START -->', '<!-- WEEKLY_NEWS_STATIC_END -->', staticHtml);
        if (updated1) newsHtml = updated1;
        const updated2 = replaceBetween(newsHtml, '<!-- WEEKLY_NEWS_JSONLD_START -->', '<!-- WEEKLY_NEWS_JSONLD_END -->', renderJsonLd(data));
        if (updated2) newsHtml = updated2;
        fs.writeFileSync(NEWS_HTML_PATH, newsHtml, 'utf8');
        console.log(`Synced news.html with ${issues.length} weekly issues.`);
    }

    if (fs.existsSync(INDEX_HTML_PATH)) {
        let indexHtml = fs.readFileSync(INDEX_HTML_PATH, 'utf8');
        const previewHtml = renderIndexPreviewHtml(issues);
        const updatedIndex = replaceBetween(indexHtml, '<!-- LATEST_NEWS_PREVIEW_START -->', '<!-- LATEST_NEWS_PREVIEW_END -->', previewHtml);
        if (updatedIndex) {
            fs.writeFileSync(INDEX_HTML_PATH, updatedIndex, 'utf8');
            console.log(`Synced index.html latest news preview (${Math.min(3, issues.length)} issues).`);
        }
    }
}

main();
