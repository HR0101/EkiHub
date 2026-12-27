import type { MetadataRoute } from "next";

/** ピンは中央の安全域に収まるので、丸く切り抜く端末でも同じ画像を使える */
const ICON_SIZES = [192, 512] as const;
const ICON_PURPOSES = ["any", "maskable"] as const;

/** ホーム画面に追加したときの名前・アイコン・開き方 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "EkiHub — みんなの中心駅を探す",
    short_name: "EkiHub",
    description:
      "複数人の最寄駅から、全員が集まりやすい中心駅を提案するWebアプリ",
    lang: "ja",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#f3f7fa",
    theme_color: "#f3f7fa",
    icons: ICON_SIZES.flatMap((size) =>
      ICON_PURPOSES.map((purpose) => ({
        src: `/icon-${size}.png`,
        sizes: `${size}x${size}`,
        type: "image/png",
        purpose,
      })),
    ),
  };
}
