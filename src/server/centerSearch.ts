/**
 * 中心駅の検索。検索API（/api/center）と、共有リンクのプレビューで共用する。
 */

import { computeCenterStation } from "../../lib/centerLogic.js";
import {
  loadRailLines,
  loadStationIndex,
  loadStations,
} from "@/server/stationRepository";
import type { Mode, RenamedOrigin, Station } from "@/types/ekihub";

/** 未指定・不正値のときに使う既定の重み */
export const DEFAULT_FAIRNESS_WEIGHT = 0.6;
export const DEFAULT_FARE_WEIGHT = 0;

/**
 * 1回の検索で受け付ける駅数と、1駅あたりの人数の上限。
 * 駅ごとに全国の駅への経路を求めるため、駅数に比例して時間とメモリを使う。
 * 1,000駅だと約1.3GBになり、メモリの小さい本番サーバーが止まる（50駅なら約0.3秒）。
 */
export const MAX_ORIGINS = 50;
export const MAX_PEOPLE = 999;

/** ランキングに残す件数と、経路APIで精緻化する件数 */
const TOP_N = 8;
const REFINE_COUNT = 8;

type OriginStation = Station & { people: number };

export interface ResolvedOrigins {
  originStations: OriginStation[];
  /** 旧駅名から読み替えた駅 */
  renamedOrigins: RenamedOrigin[];
  /** 駅マスタに無かった駅名 */
  unknown: string[];
}

/** 人数は 1 以上の整数だけ受け取る */
function normalizePeople(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 1;
}

/** 入力された駅名を駅マスタへ解決する（人数の重みを付ける） */
export async function resolveOrigins(
  origins: readonly { name: unknown; people: unknown }[],
): Promise<ResolvedOrigins> {
  // 旧駅名（例:「日吉」）も読み替え先の駅を指す
  const stationByName = await loadStationIndex();
  const resolved: ResolvedOrigins = {
    originStations: [],
    renamedOrigins: [],
    unknown: [],
  };

  for (const { name, people } of origins) {
    const trimmed = typeof name === "string" ? name.trim() : "";
    const found = stationByName.get(trimmed);
    if (!found) {
      if (trimmed.length > 0) resolved.unknown.push(trimmed);
      continue;
    }
    // 駅マスタは共有参照なので、複製してから people を付ける
    resolved.originStations.push({ ...found, people: normalizePeople(people) });
    const alreadyNoted = resolved.renamedOrigins.some(
      (entry) => entry.from === trimmed,
    );
    if (found.name !== trimmed && !alreadyNoted) {
      resolved.renamedOrigins.push({ from: trimmed, to: found.name });
    }
  }
  return resolved;
}

/** 解決済みの駅から候補駅を求める */
export async function searchCenter(input: {
  originStations: OriginStation[];
  mode: Mode;
  fairnessWeight: number;
  fareWeight: number;
  /** 経路API。null なら駅ネットワークの概算だけで求める */
  routeProvider: Parameters<typeof computeCenterStation>[0]["routeProvider"];
}) {
  return computeCenterStation({
    ...input,
    allStations: await loadStations(),
    topN: TOP_N,
    refineCount: REFINE_COUNT,
    railLines: await loadRailLines(),
  });
}
