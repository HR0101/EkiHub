/**
 * 中心駅の検索。検索API（/api/center）と、共有リンクのプレビューで共用する。
 */

import { isIP } from "node:net";
import { setTimeout as wait } from "node:timers/promises";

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

const MINUTE_MS = 60 * 1000;

/**
 * 1分間に計算する駅数の上限。計算時間は駅数にほぼ比例するので、回数ではなく駅数で数える。
 * 本番では1駅あたり約0.02秒かかり、その間はほかの応答も止まる（50駅で約1秒）。
 * 全体の上限は、検索で約24秒、プレビューで約12秒にあたり、残りをほかの機能に空けておく。
 * 接続元ごとの上限は、同じ回線を使う学校などでも足りるように、5駅の検索なら60回分とする。
 */
export const MAX_CLIENT_STATIONS_PER_MINUTE = 300;
export const MAX_SEARCH_STATIONS_PER_MINUTE = 1_200;
export const MAX_PREVIEW_STATIONS_PER_MINUTE = 600;

/** 覚えておく接続元の数の上限（メモリを使い切らないため） */
const MAX_TRACKED_CLIENTS = 10_000;

/** ランキングに残す件数と、経路APIで精緻化する件数 */
const TOP_N = 8;
const REFINE_COUNT = 8;

/**
 * 接続元を区別するキー。わからないときは null（全体の上限だけで守る）。
 * Cloudflare が付け直す CF-Connecting-IP だけを使う。X-Forwarded-For の先頭は
 * 利用者が自由に書けるので使わない。
 */
export function clientKey(headers: Headers): string | null {
  const ip = headers.get("CF-Connecting-IP") ?? "";
  if (isIP(ip) === 4) return ip;
  if (isIP(ip) !== 6 || ip.includes("%")) return null;

  // URL に通すと、同じアドレスの書き方の違いがそろう
  const address = new URL(`http://[${ip}]`).hostname.slice(1, -1);
  if (address.startsWith("::ffff:")) return address;
  // IPv6 は1契約で大量のアドレスを使えるので、回線単位（/64）でまとめる
  const [head, tail] = address.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const zeros = Array<string>(8 - left.length - right.length).fill("0");
  return [...left, ...zeros, ...right].slice(0, 4).join(":");
}

interface UsageLimit {
  windowMs: number;
  max: number;
}

/**
 * 直近の使用量の制限。キーごとに数え、すべての上限に収まるときだけ記録する。
 * IPアドレスをデータベースやバックアップに残さないよう、メモリにだけ持つ
 * （本番は1プロセスで動く。再起動すると数え直しになる）。
 */
export function createUsageLimiter(
  limits: readonly UsageLimit[],
  now: () => number = () => Date.now(),
) {
  const longestMs = Math.max(...limits.map(({ windowMs }) => windowMs));
  // 最後に使った順に並ぶ。先頭ほど古い
  const usage = new Map<string, { at: number; cost: number }[]>();

  function forgetOldKeys(time: number) {
    for (const [key, uses] of usage) {
      const expired = !uses.some(({ at }) => at > time - longestMs);
      if (!expired && usage.size < MAX_TRACKED_CLIENTS) return;
      usage.delete(key);
    }
  }

  return {
    /** cost の分を使えるなら記録して true、上限を超えるなら記録せずに false */
    consume(key: string, cost = 1): boolean {
      const time = now();
      forgetOldKeys(time);
      const uses = (usage.get(key) ?? []).filter(
        ({ at }) => at > time - longestMs,
      );
      const isWithin = limits.every(({ windowMs, max }) => {
        const used = uses
          .filter(({ at }) => at > time - windowMs)
          .reduce((sum, use) => sum + use.cost, 0);
        return used + cost <= max;
      });
      if (!isWithin) return false;
      usage.delete(key);
      usage.set(key, [...uses, { at: time, cost }]);
      return true;
    },
  };
}

/** 計算する駅数の制限。接続元ごとと全体の両方に収まるときだけ計算してよい */
function createStationBudget(maxTotal: number) {
  const perClient = createUsageLimiter([
    { windowMs: MINUTE_MS, max: MAX_CLIENT_STATIONS_PER_MINUTE },
  ]);
  const total = createUsageLimiter([{ windowMs: MINUTE_MS, max: maxTotal }]);
  return (headers: Headers, stationCount: number): boolean => {
    const client = clientKey(headers);
    // 接続元ごとを先に見て、1人の連続した要求が全体の枠を減らさないようにする
    if (client && !perClient.consume(client, stationCount)) return false;
    return total.consume("all", stationCount);
  };
}

/**
 * 検索とプレビューは枠を分ける。結果ページを開くと両方が動くことがあるのと、
 * 片方が使い切られても、もう片方は使えるようにするため。
 */
export const canSearch = createStationBudget(MAX_SEARCH_STATIONS_PER_MINUTE);
export const canPreview = createStationBudget(MAX_PREVIEW_STATIONS_PER_MINUTE);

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

/**
 * 計算と計算の間に空ける時間。1つの応答は何段階かに分けて処理されるので、
 * 順番を1回譲るだけでは終わらない。遅いサーバーほど各段階も遅いため、
 * 直前の計算にかかった時間に比例させる。
 */
const MIN_SEARCH_GAP_MS = 20;
const SEARCH_GAP_RATIO = 0.2;

let lastSearch: Promise<unknown> = Promise.resolve();

/**
 * 計算を1件ずつ行い、合間にほかの要求へ応答する。
 * 計算中はサーバー全体が止まるため、続けて行うと集中した件数分だけ止まり続ける。
 */
function runInTurn<T>(task: () => Promise<T>): Promise<T> {
  let startedAt = 0;
  const run = lastSearch.then(() => {
    startedAt = performance.now();
    return task();
  });
  const leaveGap = () => {
    const elapsedMs = performance.now() - startedAt;
    return wait(Math.max(MIN_SEARCH_GAP_MS, elapsedMs * SEARCH_GAP_RATIO));
  };
  // 失敗しても次の計算は続ける。失敗そのものは呼び出し元が受け取る
  lastSearch = run.then(leaveGap, leaveGap);
  return run;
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
  const compute = async () =>
    computeCenterStation({
      ...input,
      allStations: await loadStations(),
      topN: TOP_N,
      refineCount: REFINE_COUNT,
      railLines: await loadRailLines(),
    });
  // 経路APIを使う構成では応答待ちが長いので、ほかの検索まで待たせない
  return input.routeProvider ? compute() : runInTurn(compute);
}
