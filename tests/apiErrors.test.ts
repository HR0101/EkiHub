import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ApiRequestError,
  CENTER_TIMEOUT_MS,
  fetchCenterStation,
  fetchStations,
} from "@/lib/api";
import type { CenterRequest } from "@/types/ekihub";

const request: CenterRequest = { origins: ["新宿", "横浜"], mode: "A" };
const fetchMock = vi.fn<typeof fetch>();

/** 失敗した呼び出しの例外を取り出す */
async function catchError(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error("失敗するはずの呼び出しが成功した");
    },
    (error: unknown) => error,
  );
}

/** 中止されるまで応答しない fetch */
function neverResponds(_url: unknown, init?: RequestInit): Promise<Response> {
  return new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

describe("APIの失敗の見分け", () => {
  it("サーバーが返した理由は、その文言のまま渡す", async () => {
    fetchMock.mockResolvedValue(
      Response.json(
        { error: "登録されていない駅名があります: 架空", unknown: ["架空"] },
        { status: 400 },
      ),
    );
    const error = await catchError(fetchCenterStation(request));
    expect(error).toMatchObject({
      kind: "server",
      status: 400,
      message: "登録されていない駅名があります: 架空",
      unknown: ["架空"],
    });
  });

  it.each([
    ["502のHTML", "<html>Bad Gateway</html>", 502],
    ["500の空本文", "", 500],
    ["200のHTML", "<html></html>", 200],
    ["200の壊れたJSON", '{"best":', 200],
    ["200のnull", "null", 200],
  ])("%s は理由の分からない失敗として扱う", async (_name, body, status) => {
    fetchMock.mockResolvedValue(new Response(body, { status }));
    const error = await catchError(fetchCenterStation(request));
    expect(error).toBeInstanceOf(ApiRequestError);
    expect(error).toMatchObject({ kind: "badResponse", status });
  });

  it("駅一覧の形が違えば失敗にする", async () => {
    fetchMock.mockResolvedValue(Response.json({ count: 0 }));
    expect(await catchError(fetchStations())).toMatchObject({
      kind: "badResponse",
    });
  });

  it("つながらないときは network にする", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await catchError(fetchCenterStation(request))).toMatchObject({
      kind: "network",
      status: 0,
    });
  });

  it("応答が無ければ上限で打ち切る", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(neverResponds);
    const failure = catchError(fetchCenterStation(request));
    await vi.advanceTimersByTimeAsync(CENTER_TIMEOUT_MS);
    expect(await failure).toMatchObject({ kind: "timeout" });
  });

  it("本文の受信中に止まっても上限で打ち切る", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(async (_url, init) => {
      const body = new ReadableStream({
        start(controller) {
          init?.signal?.addEventListener("abort", () =>
            controller.error(init.signal?.reason),
          );
        },
      });
      return new Response(body, { status: 200 });
    });
    const failure = catchError(fetchCenterStation(request));
    await vi.advanceTimersByTimeAsync(CENTER_TIMEOUT_MS);
    expect(await failure).toMatchObject({ kind: "timeout" });
  });

  it("呼び出し元が中止したときは、失敗ではなく中止として伝える", async () => {
    fetchMock.mockImplementation(neverResponds);
    const controller = new AbortController();
    const failure = catchError(fetchStations(controller.signal));
    controller.abort();
    const error = await failure;
    expect(error).not.toBeInstanceOf(ApiRequestError);
    expect(error).toMatchObject({ name: "AbortError" });
  });
});
