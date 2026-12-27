import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SHARE_LINK_DAYS } from "@/lib/shareLink";
import {
  MAX_CLIENT_LINKS_PER_DAY,
  MAX_CLIENT_LINKS_PER_MINUTE,
  MAX_LINKS,
  MAX_LINKS_PER_DAY,
  MAX_LINKS_PER_MINUTE,
  createShareLinkLimiter,
  createShareLinkRepository,
  shareLinkClientKey,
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
const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const LIMITED = expect.objectContaining({ status: 429 });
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

function post(query: unknown, origin = ORIGIN, headers = {}) {
  return POST(
    new Request(`${ORIGIN}/api/share`, {
      method: "POST",
      headers: { Origin: origin, ...headers },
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
    for (let index = 0; index < MAX_LINKS_PER_MINUTE; index++)
      state.repo!.create(`o=${index}`);
    expect(() => state.repo!.create("o=new")).toThrow(
      expect.objectContaining({ status: 429 }),
    );
    expect(state.repo!.create("o=0")).toMatch(/^[\w-]{12}$/);
    time += 61_000;
    expect(state.repo!.create("o=new")).toMatch(/^[\w-]{12}$/);
  });
});

describe("全体の上限", () => {
  /** 毎分の上限にかからない間隔で、違う条件のリンクを作る */
  function fillDay(prefix: string) {
    for (let index = 0; index < MAX_LINKS_PER_DAY; index++) {
      state.repo!.create(`o=${prefix}${index}`);
      time += MINUTE_MS / 10;
    }
  }

  it("毎日上限まで作られても、保存件数は満杯にならない", () => {
    expect(MAX_LINKS_PER_DAY * SHARE_LINK_DAYS).toBeLessThan(MAX_LINKS);
  });

  it("1日の上限に達すると新規だけを断り、1日たてばまた作れる", () => {
    fillDay("a");
    expect(() => state.repo!.create("o=new")).toThrow(LIMITED);
    // 作ったばかりのリンクは使い回せる
    expect(state.repo!.create("o=a0")).toMatch(/^[\w-]{12}$/);
    time += DAY_MS;
    expect(state.repo!.create("o=new")).toMatch(/^[\w-]{12}$/);
  });

  it("古いリンクの期限の延長も1日の上限に数える", () => {
    const old = state.repo!.create("o=old");
    time += DAY_MS;
    fillDay("a");
    expect(() => state.repo!.create("o=old")).toThrow(LIMITED);
    // 延長を断っても、リンクそのものは開ける
    expect(state.repo!.find(old)).toBe("o=old");
    time += DAY_MS;
    fillDay("a");
    expect(() => state.repo!.create("o=new")).toThrow(LIMITED);
  });
});

describe("接続元ごとの上限", () => {
  it("毎分の上限は接続元ごとに数え、時間がたてば戻る", () => {
    const limiter = createShareLinkLimiter(() => time);
    for (let index = 0; index < MAX_CLIENT_LINKS_PER_MINUTE; index++)
      limiter.consume("192.0.2.1");
    expect(() => limiter.consume("192.0.2.1")).toThrow(LIMITED);
    expect(() => limiter.consume("192.0.2.2")).not.toThrow();
    time += MINUTE_MS;
    expect(() => limiter.consume("192.0.2.1")).not.toThrow();
  });

  it("ゆっくり作り続けても1日の上限で止まり、1日たてば戻る", () => {
    const limiter = createShareLinkLimiter(() => time);
    for (let index = 0; index < MAX_CLIENT_LINKS_PER_DAY; index++) {
      limiter.consume("192.0.2.1");
      time += MINUTE_MS;
    }
    expect(() => limiter.consume("192.0.2.1")).toThrow(LIMITED);
    time += DAY_MS;
    expect(() => limiter.consume("192.0.2.1")).not.toThrow();
  });

  it.each([
    ["IPv4", "192.0.2.1", "192.0.2.1"],
    ["IPv6は/64にまとめる", "2001:db8:1:2:3:4:5:6", "2001:db8:1:2"],
    ["省略した書き方", "2001:DB8:1:2::9", "2001:db8:1:2"],
    ["前半の0を省略", "2001:db8::1", "2001:db8:0:0"],
    ["IPv4を写したIPv6はまとめない", "::ffff:192.0.2.1", "::ffff:c000:201"],
    ["IPアドレスでない", "unknown", null],
    ["空", "", null],
  ])("%s", (_, ip, key) => {
    const headers = { "CF-Connecting-IP": ip };
    expect(shareLinkClientKey(new Request(ORIGIN, { headers }))).toBe(key);
  });

  it("利用者が書き換えられる X-Forwarded-For は使わない", () => {
    const headers = { "X-Forwarded-For": "192.0.2.1" };
    expect(shareLinkClientKey(new Request(ORIGIN, { headers }))).toBeNull();
  });
});

describe("POST /api/share", () => {
  it("同じ条件の作り直しも数えて断り、別の接続元と接続元不明は通す", async () => {
    const from = (ip: string) =>
      post("o=新宿,横浜", ORIGIN, { "CF-Connecting-IP": ip });
    for (let index = 0; index < MAX_CLIENT_LINKS_PER_MINUTE; index++)
      expect((await from("198.51.100.1")).status).toBe(201);
    expect((await from("198.51.100.1")).status).toBe(429);
    expect((await from("198.51.100.2")).status).toBe(201);
    expect((await post("o=新宿,横浜")).status).toBe(201);
  });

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
