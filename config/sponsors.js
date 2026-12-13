/**
 * GO BURGER スポンサーリンク（アフィリエイト）設定ファイル
 * ============================================================
 * このファイル1つを編集するだけで、マップ画面下部・週刊ニュース記事下の
 * スポンサーリンク枠を安全に差し替えられます。
 *
 * ※ A8.net 等のASPから発行されたHTMLコードは規約上改変せず、
 *    そのまま `type: "html"` の `html` 欄に設定してください。
 */
(function (global) {
    const GO_BURGER_SPONSORS = {
        settings: {
            // Amazon アソシエイトを使う場合のみトラッキングID（例: "goburger-22"）を入力
            amazonAssociateTag: "",
            // スポンサー枠の表示ラベル（景品表示法・ステマ規制対応）
            label: "PR",
            // 複数件ある場合の自動ローテーション間隔（ミリ秒 / 0で自動切替オフ）
            rotationIntervalMs: 10000,
            // 複数件ある場合に前後切替ボタンを表示するか
            showControls: true
        },
        items: [
            {
                id: "a8-production-banner-1",
                enabled: true,
                provider: "a8",
                type: "html",
                badge: "PR",
                title: "A8.net スポンサーリンク 1",
                description: "",
                ctaText: "",
                url: "",
                imageUrl: "",
                trackingPixelUrl: "",
                html: `<a href="https://px.a8.net/svt/ejp?a8mat=4BIOXK+EUNA0I+1ZWM+6KESX" rel="nofollow"><img border="0" width="320" height="50" alt="" src="https://www25.a8.net/svt/bgt?aid=261212600898&wid=001&eno=01&mid=s00000009319001103000&mc=1"></a><img border="0" width="1" height="1" src="https://www17.a8.net/0.gif?a8mat=4BIOXK+EUNA0I+1ZWM+6KESX" alt="">`
            },
            {
                id: "a8-production-banner-2",
                enabled: true,
                provider: "a8",
                type: "html",
                badge: "PR",
                title: "A8.net スポンサーリンク 2",
                description: "",
                ctaText: "",
                url: "",
                imageUrl: "",
                trackingPixelUrl: "",
                html: `<a href="https://px.a8.net/svt/ejp?a8mat=4BIOXK+FT6F3M+4WJK+5ZEMP" rel="nofollow"><img border="0" width="320" height="50" alt="" src="https://www25.a8.net/svt/bgt?aid=261212600956&wid=001&eno=01&mid=s00000022880001005000&mc=1"></a><img border="0" width="1" height="1" src="https://www18.a8.net/0.gif?a8mat=4BIOXK+FT6F3M+4WJK+5ZEMP" alt="">`
            },
            // ▼ 追加で他のアフィリエイト案件をローテーション表示したい場合は enabled: true にしてURLを差し替え
            {
                id: "amazon-burger-press",
                enabled: false,
                provider: "amazon",
                type: "text",
                badge: "Amazon",
                title: "おうちで本格スマッシュバーガー！人気の鋳鉄バーガープレス＆鉄板特集",
                description: "自宅でもカリッと香ばしい肉厚パティを焼ける定番アイテム",
                ctaText: "Amazonで見る",
                url: "https://www.amazon.co.jp/s?k=%E3%83%8F%E3%83%B3%E3%83%90%E3%83%BC%E3%82%AC%E3%83%BC+%E3%83%97%E3%83%AC%E3%82%B9+%E9%89%84%E6%9D%BF",
                imageUrl: "",
                trackingPixelUrl: "",
                html: ""
            },
            {
                id: "rakuten-wagyu-patty",
                enabled: false,
                provider: "rakuten",
                type: "text",
                badge: "楽天市場",
                title: "全国のご当地グルメバーガー＆黒毛和牛100%パティをお取り寄せ",
                description: "名店の味や無添加バンズを自宅で楽しめる人気セット",
                ctaText: "楽天で探す",
                url: "https://search.rakuten.co.jp/search/mall/%E3%82%B0%E3%83%AB%E3%83%A1%E3%83%90%E3%83%BC%E3%82%AC%E3%83%BC+%E3%83%91%E3%83%86%E3%82%A3/",
                imageUrl: "",
                trackingPixelUrl: "",
                html: ""
            }
        ],

        // AmazonトラッキングIDが設定されていれば自動で ?tag=... を付与するヘルパー
        resolveUrl: function (item) {
            if (!item || !item.url) return "";
            let targetUrl = item.url;
            const tag = this.settings && this.settings.amazonAssociateTag
                ? String(this.settings.amazonAssociateTag).trim()
                : "";
            if (tag && item.provider === "amazon" && /amazon\.co\.jp/i.test(targetUrl) && !/[?&]tag=/i.test(targetUrl)) {
                const sep = targetUrl.includes("?") ? "&" : "?";
                targetUrl = `${targetUrl}${sep}tag=${encodeURIComponent(tag)}`;
            }
            return targetUrl;
        }
    };

    if (typeof module !== "undefined" && module.exports) {
        module.exports = GO_BURGER_SPONSORS;
    } else {
        global.GO_BURGER_SPONSORS = GO_BURGER_SPONSORS;
    }
})(typeof window !== "undefined" ? window : globalThis);
