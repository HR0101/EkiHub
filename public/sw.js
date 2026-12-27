/**
 * オフラインでページを開いたときに、案内ページを出すだけの Service Worker。
 *
 * 保存するのは案内ページ1枚だけで、画面・検索結果・運行情報・会員データは
 * 保存しない。古い内容を最新のものとして見せたり、デプロイ後に古い画面が
 * 残ったりするのを防ぐため。ページの読み込み以外の通信には関わらない。
 *
 * 案内ページを変えたら CACHE_NAME の番号を上げること。
 * 取りやめるときは、このファイルを消さずに「登録を解除する」内容へ置き換える
 * （消すだけだと、登録済みの端末に古い Service Worker が残る）。
 */
const CACHE_PREFIX = "ekihub-offline-";
const CACHE_NAME = `${CACHE_PREFIX}v2`;
const OFFLINE_URL = "/offline.html";

async function saveOfflinePage() {
  const cache = await caches.open(CACHE_NAME);
  // ブラウザの保存分ではなく、必ずサーバーの最新版を入れる
  await cache.add(new Request(OFFLINE_URL, { cache: "reload" }));
  await self.skipWaiting();
}

async function removeOldCaches() {
  const names = await caches.keys();
  await Promise.all(
    names
      .filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
      .map((name) => caches.delete(name)),
  );
  await self.clients.claim();
}

async function fetchPage(request) {
  try {
    return await fetch(request);
  } catch {
    const offlinePage = await caches.match(OFFLINE_URL);
    return offlinePage ?? Response.error();
  }
}

self.addEventListener("install", (event) => event.waitUntil(saveOfflinePage()));
self.addEventListener("activate", (event) => event.waitUntil(removeOldCaches()));
self.addEventListener("fetch", (event) => {
  if (event.request.mode === "navigate") {
    event.respondWith(fetchPage(event.request));
  }
});
