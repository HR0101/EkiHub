// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, onlineManager } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HomeView } from "@/components/HomeView";
import { LocaleProvider } from "@/i18n/LocaleProvider";
import { useEkiHubStore } from "@/stores/useEkiHubStore";
import type { CenterResult, RankingEntry } from "@/types/ekihub";

const navigation = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => navigation }));
vi.mock("next/dynamic", () => ({ default: () => () => <div data-testid="map" /> }));
vi.mock("@/components/TrainInformation", () => ({ TrainInformation: () => null }));

const best: RankingEntry = {
  name: "品川", kana: "しながわ", lat: 35.6, lng: 139.7, lines: ["山手線"], isMajor: true,
  averageMinutes: 25, totalMinutes: 50, minMinutes: 20, maxMinutes: 30, fairness: 5,
  averageFareYen: 300, totalFareYen: 600, averageTransfers: 0, directCount: 2, routed: false,
  distanceToCentroidKm: 1, score: 0.2,
  travelTimes: [{ from: "新宿", minutes: 20, fareYen: 250, transfers: 0, people: 1, directPossible: true, routed: false }],
};
const result: CenterResult = {
  best, ranking: [best, { ...best, name: "東京" }], centroid: { lat: 35.6, lng: 139.7 }, mode: "A",
  candidateCount: 2, candidateRadiusKm: 20, routingMethod: "graph", routingRefined: false,
  weights: { fairness: 0.6, proximity: 0.4, fare: 0 }, routingUsed: false,
  origins: [
    { name: "新宿", kana: "しんじゅく", lat: 35.7, lng: 139.7, people: 1 },
    { name: "横浜", kana: "よこはま", lat: 35.4, lng: 139.6, people: 1 },
  ],
};
const station = { name: "新宿", kana: "しんじゅく", lat: 35.7, lng: 139.7, lines: ["山手線"], isMajor: true, ridership: 1 };

let isMobile = true;
/** 経路ごとの応答。テストごとに差し替える */
let respondStations: () => Promise<Response>;
let respondCenter: () => Promise<Response>;

const failToConnect = () => Promise.reject(new TypeError("Failed to fetch"));
const okStations = async () => Response.json({ count: 1, stations: [station] });
const okCenter = async () => Response.json(result);

function mount(page: "input" | "results" = "input") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <LocaleProvider><HomeView page={page} /></LocaleProvider>
    </QueryClientProvider>,
  );
}

function submitButton() {
  return screen.getByRole("button", { name: "中心駅を検索する" }) as HTMLButtonElement;
}

beforeEach(() => {
  isMobile = true;
  respondStations = okStations;
  respondCenter = okCenter;
  localStorage.clear();
  sessionStorage.clear();
  navigation.push.mockClear();
  navigation.replace.mockClear();
  window.history.replaceState({}, "", "/");
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(max-width: 899px)" && isMobile,
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
    if (url === "/api/stations") return respondStations();
    if (url === "/api/center" && init?.method === "POST") return respondCenter();
    return Promise.resolve(new Response(null, { status: 204 }));
  }));
  HTMLElement.prototype.scrollIntoView = vi.fn();
  const store = useEkiHubStore.getState();
  store.setResult(null);
  store.setRows([{ name: "新宿", people: 1 }, { name: "横浜", people: 1 }]);
});
afterEach(() => {
  cleanup();
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("通信に失敗したときの復帰", () => {
  it("検索が多すぎて断られたら、画面の言語で案内してやり直せる", async () => {
    window.history.replaceState({}, "", "/results?o=新宿,横浜&people=1,1&mode=A&w=60&fw=0");
    respondCenter = async () => Response.json({ error: "サーバーの文言" }, { status: 429 });
    const { container } = mount("results");
    const sheet = within(container.querySelector(".result-sheet") as HTMLElement);
    expect(await sheet.findByText(/検索が混み合っています/)).toBeDefined();
    expect(screen.queryByText("サーバーの文言")).toBeNull();
    respondCenter = okCenter;
    fireEvent.click(sheet.getByRole("button", { name: "再試行" }));
    await waitFor(() => expect(container.querySelector(".result-card__name")?.textContent).toBe("品川"));
  });

  it("オフラインでも検索中のまま止まらず、理由を示してやり直せる", async () => {
    mount();
    await waitFor(() => expect(submitButton().disabled).toBe(false));
    respondCenter = failToConnect;
    act(() => onlineManager.setOnline(false));
    fireEvent.click(submitButton());
    expect(await screen.findByText(/通信できませんでした/)).toBeDefined();
    expect(screen.queryByText(/Failed to fetch/)).toBeNull();
    respondCenter = okCenter;
    fireEvent.click(submitButton());
    await waitFor(() => expect(navigation.push).toHaveBeenCalledWith(expect.stringMatching(/^\/results\?o=/)));
  });

  it("駅一覧を取得できなければ検索を止め、再読み込みせずに復旧できる", async () => {
    respondStations = failToConnect;
    mount();
    const retry = await screen.findByRole("button", { name: "再試行" });
    expect(screen.getByText(/駅データを読み込めませんでした/)).toBeDefined();
    expect(submitButton().disabled).toBe(true);
    respondStations = okStations;
    fireEvent.click(retry);
    await waitFor(() => expect(submitButton().disabled).toBe(false));
    expect(screen.queryByText(/駅データを読み込めませんでした/)).toBeNull();
  });

  it("共有リンクの表示に失敗したら、同じ条件で再試行できる", async () => {
    window.history.replaceState({}, "", "/results?o=新宿,横浜&people=1,1&mode=A&w=60&fw=0");
    respondCenter = async () => new Response("<html>", { status: 502 });
    const { container } = mount("results");
    const retry = await within(container.querySelector(".result-sheet") as HTMLElement)
      .findByRole("button", { name: "再試行" });
    respondCenter = okCenter;
    fireEvent.click(retry);
    await waitFor(() => expect(container.querySelector(".result-card__name")?.textContent).toBe("品川"));
  });

  it("駅名の誤りには再試行を出さず、条件の変更だけを案内する", async () => {
    window.history.replaceState({}, "", "/results?o=架空,横浜&people=1,1&mode=A&w=60&fw=0");
    respondCenter = async () => Response.json({ error: "登録されていない駅名があります: 架空" }, { status: 400 });
    const { container } = mount("results");
    const sheet = within(container.querySelector(".result-sheet") as HTMLElement);
    expect(await sheet.findByText("登録されていない駅名があります: 架空")).toBeDefined();
    expect(sheet.queryByRole("button", { name: "再試行" })).toBeNull();
    expect(sheet.getByRole("button", { name: "条件を変更" })).toBeDefined();
  });

  it("混雑で中継サーバーに断られたときは、再試行を出す", async () => {
    window.history.replaceState({}, "", "/results?o=新宿,横浜&people=1,1&mode=A&w=60&fw=0");
    respondCenter = async () => new Response("<html>Too Many Requests</html>", { status: 429 });
    const { container } = mount("results");
    const sheet = within(container.querySelector(".result-sheet") as HTMLElement);
    expect(await sheet.findByRole("button", { name: "再試行" })).toBeDefined();
  });
});

describe("駅の入力", () => {
  it("一致する駅が無いことを伝え、変換中は伝えない", async () => {
    mount();
    await waitFor(() => expect(submitButton().disabled).toBe(false));
    const input = screen.getByRole("combobox", { name: "最寄駅 1" });
    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: "ｋ" } });
    expect(screen.queryByText("一致する駅がありません")).toBeNull();
    fireEvent.compositionEnd(input);
    expect(screen.getByText("一致する駅がありません").getAttribute("role")).toBe("status");
    fireEvent.change(input, { target: { value: "しんじゅく" } });
    expect(screen.queryByText("一致する駅がありません")).toBeNull();
    // 次の欄へ移ったら、重なって隠さないように消す
    fireEvent.change(input, { target: { value: "zzz" } });
    expect(screen.getByText("一致する駅がありません")).toBeDefined();
    fireEvent.blur(input);
    expect(screen.queryByText("一致する駅がありません")).toBeNull();
  });
});

describe("候補の比較と共有", () => {
  /** 結果を表示した状態にする */
  function mountWithResult() {
    useEkiHubStore.getState().setResult(result, "o=新宿,横浜&people=1,1&mode=A&w=60&fw=0");
    return mount("results");
  }
  /** 画面に並ぶ順で、各区画の位置を返す */
  function sectionOrder(container: HTMLElement) {
    const all = [...container.querySelectorAll("#result-overview, #station-comparison, #result-map, #travel-times")];
    return all.map((element) => element.id);
  }

  it("スマホでは比較を結果の直後に置き、リンクも同じ順にする", () => {
    const { container } = mountWithResult();
    const order = ["result-overview", "station-comparison", "result-map", "travel-times"];
    expect(sectionOrder(container)).toEqual(order);
    const links = [...container.querySelectorAll(".result-navigation a")];
    expect(links.map((link) => link.getAttribute("href"))).toEqual(order.map((id) => `#${id}`));
  });

  it("PCの並びは変えない", () => {
    isMobile = false;
    const { container } = mountWithResult();
    expect(sectionOrder(container)).toEqual(["result-overview", "result-map", "travel-times", "station-comparison"]);
  });

  it("共有シートがあるスマホでは、共有を先頭の主ボタンにする", async () => {
    vi.stubGlobal("navigator", { share: vi.fn() });
    const { container } = mountWithResult();
    await waitFor(() =>
      expect(container.querySelector(".result-actions > button")?.textContent).toBe("共有"));
    expect(container.querySelector(".result-actions__primary")?.textContent).toBe("共有");
  });

  it("共有に失敗したら代わりの手段を案内し、取り消しでは何も出さない", async () => {
    const share = vi.fn().mockRejectedValue(new DOMException("closed", "AbortError"));
    vi.stubGlobal("navigator", { share });
    mountWithResult();
    const button = await screen.findByRole("button", { name: "共有" });
    await act(async () => { fireEvent.click(button); });
    expect(share).toHaveBeenCalledOnce();
    expect(screen.queryByText(/共有できませんでした/)).toBeNull();
    share.mockRejectedValue(new DOMException("denied", "NotAllowedError"));
    await act(async () => { fireEvent.click(button); });
    expect(screen.getByText(/共有できませんでした/).getAttribute("role")).toBe("alert");
  });
});
