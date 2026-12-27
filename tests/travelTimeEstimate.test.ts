import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import references from "../data/travelTimeReferences.json";
import { getOrBuildGraph, shortestFrom } from "../lib/stationGraph.js";
import { loadRailLines, loadStations } from "@/server/stationRepository";

/**
 * 鉄道網ルート概算（lib/railNetwork.js）の所要時間を、参照値と突き合わせる。
 *
 * 参照値は data/travelTimeReferences.json にあり、種類によって確かさが違う。
 *   lookup    … 乗換案内で検索した値
 *   guide     … 時刻表上の目安（検索・実測した値ではない）
 *   timetable … 事業者が公開する時刻表（GTFS）から求めた値
 *
 * 各区間は ±30%、区間のまとまりごとの誤差の平均（長め・短めへの偏り）は ±10% に収める。
 * 作り方と区間ごとの結果は data/travel-time-accuracy.md に記録している。
 */

interface ReferenceRoute {
  from: string;
  to: string;
  /** 参照する所要時間（分） */
  minutes: number;
  group: string;
}

/** 1区間あたりの許容誤差（相対） */
const MAX_ROUTE_ERROR = 0.3;
/** 区間のまとまりごとの、誤差の平均の許容幅（相対） */
const MAX_MEAN_BIAS = 0.1;
/** 公開時刻表の区間（路面電車を除く）の平均絶対誤差の上限（分） */
const MAX_TIMETABLE_MAE_MIN = 3;
/** 路面電車の平均絶対誤差の上限（分）。併用軌道の遅さを距離だけでは表せない */
const MAX_TRAM_MAE_MIN = 10;
/** 乗換を含む区間で許す、短めへの偏りの下限（相対） */
const MIN_TRANSFER_BIAS = -0.2;
/** 全国約9,000駅の読み込みとグラフ構築を待つ時間 */
const GRAPH_BUILD_TIMEOUT_MS = 60_000;

const ROUTES: ReferenceRoute[] = references.routes;
const routesIn = (...groups: string[]) => ROUTES.filter((route) => groups.includes(route.group));

let estimateMinutes: (from: string, to: string) => number;

beforeAll(async () => {
  // ODPT の駅で拡張せず、リポジトリに同梱した駅データだけで計算する
  vi.stubEnv("ODPT_TOKEN", "");
  // 本番と同じく路線データを渡し、路線ベースのグラフで計算する
  const graph = getOrBuildGraph(await loadStations(), { railLines: await loadRailLines() });
  estimateMinutes = (from, to) => {
    const fromIndex = graph.indexByName.get(from);
    const toIndex = graph.indexByName.get(to);
    if (fromIndex === undefined || toIndex === undefined) {
      throw new Error(`駅が見つかりません: ${from} → ${to}`);
    }
    return shortestFrom(graph, fromIndex).minutes[toIndex]!;
  };
}, GRAPH_BUILD_TIMEOUT_MS);

afterAll(() => {
  vi.unstubAllEnvs();
});

/** 推定が参照値よりどれだけ長い（正）／短い（負）か */
function relativeError(route: ReferenceRoute): number {
  return estimateMinutes(route.from, route.to) / route.minutes - 1;
}

function mean(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

/** 平均絶対誤差（分） */
function meanAbsoluteError(routes: ReferenceRoute[]): number {
  return mean(routes.map((route) => Math.abs(estimateMinutes(route.from, route.to) - route.minutes)));
}

describe.each([
  { region: "関東（乗換案内）", group: "kanto" },
  { region: "関西・名古屋（時刻表の目安）", group: "kansai-chubu" },
])("鉄道網ルート概算の所要時間：$region", ({ group }) => {
  const routes = routesIn(group);

  it.each(routes)("$from → $to が参照値（$minutes 分）の ±30% に収まる", (route) => {
    const estimated = estimateMinutes(route.from, route.to);
    expect(
      Math.abs(relativeError(route)),
      `推定 ${estimated.toFixed(1)} 分`,
    ).toBeLessThanOrEqual(MAX_ROUTE_ERROR);
  });

  it("全体として長め・短めに偏らない", () => {
    expect(Math.abs(mean(routes.map(relativeError)))).toBeLessThanOrEqual(MAX_MEAN_BIAS);
  });
});

describe("鉄道網ルート概算の所要時間：公開時刻表（都市部・地方）", () => {
  const routes = routesIn("urban", "rural");

  it("乗換案内・時刻表の30区間以上で検証している", () => {
    expect(routesIn("kanto", "urban", "rural").length).toBeGreaterThanOrEqual(30);
  });

  it("すべての区間が ±30% に収まる", () => {
    const outliers = routes.filter((route) => Math.abs(relativeError(route)) > MAX_ROUTE_ERROR);
    expect(outliers.map((route) => `${route.from}→${route.to}`)).toEqual([]);
  });

  it("平均絶対誤差が3分以内に収まる", () => {
    expect(meanAbsoluteError(routes)).toBeLessThanOrEqual(MAX_TIMETABLE_MAE_MIN);
  });
});

describe("鉄道網ルート概算の所要時間：誤差の大きい区間", () => {
  it("乗換を含む区間を、極端に短く見積もらない", () => {
    // 参照値は都営だけで移動した時間なので、他社線を使える概算の方が短くなりうる
    expect(mean(routesIn("urban-transfer").map(relativeError))).toBeGreaterThan(MIN_TRANSFER_BIAS);
  });

  it("路面電車の平均絶対誤差が10分以内に収まる", () => {
    expect(meanAbsoluteError(routesIn("tram"))).toBeLessThanOrEqual(MAX_TRAM_MAE_MIN);
  });
});
