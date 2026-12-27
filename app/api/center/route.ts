import { getOrBuildGraph } from "../../../lib/stationGraph.js";
import { makeProviderFromEnv } from "../../../lib/routeProvider.js";
import {
  DEFAULT_FAIRNESS_WEIGHT,
  DEFAULT_FARE_WEIGHT,
  resolveOrigins,
  searchCenter,
} from "@/server/centerSearch";
import { loadRailLines, loadStations } from "@/server/stationRepository";
import type {
  ApiError,
  CenterRequest,
  CenterResult,
  Mode,
} from "@/types/ekihub";

export const dynamic = "force-dynamic";

/** 経路プロバイダ。環境変数が未設定なら null（距離概算へフォールバック） */
const routeProvider = makeProviderFromEnv();
const ROUTING_ENABLED = Boolean(routeProvider);

/** 0〜1 に収まる数値だけ受け取り、それ以外は既定値へ倒す */
function clampWeight(value: unknown, fallback: number): number {
  return typeof value === "number" && value >= 0 && value <= 1 ? value : fallback;
}

/**
 * 入力中の先行準備。POST と同じモジュールでグラフのキャッシュを温める。
 * グラフのキャッシュは駅配列と路線データの組ごとなので、POST（computeCenterStation）と
 * 同じ路線データを渡す。渡さないと近接グラフという別のグラフができ、先行準備が無駄になる。
 */
export async function GET(): Promise<Response> {
  try {
    getOrBuildGraph(await loadStations(), { railLines: await loadRailLines() });
    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("検索の先行準備に失敗:", error);
    return new Response(null, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}

/** 中心駅算出API */
export async function POST(request: Request): Promise<Response> {
  try {
    const body = (await request.json()) as Partial<CenterRequest>;
    const { origins, mode, weight, fareWeight, peopleCounts } = body;

    if (!Array.isArray(origins) || origins.length < 2) {
      return Response.json(
        { error: "最寄駅を2駅以上入力してください." } satisfies ApiError,
        { status: 400 }
      );
    }

    const safeMode: Mode = mode === "A" ? "A" : "B";
    const fairnessWeight = clampWeight(weight, DEFAULT_FAIRNESS_WEIGHT);
    const safeFareWeight = clampWeight(fareWeight, DEFAULT_FARE_WEIGHT);

    const { originStations, renamedOrigins, unknown } = await resolveOrigins(
      origins.map((name, index) => ({
        name,
        people: Array.isArray(peopleCounts) ? peopleCounts[index] : 1,
      })),
    );

    if (unknown.length > 0) {
      return Response.json(
        {
          error: "登録されていない駅名があります: " + unknown.join("、"),
          unknown,
        } satisfies ApiError,
        { status: 400 }
      );
    }
    if (originStations.length < 2) {
      return Response.json(
        { error: "有効な最寄駅を2駅以上入力してください." } satisfies ApiError,
        { status: 400 }
      );
    }

    const result = await searchCenter({
      originStations,
      mode: safeMode,
      fairnessWeight,
      fareWeight: safeFareWeight,
      routeProvider,
    });

    const payload: CenterResult = {
      ...result,
      origins: originStations.map(({ name, kana, lat, lng, people }) => ({
        name,
        kana,
        lat,
        lng,
        people,
      })),
      routingUsed: ROUTING_ENABLED,
      ...(renamedOrigins.length > 0 ? { renamedOrigins } : {}),
    };
    return Response.json(payload);
  } catch (error) {
    console.error("中心駅の算出に失敗:", error);
    return Response.json(
      {
        error: "算出に失敗しました。時間をおいて再度お試しください。",
      } satisfies ApiError,
      { status: 500 }
    );
  }
}
