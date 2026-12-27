// 駅ネットワークグラフ
// 役割: 駅間の所要時間(分)・距離(m)を、グラフ上の最短経路で概算する.
//
// グラフは2種類あり、getOrBuildGraph が選ぶ.
//   1) 路線ベース(lib/railNetwork.js): 路線データ(data/rail-lines.json)があるときに使う.
//      線路でつながる駅だけを結び、乗換の時間も数える. 線路の無い海の上に辺は生まれない.
//   2) 近接グラフ(buildStationGraph): 路線データが無いときの予備. 全駅の座標だけから作る.
//      - 各駅を「最寄りK駅」かつ「1エッジ最大CAP_M以内」で結ぶ.
//      - CAP_M(=12km)が東京湾横断(約30km)のような水上ショートカットを物理的に排除する.
//        これにより重心が海上に出ても海を渡る経路が生まれず、海上重心問題が根治する.
//      - 並走・近接する別路線の駅も結ぶため、乗換の多い経路や地下鉄・地方路線では短く出やすい.
//
// 経路API(OTP)が無くても自己完結で動き、OTPがあれば centerLogic 側で finalists のみ
// 実データへ精緻化する(本モジュールは概算ネットワークの土台を担う).

import { buildRailNetwork, hasUsableRailLines, haversineMeters } from "./railNetwork.js";

// 地球半径(メートル)
const EARTH_RADIUS_M = 6371000;
// 各駅が接続する近傍駅数. 路線の連続性を保ちつつ過剰な近道を避ける既定値.
const DEFAULT_NEIGHBOR_COUNT = 6;
// 1エッジの最大距離(メートル). これを超える駅間は接続しない.
// 久里浜-浜金谷(約12.7km)など水上を跨ぐ誤接続を防ぐ閾値.
const DEFAULT_EDGE_CAP_M = 12000;
// 駅間の走行速度(km/h). 停車時間は下の PER_HOP_MIN で別に足すため、表定速度より速い値になる.
// 実際の最速経路は快速・直通を使うので、各停の表定速度(約35km/h)に合わせると長く出すぎる.
const DEFAULT_SPEED_KMH = 56;
// ホップ毎(駅間1区間ごと)の停車・加減速オーバーヘッド(分).
// 近接グラフは各停の駅を1つずつ辿るため、この値は区間数の分だけ積み上がる.
// 1.5分では都心を横切る経路(20区間前後)で30分近く上乗せされていた.
const DEFAULT_PER_HOP_MIN = 0.4;

// 構築済みグラフのキャッシュ(駅配列 → 路線データ → グラフ). 同一データの再構築を避ける
const graphCache = new WeakMap();

// 駅間距離(メートル)を所要時間(分)へ換算する
function edgeMinutes(meters, speedKmh, perHopMin) {
  return (meters / 1000 / speedKmh) * 60 + perHopMin;
}

// 近接グラフを構築する
// stations: [{ name, lat, lng, ... }]
// 返り値: { stations, adjacency, indexByName, count, speedKmh, perHopMin }
//   adjacency[i] = [[隣接駅index, 距離m], ...]
export function buildStationGraph(stations, options = {}) {
  const neighborCount = options.neighborCount ?? DEFAULT_NEIGHBOR_COUNT;
  const edgeCapM = options.edgeCapM ?? DEFAULT_EDGE_CAP_M;
  const speedKmh = options.speedKmh ?? DEFAULT_SPEED_KMH;
  const perHopMin = options.perHopMin ?? DEFAULT_PER_HOP_MIN;

  const count = stations.length;
  /** @type {Array<Array<[number, number]>>} */
  const adjacency = Array.from({ length: count }, () => []);
  // 多重辺を避けるための既存エッジ集合(キー: "小index_大index")
  const edgeSeen = new Set();

  const addEdge = (a, b, distance) => {
    const key = a < b ? `${a}_${b}` : `${b}_${a}`;
    if (edgeSeen.has(key)) return;
    edgeSeen.add(key);
    adjacency[a].push([b, distance]);
    adjacency[b].push([a, distance]);
  };

  // 球面距離は南北方向の距離以上になるため、緯度差だけで範囲外を除外できる。
  // 緯度順の索引から該当帯だけを調べ、全国の全ペアで三角関数を計算しない。
  // 日付変更線や極付近でも経度による近似除外は行わず、最終判定は元の球面距離を使う。
  const latitudeOrder = stations.map((station, index) => ({ lat: station.lat, index }))
    .filter((station) => Number.isFinite(station.lat))
    .sort((a, b) => a.lat - b.lat);
  const latitudeSpan = (edgeCapM / EARTH_RADIUS_M) * (180 / Math.PI) + 1e-9;
  for (let i = 0; i < count; i++) {
    const si = stations[i];
    const nearby = [];
    let low = 0;
    let high = latitudeOrder.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (latitudeOrder[mid].lat < si.lat - latitudeSpan) low = mid + 1;
      else high = mid;
    }
    for (let k = low; k < latitudeOrder.length; k++) {
      if (latitudeOrder[k].lat > si.lat + latitudeSpan) break;
      const j = latitudeOrder[k].index;
      if (i === j) continue;
      const distance = haversineMeters(si.lat, si.lng, stations[j].lat, stations[j].lng);
      if (distance <= edgeCapM) nearby.push([distance, j]);
    }
    // 元の駅順を同距離時の優先順にして、総当たり版と接続先を揃える。
    nearby.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const limit = Math.min(neighborCount, nearby.length);
    for (let k = 0; k < limit; k++) {
      const [distance, j] = nearby[k];
      addEdge(i, j, distance);
    }
  }

  const indexByName = new Map(stations.map((s, i) => [s.name, i]));
  return { stations, adjacency, indexByName, count, speedKmh, perHopMin };
}

// 路線ベースのグラフを構築する. 近接グラフと同じく shortestFrom へ渡せる
// 返り値: { stations, indexByName, count, network }
export function buildRailGraph(stations, railLines) {
  return {
    stations,
    indexByName: new Map(stations.map((s, i) => [s.name, i])),
    count: stations.length,
    network: buildRailNetwork(stations, railLines)
  };
}

// 駅配列と路線データをキーにグラフを構築・キャッシュする(同一データなら再利用).
// 路線データがあれば路線ベース、無ければ近接グラフになるため、両方をキーにする.
export function getOrBuildGraph(stations, options = {}) {
  const railLinesKey = options.railLines ?? null;
  let byRailLines = graphCache.get(stations);
  if (!byRailLines) {
    byRailLines = new Map();
    graphCache.set(stations, byRailLines);
  }
  const cached = byRailLines.get(railLinesKey);
  if (cached) return cached;
  const graph = hasUsableRailLines(options.railLines)
    ? buildRailGraph(stations, options.railLines)
    : buildStationGraph(stations, options);
  byRailLines.set(railLinesKey, graph);
  return graph;
}

// 最小ヒープ(キー = 所要時間分). ダイクストラ用の軽量実装.
function createMinHeap() {
  const heap = [];
  const swap = (a, b) => {
    const tmp = heap[a];
    heap[a] = heap[b];
    heap[b] = tmp;
  };
  return {
    get size() {
      return heap.length;
    },
    push(item) {
      heap.push(item);
      let child = heap.length - 1;
      while (child > 0) {
        const parent = (child - 1) >> 1;
        if (heap[parent][0] <= heap[child][0]) break;
        swap(parent, child);
        child = parent;
      }
    },
    pop() {
      const top = heap[0];
      const last = heap.pop();
      if (heap.length > 0) {
        heap[0] = last;
        let parent = 0;
        for (;;) {
          const left = 2 * parent + 1;
          const right = 2 * parent + 2;
          let smallest = parent;
          if (left < heap.length && heap[left][0] < heap[smallest][0]) smallest = left;
          if (right < heap.length && heap[right][0] < heap[smallest][0]) smallest = right;
          if (smallest === parent) break;
          swap(smallest, parent);
          parent = smallest;
        }
      }
      return top;
    }
  };
}

// 出発点 starts([[頂点, 最初にかかる時間分], ...]) から全頂点への最短「所要時間(分)」と、その経路に沿った「累積距離(m)」を返す.
// forEachEdge(u, relax): 頂点 u から出る辺ごとに relax(隣の頂点, 距離m, 所要時間分) を呼ぶ.
function runDijkstra(count, starts, forEachEdge) {
  /** @type {number[]} */
  const minutes = new Array(count).fill(Infinity);
  /** @type {number[]} */
  const meters = new Array(count).fill(Infinity);
  const heap = createMinHeap();
  for (const [start, initialMinutes] of starts) {
    if (initialMinutes >= minutes[start]) continue;
    minutes[start] = initialMinutes;
    meters[start] = 0;
    heap.push([initialMinutes, start]);
  }

  while (heap.size > 0) {
    const [currentMinutes, u] = heap.pop();
    // 取り出した値が既知の最短より大きければ古いエントリなので捨てる
    if (currentMinutes > minutes[u]) continue;
    forEachEdge(u, (v, distance, edgeMin) => {
      const nextMinutes = currentMinutes + edgeMin;
      if (nextMinutes < minutes[v]) {
        minutes[v] = nextMinutes;
        meters[v] = meters[u] + distance;
        heap.push([nextMinutes, v]);
      }
    });
  }
  return { minutes, meters };
}

// 路線ベースのグラフで最短経路を求め、頂点(駅 × 路線)の結果を駅ごとの最短へまとめる
function shortestOnRailNetwork(network, count, originIndex) {
  const { adjacency, stationNodes, walkLinks } = network;
  // 歩いて行ける別の駅から乗り始める場合は、徒歩の時間だけを足す(乗換ではない)
  const starts = [[originIndex, 0], ...walkLinks[originIndex]].flatMap(([station, walkMinutes]) =>
    stationNodes[station].map((node) => [node, walkMinutes])
  );
  const byNode = runDijkstra(adjacency.length, starts, (u, relax) => {
    for (const [v, distance, edgeMin] of adjacency[u]) relax(v, distance, edgeMin);
  });
  /** @type {number[]} */
  const minutes = new Array(count).fill(Infinity);
  /** @type {number[]} */
  const meters = new Array(count).fill(Infinity);
  for (let destination = 0; destination < count; destination++) {
    // 歩いて行ける別の駅で降りる場合も、徒歩の時間だけを足す
    for (const [station, walkMinutes] of [[destination, 0], ...walkLinks[destination]]) {
      for (const node of stationNodes[station]) {
        const total = byNode.minutes[node] + walkMinutes;
        if (total >= minutes[destination]) continue;
        minutes[destination] = total;
        meters[destination] = byNode.meters[node];
      }
    }
  }
  minutes[originIndex] = 0;
  meters[originIndex] = 0;
  return { minutes, meters };
}

// 始点駅(index)から全駅への最短「所要時間(分)」と、その経路に沿った「累積距離(m)」を返す.
// 返り値: { minutes: number[], meters: number[] }(到達不能はInfinity)
export function shortestFrom(graph, originIndex) {
  const { count } = graph;
  if (originIndex < 0 || originIndex >= count) {
    return { minutes: new Array(count).fill(Infinity), meters: new Array(count).fill(Infinity) };
  }
  if (graph.network) return shortestOnRailNetwork(graph.network, count, originIndex);

  const { adjacency, speedKmh, perHopMin } = graph;
  return runDijkstra(count, [[originIndex, 0]], (u, relax) => {
    for (const [v, distance] of adjacency[u]) {
      relax(v, distance, edgeMinutes(distance, speedKmh, perHopMin));
    }
  });
}
