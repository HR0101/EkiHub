import { beforeAll, describe, expect, it, vi } from "vitest";

import {
  LINE_SHAPE_FIXES,
  LOOP_LINES,
  THROUGH_SERVICES,
  buildRailNetwork,
  splitLineIntoSections,
} from "../lib/railNetwork.js";
import { buildRailGraph, buildStationGraph, getOrBuildGraph, shortestFrom } from "../lib/stationGraph.js";
import { loadRailLines, loadStations } from "@/server/stationRepository";
import type { RailLine, Station } from "@/types/ekihub";

/**
 * 路線ベースの鉄道ネットワーク（lib/railNetwork.js）のテスト。
 * 前半は架空の駅で辺の張り方を、後半は同梱データで誤接続・孤立駅が無いことを確かめる。
 */

/** 新快速が走る区間として登録されている路線名 */
const RAPID_LINE = "JR東海道本線(京都線)(京都～大阪)";
/** 優等列車を足さない地方の路線名 */
const LOCAL_LINE = "架空地方鉄道";
/** 緯度 0.01 度 ≒ 1.1km */
const LAT_STEP = 0.01;

/** 南北一直線に駅を並べる。停車駅は乗換駅（2路線）にする */
function makeStations(stopIndexes: number[], count: number): Station[] {
  return Array.from({ length: count }, (_, i) => ({
    name: `駅${i}`,
    kana: "",
    lat: 35 + i * LAT_STEP,
    lng: 135,
    lines: stopIndexes.includes(i) ? ["路線A", "路線B"] : ["路線A"],
    isMajor: false,
  }));
}

function makeStation(name: string, lat: number, lng: number): Station {
  return { name, kana: "", lat, lng, lines: [], isMajor: false };
}

function line(name: string, stations: { name: string }[]): RailLine {
  return { name, stations: stations.map((station) => station.name) };
}

type Network = ReturnType<typeof buildRailNetwork>;

/** 駅 index から、1本の辺で行ける駅の index の一覧を返す（同じ駅での乗換は除く） */
function neighborStations(network: Network, index: number): number[] {
  const found = new Set<number>();
  for (const node of network.stationNodes[index]!) {
    for (const [next] of network.adjacency[node]!) found.add(network.nodeStation[next]!);
  }
  found.delete(index);
  return [...found].sort((a, b) => a - b);
}

describe("優等列車の辺", () => {
  // 駅0・駅10・駅20・駅25 が停車駅。駅0-駅10 は約11km、駅20-駅25 は約5.6km
  const stations = makeStations([0, 10, 20, 25], 26);

  it("新快速の区間で、10km 以上離れた停車駅どうしをすべて結ぶ", () => {
    const network = buildRailNetwork(stations, [line(RAPID_LINE, stations)]);
    expect(neighborStations(network, 0)).toEqual([1, 10, 20, 25]);
    // 駅20-駅25 は近いので結ばない（各停の辺で足りる）
    expect(neighborStations(network, 20)).toEqual([0, 10, 19, 21]);
    // 停車駅でない駅は隣の駅だけにつながる
    expect(neighborStations(network, 5)).toEqual([4, 6]);
  });

  it("主要駅を通らない地方の路線には足さない", () => {
    const network = buildRailNetwork(stations, [line(LOCAL_LINE, stations)]);
    expect(neighborStations(network, 0)).toEqual([1]);
    expect(neighborStations(network, 10)).toEqual([9, 11]);
  });

  it("各停を辿るより早く着き、運賃用の距離は変わらない", () => {
    const rapid = shortestFrom(buildRailGraph(stations, [line(RAPID_LINE, stations)]), 0);
    const local = shortestFrom(buildRailGraph(stations, [line(LOCAL_LINE, stations)]), 0);
    expect(rapid.minutes[25]!).toBeLessThan(local.minutes[25]!);
    expect(rapid.meters[25]!).toBeCloseTo(local.meters[25]!, 3);
  });
});

describe("乗換と徒歩連絡", () => {
  // 南北の X 線（甲・乙・丙）と、乙で交わる東西の Y 線（乙・丁）
  const crossing = [
    makeStation("甲", 35, 135),
    makeStation("乙", 35.02, 135),
    makeStation("丙", 35.04, 135),
    makeStation("丁", 35.02, 135.022),
  ];
  const lines: RailLine[] = [
    { name: "X線", stations: ["甲", "乙", "丙"] },
    { name: "Y線", stations: ["乙", "丁"] },
  ];

  it("別の路線へ移るときだけ乗換の時間を足す", () => {
    const { minutes } = shortestFrom(buildRailGraph(crossing, lines), 0);
    const straight = minutes[2]! - minutes[1]!;
    const withTransfer = minutes[3]! - minutes[1]!;
    // 乙→丙 と 乙→丁 はほぼ同じ距離なので、差は乗換の時間になる
    expect(withTransfer - straight).toBeGreaterThan(4);
    expect(withTransfer - straight).toBeLessThan(6);
  });

  it("乗り始める駅が乗換駅でも、最初の乗車には乗換の時間を足さない", () => {
    const { minutes } = shortestFrom(buildRailGraph(crossing, lines), 1);
    expect(Math.abs(minutes[2]! - minutes[3]!)).toBeLessThan(1);
  });

  it("近いだけの別路線の駅は、歩ける距離でなければ結ばない", () => {
    const stations = [
      makeStation("X1", 35, 135),
      makeStation("X2", 35.02, 135),
      makeStation("Y1", 35, 135.015), // X1 から約1.4km
      makeStation("Y2", 35.02, 135.003), // X2 から約270m
    ];
    const network = buildRailNetwork(stations, [
      { name: "X線", stations: ["X1", "X2"] },
      { name: "Y線", stations: ["Y1", "Y2"] },
    ]);
    expect(neighborStations(network, 0)).toEqual([1]);
    expect(neighborStations(network, 1)).toEqual([0, 3]);
  });

  it("歩いて行ける駅から乗る・そこで降りるときは、徒歩の時間だけを足す", () => {
    const stations = [...crossing, makeStation("甲前", 35, 135.003)]; // 甲から約270m
    const graph = buildRailGraph(stations, [...lines, { name: "Z線", stations: ["甲前", "甲前"] }]);
    const fromStation = shortestFrom(graph, 0).minutes[2]!;
    const fromNearby = shortestFrom(graph, 4).minutes[2]!;
    expect(fromNearby - fromStation).toBeGreaterThan(3);
    expect(fromNearby - fromStation).toBeLessThan(5);
    expect(shortestFrom(graph, 2).minutes[4]!).toBeCloseTo(fromNearby, 6);
  });

  it("新幹線は使わず、新幹線だけの駅は最寄りの在来線の駅へつなぐ", () => {
    const stations = [...crossing, makeStation("新丙", 35.05, 135)];
    const network = buildRailNetwork(stations, [
      ...lines,
      { name: "架空新幹線", stations: ["甲", "新丙"] },
    ]);
    expect(neighborStations(network, 4)).toEqual([2]);
  });
});

describe("グラフの選び方", () => {
  const stations = makeStations([0, 10], 11);
  const railLines = [line(LOCAL_LINE, stations)];

  it("路線データの有無で別のグラフとしてキャッシュする", () => {
    const plain = getOrBuildGraph(stations);
    const rail = getOrBuildGraph(stations, { railLines });
    expect(rail).not.toBe(plain);
    expect(getOrBuildGraph(stations, { railLines })).toBe(rail);
    expect(getOrBuildGraph(stations)).toBe(plain);
  });

  it("路線データが空なら近接グラフで続行する", () => {
    const fallback = getOrBuildGraph(stations, { railLines: [] });
    expect(shortestFrom(fallback, 0).minutes).toEqual(
      shortestFrom(buildStationGraph(stations), 0).minutes,
    );
  });
});

describe("同梱データの監査", () => {
  let stations: Station[];
  let railLines: RailLine[];
  let network: Network;
  const indexOf = (name: string): number => {
    const index = stations.findIndex((station) => station.name === name);
    if (index < 0) throw new Error(`駅が見つかりません: ${name}`);
    return index;
  };
  const neighborNames = (name: string): string[] =>
    neighborStations(network, indexOf(name)).map((index) => stations[index]!.name);

  beforeAll(async () => {
    vi.stubEnv("ODPT_TOKEN", "");
    stations = await loadStations();
    railLines = await loadRailLines();
    network = buildRailNetwork(stations, railLines);
    vi.unstubAllEnvs();
  });

  it("補正の表に書いた路線名・駅名がすべて実在する", () => {
    const stationsByLine = new Map(railLines.map((entry) => [entry.name, new Set(entry.stations)]));
    const missing: string[] = [];
    const check = (lineName: string, stationName: string) => {
      if (!stationsByLine.get(lineName)?.has(stationName)) missing.push(`${lineName}: ${stationName}`);
    };
    for (const [lineName, fix] of Object.entries(LINE_SHAPE_FIXES)) {
      const shape: { branches?: Record<string, string | null>; links?: string[][] } = fix;
      for (const [at, from] of Object.entries(shape.branches ?? {})) {
        check(lineName, at);
        if (from !== null) check(lineName, from);
      }
      // links は元の並びに無い駅へつなぐことがあるので、どちらか一方が路線の駅ならよい
      for (const [a, b] of shape.links ?? []) {
        indexOf(a!);
        indexOf(b!);
        if (!stationsByLine.get(lineName)?.has(a!)) check(lineName, b!);
      }
    }
    for (const [lineA, lineB, station] of THROUGH_SERVICES) {
      const lineNames = network.stationNodes[indexOf(station!)]!.map((node) => network.nodeLine[node]);
      for (const lineName of [lineA!, lineB!]) {
        if (!lineNames.includes(lineName)) missing.push(`${lineName}: ${station}`);
      }
    }
    for (const lineName of LOOP_LINES) {
      if (!stationsByLine.has(lineName)) missing.push(lineName);
    }
    expect(missing).toEqual([]);
  });

  it.each([
    ["恵比寿", "祐天寺"],
    ["中野(東京)", "野方"],
    ["高円寺", "野方"],
    ["吉祥寺", "武蔵関"],
  ])("Issue #16 の誤接続 %s ↔ %s が無い", (a, b) => {
    expect(neighborNames(a)).not.toContain(b);
  });

  it("支線は実際の分岐駅につながる", () => {
    expect(neighborNames("八丁畷")).not.toContain("立川");
    expect(neighborNames("我孫子")).not.toContain("銚子");
    expect(neighborNames("中野新橋")).toEqual(
      expect.arrayContaining(["中野坂上", "中野富士見町"]),
    );
    expect(neighborNames("中野新橋")).not.toContain("荻窪");
  });

  it("路線の区間が実際の駅の順序と一致する", () => {
    const marunouchi = railLines.find((entry) => entry.name === "東京メトロ丸ノ内線")!;
    const [main, branch] = splitLineIntoSections(marunouchi);
    expect(main!.slice(-3)).toEqual(["新高円寺", "南阿佐ケ谷", "荻窪"]);
    expect(branch).toEqual(["中野坂上", "中野新橋", "中野富士見町", "方南町"]);

    const yamanote = railLines.find((entry) => entry.name === "JR山手線")!;
    expect(splitLineIntoSections(yamanote)[0]!.slice(-2)).toEqual(["品川", "大崎"]);
  });

  /** 同じ駅で路線を乗り換える辺の時間（分） */
  const transferMinutes = (stationName: string, lineA: string, lineB: string): number => {
    const nodes = network.stationNodes[indexOf(stationName)]!;
    const from = nodes.find((node) => network.nodeLine[node] === lineA)!;
    const to = nodes.find((node) => network.nodeLine[node] === lineB)!;
    const edge = network.adjacency[from]!.find(([next]) => next === to);
    if (!edge) throw new Error(`乗換の辺がありません: ${stationName} ${lineA} → ${lineB}`);
    return edge[2];
  };

  it("直通しない路線どうしを、端の駅が同じだけで直通とみなさない", () => {
    expect(transferMinutes("東京", "JR中央線(快速)", "JR京葉線")).toBe(5);
    expect(transferMinutes("大崎", "JR山手線", "JR埼京線")).toBe(5);
    expect(transferMinutes("東京", "JR横須賀線", "JR総武本線")).toBe(1);
    expect(
      transferMinutes("大阪", "JR東海道本線(京都線)(京都～大阪)", "JR東海道本線(神戸線)(大阪～神戸)"),
    ).toBe(1);
  });

  it("各駅停車だけの路線は、隣の駅だけにつながる", () => {
    const names = network.stationNodes[indexOf("新宿")]!
      .filter((node) => network.nodeLine[node] === "JR中央・総武線")
      .flatMap((node) => network.adjacency[node]!)
      .filter(([next]) => network.nodeLine[next] === "JR中央・総武線")
      .map(([next]) => stations[network.nodeStation[next]!]!.name);
    expect(names.sort()).toEqual(["代々木", "大久保(東京)"].sort());
  });

  it("別の駅を結ぶ辺は、同じ路線か、歩ける距離か、新幹線だけの駅のつなぎに限られる", () => {
    const wrong: string[] = [];
    network.adjacency.forEach((edges, node) => {
      for (const [next, meters] of edges) {
        const from = network.nodeStation[node]!;
        const to = network.nodeStation[next]!;
        const lineA = network.nodeLine[node]!;
        const lineB = network.nodeLine[next]!;
        if (from === to || lineA === lineB) continue;
        const isWalk = meters === 0;
        const isConnector = lineA === "" || lineB === "";
        if (!isWalk && !isConnector) wrong.push(`${stations[from]!.name} → ${stations[to]!.name}`);
      }
    });
    expect(wrong).toEqual([]);
  });

  it("孤立した駅が無く、本州・四国・九州、北海道、沖縄の3つにまとまる", () => {
    const graph = buildRailGraph(stations, railLines);
    const reached = new Set<number>();
    const sizes: number[] = [];
    stations.forEach((_, index) => {
      if (reached.has(index)) return;
      const members = shortestFrom(graph, index)
        .minutes.map((minutes, station) => (Number.isFinite(minutes) ? station : -1))
        .filter((station) => station >= 0);
      members.forEach((station) => reached.add(station));
      sizes.push(members.length);
    });
    expect(sizes).toHaveLength(3);
    expect(Math.min(...sizes)).toBeGreaterThan(10);
  });

  it("東京湾を渡る近道が無い", () => {
    const graph = buildRailGraph(stations, railLines);
    // 直線では約13kmだが、鉄道では東京・千葉を回るため2時間以上かかる
    const { minutes } = shortestFrom(graph, indexOf("京急久里浜"));
    expect(minutes[indexOf("浜金谷")]!).toBeGreaterThan(120);
  });
});
