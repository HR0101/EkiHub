import { beforeEach, describe, expect, it, vi } from "vitest";

import { POST } from "../app/api/center/route";
import { computeCenterStation } from "../lib/centerLogic.js";
import { MAX_ORIGINS, MAX_PEOPLE } from "@/server/centerSearch";
import { loadStationIndex, loadStations } from "@/server/stationRepository";
import type { Station } from "@/types/ekihub";

vi.mock("@/server/stationRepository", () => ({
  loadStations: vi.fn(),
  loadStationIndex: vi.fn(),
  loadRailLines: vi.fn().mockResolvedValue([]),
}));
vi.mock("../lib/centerLogic.js", () => ({ computeCenterStation: vi.fn() }));

/** テスト用の駅（座標は実際の位置に近い値） */
function station(name: string, lat: number, lng: number, originalName?: string): Station {
  return { name, kana: "", lat, lng, lines: [], isMajor: false, ...(originalName ? { originalName } : {}) };
}

const HIYOSHI = station("日吉(神奈川)", 35.5539, 139.6469, "日吉");
const SHINJUKU = station("新宿", 35.6897, 139.7005);

/** POST /api/center へ送るリクエストを作る */
function request(origins: string[]): Request {
  return new Request("http://localhost/api/center", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ origins, mode: "B" }),
  });
}

beforeEach(() => {
  vi.mocked(loadStations).mockResolvedValue([HIYOSHI, SHINJUKU]);
  // 読み替え表を反映した索引: 旧駅名「日吉」も日吉(神奈川)を指す
  vi.mocked(loadStationIndex).mockResolvedValue(
    new Map([
      ["日吉(神奈川)", HIYOSHI],
      ["日吉", HIYOSHI],
      ["新宿", SHINJUKU],
    ]),
  );
  vi.mocked(computeCenterStation).mockResolvedValue(
    {} as Awaited<ReturnType<typeof computeCenterStation>>,
  );
});

it("旧駅名を新しい駅名へ読み替え、読み替えたことを返す", async () => {
  const response = await POST(request(["日吉", "新宿"]));
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.origins.map((origin: { name: string }) => origin.name)).toEqual(["日吉(神奈川)", "新宿"]);
  expect(body.renamedOrigins).toEqual([{ from: "日吉", to: "日吉(神奈川)" }]);
  const [options] = vi.mocked(computeCenterStation).mock.calls[0] ?? [];
  expect(options?.originStations.map((origin) => origin.name)).toEqual(["日吉(神奈川)", "新宿"]);
});

it("読み替えが無ければ renamedOrigins を返さない", async () => {
  const response = await POST(request(["日吉(神奈川)", "新宿"]));
  const body = await response.json();
  expect(body.renamedOrigins).toBeUndefined();
});

it("同じ旧駅名が複数あっても知らせは1回にする", async () => {
  const response = await POST(request(["日吉", "日吉", "新宿"]));
  const body = await response.json();
  expect(body.renamedOrigins).toEqual([{ from: "日吉", to: "日吉(神奈川)" }]);
});

it("読み替え表にも無い駅名は 400 を返す", async () => {
  const response = await POST(request(["存在しない駅", "新宿"]));
  expect(response.status).toBe(400);
  expect((await response.json()).unknown).toEqual(["存在しない駅"]);
});

/** 本文をそのまま送ったときの応答 */
const postRaw = (body: string) =>
  POST(new Request("http://localhost/api/center", { method: "POST", body }));
const postPeople = (peopleCounts: string, origins = '["新宿","日吉"]') =>
  postRaw(`{"origins":${origins},"peopleCounts":${peopleCounts}}`);

describe("計算を始める前に断る入力", () => {
  beforeEach(() => vi.mocked(computeCenterStation).mockClear());

  it.each([
    ["不正なJSON", () => postRaw("{bad-json")],
    ["空の本文", () => postRaw("")],
    ["null", () => postRaw("null")],
    ["駅が多すぎる", () => POST(request(Array(MAX_ORIGINS + 1).fill("新宿")))],
    ["巨大な人数", () => postPeople("[1e308,1e308]")],
    ["数にできない人数", () => postPeople("[1e999,1]")],
    ["上限を超えた人数", () => postPeople(`[${MAX_PEOPLE + 1},1]`)],
    ["小数の人数", () => postPeople("[1.5,1]")],
    ["0人", () => postPeople("[0,1]")],
    ["駅の数と合わない人数", () => postPeople("[1]")],
    ["一覧でない人数", () => postPeople("3")],
  ])("%s", async (_, send) => {
    const response = await send();
    expect(response.status).toBe(400);
    expect((await response.json()).error).toEqual(expect.any(String));
    expect(computeCenterStation).not.toHaveBeenCalled();
  });

  it("上限ちょうどの駅数・人数は受け付ける", async () => {
    expect((await POST(request(Array(MAX_ORIGINS).fill("新宿")))).status).toBe(200);
    expect((await postPeople(`[${MAX_PEOPLE},1]`)).status).toBe(200);
  });
});
