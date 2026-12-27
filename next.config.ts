import type { NextConfig } from "next";

/**
 * Content-Security-Policy
 *
 * 旧 server.js から引き継いだ方針（外部は地図タイルのみ許可）を保ちつつ、
 * Next.js の都合に合わせて調整している。
 *   - Leaflet / QRコードは npm から読むため、外部 CDN の許可は不要になった
 *   - フォントは next/font で自ホストするため font-src は 'self' のみ
 *   - Next.js はハイドレーション用のインラインスクリプトを埋め込むため
 *     'unsafe-inline' が必要（開発時は HMR のため 'unsafe-eval' も要る）
 * 値を変えると地図やフォントが壊れるので、利用元が増えた時だけ慎重に更新すること。
 */
function contentSecurityPolicy(isDev: boolean): string {
  const scriptSrc = isDev
    ? "'self' 'unsafe-inline' 'unsafe-eval'"
    : "'self' 'unsafe-inline'";

  return [
    "default-src 'self'",
    `script-src ${scriptSrc}`,
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    // 背景地図（国土地理院）と鉄道路線の重ね合わせ（OpenRailwayMap）のタイル
    "img-src 'self' data: blob: https://cyberjapandata.gsi.go.jp https://*.tiles.openrailwaymap.org",
    // 画面から呼ぶのは自APIだけ（周辺スポットは Google マップへのリンクで、通信しない）
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

const nextConfig: NextConfig = {
  // Oracle VM へは .next/standalone をそのまま置いて node server.js で起動する
  output: "standalone",

  // standalone の出力位置を固定する。
  // 上位ディレクトリに別の package-lock.json があると Next はそこを
  // workspace root と誤検出し、成果物が .next/standalone/<リポジトリ名>/ の
  // 下へ潜ってしまう。配送スクリプトがパスを取り違えるので、
  // このプロジェクト自身を root と明示しておく。
  outputFileTracingRoot: process.cwd(),
  outputFileTracingExcludes: {
    "/*": ["./var/**/*", "./**/*.sqlite*", "./.env*"],
  },
  reactStrictMode: true,

  // 共有リンクのプレビューを読むクローラーは JavaScript を実行しない。
  // Next.js は知らないクローラーへメタデータを後から流し込むため、
  // 誰に対しても最初の HTML の head に入れておく。
  htmlLimitedBots: /.*/,

  // 旧 server.js のセキュリティヘッダをそのまま引き継ぐ
  async headers() {
    const isDev = process.env.NODE_ENV !== "production";
    return [
      {
        source: "/:path*",
        headers: [
          {
            key: "Content-Security-Policy",
            value: contentSecurityPolicy(isDev),
          },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          {
            key: "Permissions-Policy",
            // 現在地の取得機能を廃止したため geolocation も閉じている
            value: "geolocation=(), camera=(), microphone=(), payment=()",
          },
          {
            key: "Strict-Transport-Security",
            value: "max-age=31536000; includeSubDomains",
          },
        ],
      },
      {
        source: "/meet/:path*",
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
    ];
  },
};

export default nextConfig;
