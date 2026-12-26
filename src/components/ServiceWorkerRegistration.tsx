"use client";

import { useEffect } from "react";

/** オフライン時の案内（public/sw.js）を有効にする */
export function ServiceWorkerRegistration() {
  useEffect(() => {
    // 開発中は、画面の更新を妨げないよう登録しない
    if (process.env.NODE_ENV !== "production") return;
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker
      // 更新の確認で、ブラウザに残った古い sw.js を使わせない
      .register("/sw.js", { updateViaCache: "none" })
      .catch((error: unknown) => {
        // 案内ページが出なくなるだけで、検索には影響しない
        console.error("Service Worker の登録に失敗しました", error);
      });
  }, []);

  return null;
}
