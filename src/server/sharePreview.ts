/**
 * 共有リンクのプレビュー（OGP）に出す内容。
 *
 * プレビューはトーク画面などで、リンクを開いていない人の目にも触れる。
 * 出すのは候補駅と平均所要時間だけにし、各メンバーの最寄駅や人数は載せない。
 */

import type { Metadata } from "next";

import { parseShareParams } from "@/lib/shareUrl";
import {
  DEFAULT_FAIRNESS_WEIGHT,
  DEFAULT_FARE_WEIGHT,
  canPreview,
  resolveOrigins,
  searchCenter,
} from "@/server/centerSearch";

/** プレビューのために計算する駅数の上限。巨大なリンクで計算させないため */
const MAX_PREVIEW_ORIGINS = 20;

const OG_IMAGE = {
  url: "/og-image.png",
  width: 1200,
  height: 630,
  alt: "EkiHub — みんなの中心駅を探す",
};

export interface SharePreview {
  stationName: string;
  averageMinutes: number;
}

/**
 * 共有リンクの条件から、プレビューに出す駅を求める。出せないときは null。
 * headers は、接続元ごとの使いすぎを防ぐために使う。
 */
export async function loadSharePreview(
  search: string,
  headers: Headers,
): Promise<SharePreview | null> {
  const params = parseShareParams(search);
  if (!params || params.origins.length > MAX_PREVIEW_ORIGINS) return null;

  try {
    const { originStations, unknown } = await resolveOrigins(params.origins);
    if (unknown.length > 0 || originStations.length < 2) return null;
    if (!canPreview(headers, originStations.length)) return null;

    const { best, ranking } = await searchCenter({
      originStations,
      mode: params.mode ?? "A",
      fairnessWeight: params.fairnessWeight ?? DEFAULT_FAIRNESS_WEIGHT,
      fareWeight: params.fareWeight ?? DEFAULT_FARE_WEIGHT,
      // クローラーのアクセスで外部の経路APIを呼ばない
      routeProvider: null,
    });
    // URL の station は書き換えられるので、候補にある駅だけを信用する
    const selectedName = new URLSearchParams(search).get("station");
    const station =
      ranking.find((entry) => entry.name === selectedName) ?? best;
    return {
      stationName: station.name,
      averageMinutes: station.averageMinutes,
    };
  } catch (error) {
    console.error("共有プレビューの作成に失敗:", error);
    return null;
  }
}

/** 結果ページのメタデータ。preview が null なら、サイト共通の内容にする */
export function buildResultsMetadata(preview: SharePreview | null): Metadata {
  // URL に各メンバーの最寄駅が入るため、検索エンジンには載せない。
  // 共通の canonical（トップページ）を引き継ぐと、共有先がトップへ
  // 置き換わるサービスがあるので外す。
  const base: Metadata = {
    robots: { index: false, follow: true },
    alternates: { canonical: null },
  };
  if (!preview) return base;

  const title = `集合駅の候補: ${preview.stationName}`;
  const description = `平均所要時間は約${preview.averageMinutes}分（推定）。EkiHubで、ほかの候補駅や地図も確認できます。`;
  return {
    ...base,
    title: `${title} | EkiHub`,
    description,
    openGraph: {
      type: "website",
      siteName: "EkiHub",
      title,
      description,
      locale: "ja_JP",
      images: [OG_IMAGE],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [OG_IMAGE.url],
    },
  };
}
