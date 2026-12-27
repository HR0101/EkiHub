import { resolve } from "node:path";

import { defineConfig, devices } from "@playwright/test";

/**
 * スマホ幅の主要な流れを、本番と同じ standalone の成果物で確かめる。
 * 先に `npm run build && npm run bundle` を実行しておくこと。
 */
const PORT = Number(process.env.E2E_PORT || 3003);
const ORIGIN = `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  // 本物の不具合を隠さないよう、再実行はCIでの1回だけにする
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["github"]] : "list",
  use: {
    ...devices["Pixel 7"],
    // ブラウザを追加でダウンロードせず、入っている Chrome を使う
    channel: "chrome",
    viewport: { width: 390, height: 844 },
    locale: "ja-JP",
    baseURL: ORIGIN,
    trace: "retain-on-failure",
  },
  webServer: {
    command: "node .next/standalone/server.js",
    url: `${ORIGIN}/api/health`,
    reuseExistingServer: false,
    env: {
      NODE_ENV: "production",
      HOSTNAME: "127.0.0.1",
      PORT: String(PORT),
      AUTH_URL: ORIGIN,
      // ログインは試さないので、テスト専用の値でよい
      AUTH_SECRET: "e2e-only-secret",
      // 手元の設定があっても、外部のAPIには接続しない
      ODPT_TOKEN: "",
      ROUTING_PROVIDER: "",
      // 短縮リンクの保存先。test-results は実行のたびに空になる
      MEMBER_DATABASE_PATH: resolve("test-results/members.sqlite"),
    },
  },
});
