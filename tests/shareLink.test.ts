import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SHARE_LINK_DAYS } from "@/lib/shareLink";
import {
  MAX_NEW_LINKS_PER_MINUTE,
  createShareLinkRepository,
} from "@/server/shareLinkRepository";
import { POST } from "../app/api/share/route";
import ShortLinkPage from "../app/s/[id]/page";

vi.mock("@/auth", () => ({ auth: vi.fn(), isAuthConfigured: vi.fn() }));
const state = vi.hoisted(() => ({
  repo: undefined as
    | ReturnType<
        typeof import("@/server/shareLinkRepository").createShareLinkRepository
      >
    | undefined,
}));
vi.mock("@/server/shareLinkRepository", async (original) => ({
  ...(await original<typeof import("@/server/shareLinkRepository")>()),
  shareLinkRepository: () => state.repo!,
}));

const ORIGIN = "https://ekihub.example";
const DAY_MS = 24 * 60 * 60 * 1000;
let time: number;

beforeEach(() => {
  time = Date.parse("2026-12-27T00:00:00+09:00");
  state.repo = createShareLinkRepository(":memory:", () => time);
  vi.stubEnv("AUTH_URL", ORIGIN);
});
afterEach(() => {
  state.repo!.close();
  vi.unstubAllEnvs();
});

function post(query: unknown, origin = ORIGIN) {
  return POST(
    new Request(`${ORIGIN}/api/share`, {
      method: "POST",
      headers: { Origin: origin },
      body: JSON.stringify({ query }),
    }),
  );
}
/** 発行したIDが指す条件 */
async function savedParams(query: string) {
  const response = await post(query);
  expect(response.status).toBe(201);
  const { id } = await response.json();
  return new URLSearchParams(state.repo!.find(id)!);
}
const openLink = (id: string) => ShortLinkPage({ params: Promise.resolve({ id }) });

describe("短縮リンクの保存", () => {
  it("当てにくいIDを発行し、同じ条件なら使い回す", () => {
    const id = state.repo!.create("o=a,b");
    expect(id).toMatch(/^[\w-]{12}$/);
    expect(state.repo!.create("o=a,b")).toBe(id);
    expect(state.repo!.create("o=a,c")).not.toBe(id);
  });

  it("期限が切れたら開けず、作り直すと期限が延びる", () => {
    const id = state.repo!.create("o=a,b");
    time += (SHARE_LINK_DAYS - 1) * DAY_MS;
    expect(state.repo!.create("o=a,b")).toBe(id);
    time += (SHARE_LINK_DAYS - 1) * DAY_MS;
    expect(state.repo!.find(id)).toBe("o=a,b");
    time += DAY_MS;
    expect(state.repo!.find(id)).toBeNull();
    // 期限切れの記録は次の作成時に消えるので、IDも新しくなる
    expect(state.repo!.create("o=a,b")).not.toBe(id);
  });

  it("短い時間に作りすぎると新規だけを断り、時間がたてば作れる", () => {
    for (let index = 0; index < MAX_NEW_LINKS_PER_MINUTE; index++)
      state.repo!.create(`o=${index}`);
    expect(() => state.repo!.create("o=new")).toThrow(
      expect.objectContaining({ status: 429 }),
    );
    expect(state.repo!.create("o=0")).toMatch(/^[\w-]{12}$/);
    time += 61_000;
    expect(state.repo!.create("o=new")).toMatch(/^[\w-]{12}$/);
  });
});

describe("POST /api/share", () => {
  it("条件と選んだ駅を保存し、旧駅名は今の駅名に直す", async () => {
    const params = await savedParams(
      "o=日吉,新宿&people=2,1&mode=B&w=30&fw=10&station=渋谷",
    );
    expect(Object.fromEntries(params)).toEqual({
      o: "日吉(神奈川),新宿", people: "2,1", mode: "B", w: "30", fw: "10", station: "渋谷",
    });
  });

  it("決まった項目以外は保存しない", async () => {
    const params = await savedParams("o=新宿,横浜&url=https://evil.example&memo=x");
    expect([...params.keys()]).toEqual(["o", "people", "mode", "w", "fw"]);
  });

  it.each([
    ["駅が1つ", "o=新宿"],
    ["無い駅", "o=新宿,架空"],
    ["無い駅を選択", "o=新宿,横浜&station=https://evil.example"],
    ["人数が多すぎる", "o=新宿,横浜&people=1000,1"],
    ["駅が多すぎる", `o=${Array(51).fill("新宿").join(",")}`],
    ["文字列でない", 1],
  ])("%sなら断る", async (_, query) => {
    expect((await post(query)).status).toBe(400);
  });

  it("他のサイトからの作成と、大きすぎる入力を断る", async () => {
    expect((await post("o=新宿,横浜", "https://evil.example")).status).toBe(403);
    expect((await post("x".repeat(40_000))).status).toBe(413);
  });
});

describe("短縮リンクを開く", () => {
  it("同じサイトの結果画面へ転送する", async () => {
    const id = state.repo!.create("o=a,b");
    await expect(openLink(id)).rejects.toMatchObject({
      digest: expect.stringContaining(";/results?o=a,b;307;"),
    });
  });

  it("無いリンクは404にする", async () => {
    await expect(openLink("missing")).rejects.toMatchObject({
      digest: expect.stringContaining("404"),
    });
  });
});
