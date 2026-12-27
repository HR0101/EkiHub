// 路線ベースの鉄道ネットワーク
// 役割: 路線ごとの駅の並び(data/rail-lines.json)から、実際に線路でつながる隣の駅だけを結んだ
//       グラフを作る. 並走・近接しているだけの別路線の駅は、乗換駅か徒歩連絡でなければ結ばない.
//
// 設計の要点:
//   - 頂点は「駅」ではなく「駅 × 路線」. 同じ駅の別路線へ移る辺に乗換の時間を持たせるので、
//     所要時間が同じくらいなら乗換の少ない経路が選ばれる.
//   - 所要時間は「距離 ÷ 走行速度 + 1区間ごとの停車・加減速」. 係数は路線の種別ごとに持つ.
//   - 急行・快速のある路線は、停車駅とみなす駅どうしを直接結ぶ「優等列車の辺」を足す.
//   - 運賃の概算に特急料金を含めないため、新幹線と特急専用の路線は使わない.
//
// 係数の決め方と精度は data/travel-time-accuracy.md に記録している.
// 乗換回数は直通運転のデータが揃わず実際とずれることがあるため、外へは返さない.

// 地球半径(メートル)
const EARTH_RADIUS_M = 6371000;
const MINUTES_PER_HOUR = 60;
const METERS_PER_KM = 1000;

// 駅間の直線距離を線路の距離へ換算する係数(所要時間の計算だけに使う)
const TRACK_DETOUR_FACTOR = 1.05;

// 路線の種別ごとの走行速度(km/h)と、1区間ごとの停車・加減速の上乗せ(分)
const LINE_SPEEDS = {
  subway: { speedKmh: 50, perHopMin: 1 }, // 地下鉄
  tram: { speedKmh: 30, perHopMin: 1 }, // 路面電車
  main: { speedKmh: 50, perHopMin: 0.6 }, // JR・大手私鉄・都市部の路線・幹線だった第三セクター
  local: { speedKmh: 35, perHopMin: 0.8 }, // そのほかの地方の路線
};

// 優等列車の辺: 表定速度(km/h)・乗り降りの上乗せ(分)・辺を張る最短の直線距離(メートル)
const EXPRESS_SERVICE = { speedKmh: 60, boardingMin: 2, minSpanM: 5000 };
// 新快速が走る区間の優等列車の辺. 京都-大阪(42.8km・約29分)などに合わせた値.
const SPECIAL_RAPID_SERVICE = { speedKmh: 90, boardingMin: 2, minSpanM: 10000 };
// 優等列車の辺で、停車駅間の直線距離を線路の距離へ換算する係数
const EXPRESS_DETOUR_FACTOR = 1.1;
// 優等列車の停車駅とみなす乗り入れ路線数(主要駅はこれに関わらず停車駅とする)
const EXPRESS_STOP_MIN_LINES = 2;

// 乗換1回の時間(分). ホームの移動と、次の列車を待つ時間を含む
const TRANSFER_MIN = 5;
// 直通運転の境目で路線名だけが変わるときの上乗せ(分)
const THROUGH_SERVICE_MIN = 1;
// 駅名が違っても歩いて乗り換えられるとみなす直線距離(メートル)
const WALK_TRANSFER_MAX_M = 500;
// 直線距離を歩く道のりへ換算する係数と、歩く速さ(メートル/分)
const WALK_DETOUR_FACTOR = 1.3;
const WALK_METERS_PER_MIN = 80;
// 新幹線しか通らない駅を、最寄りの在来線の駅へつなぐ距離の上限(メートル)と移動速度(km/h).
// 路線バスなどでの移動を想定する. 上限があるので、海を渡る長いつなぎは生まれない.
const CONNECTOR_MAX_M = 12000;
const CONNECTOR_SPEED_KMH = 20;

// 緯度1度の長さ(メートル). 近い駅を探すときに緯度だけで絞り込むために使う
const METERS_PER_LATITUDE_DEGREE = (EARTH_RADIUS_M * Math.PI) / 180;

// 特急料金が要る路線. 所要時間だけ速く、運賃に料金が入らない経路ができるため除く
const SURCHARGE_LINE_PATTERN = /新幹線|^JR成田エクスプレス$/;
const SUBWAY_LINE_PATTERN = /^東京メトロ|^都営(?!都電)|^OsakaMetro|市営地下鉄|市地下鉄/;
const TRAM_LINE_PATTERN =
  /市電|都電|^東急世田谷線$|^万葉線$|^富山地鉄(市内線|富山都心線|富山港線)$|^福井鉄道福武線$|^豊橋鉄道東田本線$|^京福電鉄|^阪堺電軌|^広電|^伊予鉄道[０-９]|^とさでん交通|^長崎電軌|^宇都宮芳賀ライトレール線$/;
// 幹線の規格で造られた第三セクターの路線(地方の路線より速い)
const FORMER_TRUNK_LINE_PATTERN =
  /^(道南いさりび鉄道線|青い森鉄道|いわて銀河鉄道|しなの鉄道|妙高はねうまライン|日本海ひすいライン|あいの風とやま鉄道線|IRいしかわ鉄道線|ハピラインふくい線|肥薩おれんじ鉄道|伊勢鉄道|智頭急行|北越急行ほくほく線)/;
// 急行・快速を運転する大手私鉄. 主要駅を1つでも通る路線を優等列車のある路線とみなす
const MAJOR_PRIVATE_LINE_PATTERN =
  /^(東武|西武|京王|小田急|東急|京急|京成|相鉄|名鉄|近鉄|南海|京阪|阪急|阪神|西鉄)/;
// そのほかの路線は、主要駅をこの数以上通るときに優等列車のある路線とみなす
const EXPRESS_LINE_MIN_MAJOR_STATIONS = 2;
// 主要駅を多く通るが、各駅停車だけを運転する(または各駅停車が基本の)路線
const LOCAL_ONLY_LINES = new Set(["JR中央・総武線", "JR京浜東北線", "JR根岸線"]);
// 主要駅は少ないが、快速が日中も走る路線(快速エアポート・マリンライナーなど)
const REGIONAL_RAPID_LINES = new Set([
  "JR函館本線(小樽～旭川)",
  "JR千歳線",
  "JR宇野線",
  "JR本四備讃線(瀬戸大橋線)",
]);

// 新快速が走る区間(station_database の路線名)
const SPECIAL_RAPID_LINES = new Set([
  "JR東海道本線(浜松～岐阜)",
  "JR東海道本線(岐阜～美濃赤坂・米原)",
  "JR北陸本線(米原～敦賀)",
  "JR東海道本線(琵琶湖線)(米原～京都)",
  "JR湖西線",
  "JR東海道本線(京都線)(京都～大阪)",
  "JR東海道本線(神戸線)(大阪～神戸)",
  "JR山陽本線(神戸線)(神戸～姫路)",
]);

// 最後の駅から最初の駅へ戻る環状の路線
export const LOOP_LINES = new Set([
  "JR山手線",
  "JR大阪環状線",
  "名古屋市営地下鉄名城線",
  "札幌市電山鼻線",
  "広電Ｌ系統(循環線)",
  "伊予鉄道１系統(環状線)",
  "伊予鉄道２系統(環状線)",
]);

// 元データは支線も1本の並びにまとめているため、そのまま結ぶと「南武線の立川→八丁畷」の
// ような線路の無い辺ができる. 実際の分岐に合わせて直す表.
//   branches: { 駅: 分岐駅 } … その駅の手前で並びを切り、分岐駅からつなぎ直す(null なら切るだけ)
//   links: [[駅, 駅]] … 並びに現れない隣どうしを足す(元の並びに無い駅へつなぐこともできる)
export const LINE_SHAPE_FIXES = {
  "JR南武線": { branches: { "八丁畷": "尻手" } },
  "JR鶴見線": { branches: { "安善": "浅野", "武蔵白石": "安善" } },
  "JR中央本線(東京～塩尻)": { branches: { "川岸": "岡谷" }, links: [["みどり湖", "塩尻"]] },
  "JR成田線": {
    branches: { "久住": "成田", "我孫子": null },
    links: [["下総松崎", "成田"]],
  },
  "JR東北本線(黒磯～利府・盛岡)": { branches: { "陸前山王": "岩切" } },
  // 東京方面への列車は西船橋から京葉線の市川塩浜へ直接入る. 元の並びには南船橋方面しかない
  "JR武蔵野線": { links: [["西船橋", "市川塩浜"]] },
  "JR水郡線": { branches: { "常陸鴻巣": "上菅谷" } },
  "JR小野田線": { branches: { "浜河内": "雀田" } },
  "JR予讃・内子線": { branches: { "高野川": "向井原" }, links: [["新谷", "伊予大洲"]] },
  "JR長崎本線(鳥栖～長崎)": { branches: { "東園(長崎)": "喜々津" }, links: [["現川", "浦上"]] },
  "東武小泉線": { branches: { "太田(群馬)": null }, links: [["東小泉", "竜舞"]] },
  "京成本線": { branches: { "空港第2ビル": "京成成田" } },
  "東京メトロ丸ノ内線": { branches: { "中野新橋": "中野坂上" } },
  "都営大江戸線": { branches: { "西新宿五丁目": "都庁前" }, links: [["新宿", "都庁前"]] },
  "ユーカリが丘線": { links: [["井野(千葉)", "公園"]] },
  "福井鉄道福武線": { branches: { "仁愛女子高校": "福井城址大名町" } },
  "豊橋鉄道東田本線": { branches: { "運動公園前(愛知)": "井原(愛知)" } },
  "神戸新交通ポートアイランド線": {
    branches: { "南公園": "市民広場" },
    links: [["北埠頭", "中公園"]],
  },
};

// 直通運転の境目 [路線, 路線, 境目の駅]. ここで路線が変わっても乗換とはみなさない.
// 同じ路線を区間で分けた境目(「JR東海道本線(…)」どうしの米原など)は、表に書かなくても直通とみなす.
export const THROUGH_SERVICES = [
  ["JR横須賀線", "JR総武本線", "東京"],
  ["JR総武本線", "JR内房線", "千葉"],
  ["JR総武本線", "JR外房線", "千葉"],
  ["JR総武本線", "JR成田線", "佐倉"],
  ["JR京葉線", "JR内房線", "蘇我"],
  ["JR京葉線", "JR外房線", "蘇我"],
  ["JR武蔵野線", "JR京葉線", "市川塩浜"],
  ["JR武蔵野線", "JR京葉線", "南船橋"],
  ["JR京浜東北線", "JR根岸線", "横浜"],
  ["JR埼京線", "JR川越線", "大宮(埼玉)"],
  ["JR中央線(快速)", "JR青梅線", "立川"],
  ["JR上野東京ライン", "JR東海道本線(東京～熱海)", "東京"],
  ["JR上野東京ライン", "JR東北本線(宇都宮線)", "上野"],
  ["JR上野東京ライン", "JR高崎線", "上野"],
  ["JR上野東京ライン", "JR常磐線(上野～取手)", "上野"],
  ["JR東海道本線(東京～熱海)", "JR伊東線", "熱海"],
  ["JR東海道本線(神戸線)(大阪～神戸)", "JR山陽本線(神戸線)(神戸～姫路)", "神戸(兵庫)"],
  ["JR東海道本線(琵琶湖線)(米原～京都)", "JR北陸本線(米原～敦賀)", "米原"],
  ["JR東海道本線(京都線)(京都～大阪)", "JR湖西線", "京都"],
  ["JR東西線", "JR片町線(学研都市線)", "京橋(大阪)"],
  ["JR大阪環状線", "JR阪和線(天王寺～和歌山)", "天王寺"],
  ["JR大阪環状線", "JR関西本線(大和路線)(加茂～ＪＲ難波)", "天王寺"],
  ["JR函館本線(小樽～旭川)", "JR千歳線", "札幌"],
  ["JR本四備讃線(瀬戸大橋線)", "JR宇野線", "茶屋町"],
  ["JR本四備讃線(瀬戸大橋線)", "JR予讃線", "宇多津"],
  ["JR篠栗線(福北ゆたか線)", "JR筑豊本線(福北ゆたか線)(折尾～桂川)", "桂川(福岡)"],
  ["東急東横線", "東京メトロ副都心線", "渋谷"],
  ["東急東横線", "みなとみらい線", "横浜"],
  ["東急東横線", "東急新横浜線", "日吉(神奈川)"],
  ["東急目黒線", "東急新横浜線", "日吉(神奈川)"],
  ["東急新横浜線", "相鉄新横浜線", "新横浜"],
  ["相鉄新横浜線", "相鉄本線", "西谷"],
  ["東急田園都市線", "東京メトロ半蔵門線", "渋谷"],
  ["東急目黒線", "都営三田線", "目黒"],
  ["東急目黒線", "東京メトロ南北線", "目黒"],
  ["東京メトロ南北線", "埼玉高速鉄道", "赤羽岩淵"],
  ["東京メトロ東西線", "JR中央・総武線", "中野(東京)"],
  ["東京メトロ東西線", "東葉高速鉄道", "西船橋"],
  ["東京メトロ千代田線", "JR常磐線(上野～取手)", "綾瀬"],
  ["東京メトロ千代田線", "小田急小田原線", "代々木上原"],
  ["東京メトロ半蔵門線", "東武伊勢崎線", "押上"],
  ["東京メトロ日比谷線", "東武伊勢崎線", "北千住"],
  ["東京メトロ有楽町線", "東武東上線", "和光市"],
  ["東京メトロ副都心線", "東武東上線", "和光市"],
  ["東京メトロ有楽町線", "西武有楽町線", "小竹向原"],
  ["東京メトロ副都心線", "西武有楽町線", "小竹向原"],
  ["西武有楽町線", "西武池袋線", "練馬"],
  ["西武池袋線", "西武秩父線", "吾野"],
  ["都営浅草線", "京成押上線", "押上"],
  ["都営浅草線", "京急本線", "泉岳寺"],
  ["都営新宿線", "京王京王線", "新宿"],
  ["京王京王線", "京王相模原線", "調布"],
  ["京王京王線", "京王高尾線", "北野(東京)"],
  ["京成押上線", "京成本線", "京成高砂"],
  ["京成押上線", "北総鉄道", "京成高砂"],
  ["京急本線", "京急空港線", "京急蒲田"],
  ["京急本線", "京急逗子線", "金沢八景"],
  ["京急本線", "京急久里浜線", "堀ノ内"],
  ["小田急小田原線", "小田急江ノ島線", "相模大野"],
  ["小田急小田原線", "小田急多摩線", "新百合ヶ丘"],
  ["東武伊勢崎線", "東武日光線", "東武動物公園"],
  ["東京臨海高速鉄道", "JR埼京線", "大崎"],
  ["名古屋市営地下鉄鶴舞線", "名鉄豊田線", "赤池(愛知)"],
  ["名古屋市営地下鉄鶴舞線", "名鉄犬山線", "上小田井"],
  ["名鉄常滑線", "名鉄空港線", "常滑"],
  ["京都市営地下鉄烏丸線", "近鉄京都線", "竹田(京都)"],
  ["京都市営地下鉄東西線", "京阪京津線", "御陵"],
  ["近鉄京都線", "近鉄橿原線", "大和西大寺"],
  ["近鉄難波線", "近鉄大阪線", "大阪上本町"],
  ["近鉄大阪線", "近鉄奈良線", "布施"],
  ["近鉄難波線", "阪神なんば線", "大阪難波"],
  ["阪神なんば線", "阪神本線", "尼崎(阪神電気鉄道)"],
  ["阪神本線", "神戸高速東西線", "元町(兵庫)"],
  ["阪急神戸本線", "神戸高速東西線", "三宮"],
  ["神戸高速東西線", "山陽電鉄本線", "西代"],
  ["阪急京都本線", "阪急千里線", "淡路"],
  ["阪急千里線", "OsakaMetro堺筋線", "天神橋筋六丁目"],
  ["OsakaMetro御堂筋線", "北大阪急行線", "江坂"],
  ["OsakaMetro中央線", "近鉄けいはんな線", "長田(大阪)"],
  ["南海高野線(りんかんサンライン)", "南海泉北線", "中百舌鳥"],
  ["南海本線", "南海空港線", "泉佐野"],
  ["神戸市営地下鉄西神線", "神戸市営地下鉄山手線", "新長田"],
  ["神戸市営地下鉄山手線", "神戸市営地下鉄北神線", "新神戸"],
  ["福岡市地下鉄空港線", "JR筑肥線(姪浜～西唐津)", "姪浜"],
];

// 度をラジアンに変換する
function toRadians(degree) {
  return (degree * Math.PI) / 180;
}

// 2地点間のハバーサイン距離(メートル)を返す
export function haversineMeters(aLat, aLng, bLat, bLng) {
  const dLat = toRadians(bLat - aLat);
  const dLng = toRadians(bLng - aLng);
  const h =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(aLat)) * Math.cos(toRadians(bLat)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return EARTH_RADIUS_M * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

// 2駅間の直線距離(メートル)を返す
function distanceBetween(a, b) {
  return haversineMeters(a.lat, a.lng, b.lat, b.lng);
}

// 距離(メートル)を速度(km/h)で移動する時間(分)を返す
function minutesAtSpeed(meters, speedKmh) {
  return (meters / METERS_PER_KM / speedKmh) * MINUTES_PER_HOUR;
}

// 路線データとして使えるか(駅が2つ以上ある路線を1つでも含むか)
export function hasUsableRailLines(railLines) {
  return (
    Array.isArray(railLines) &&
    railLines.some((line) => Array.isArray(line?.stations) && line.stations.length >= 2)
  );
}

// 路線が通る主要駅の数を返す
function countMajorStations(stationIndexes, stations) {
  return stationIndexes.filter((index) => stations[index].isMajor === true).length;
}

// 急行・快速のある路線か(地下鉄・路面電車は各停だけとみなす)
function hasExpressService(name, stationIndexes, stations) {
  if (LOOP_LINES.has(name) || LOCAL_ONLY_LINES.has(name)) return false;
  if (SUBWAY_LINE_PATTERN.test(name) || TRAM_LINE_PATTERN.test(name)) return false;
  if (REGIONAL_RAPID_LINES.has(name)) return true;
  const required = MAJOR_PRIVATE_LINE_PATTERN.test(name) ? 1 : EXPRESS_LINE_MIN_MAJOR_STATIONS;
  return countMajorStations(stationIndexes, stations) >= required;
}

// 路線の種別に応じた速度の係数を返す
function speedsForLine(name, isExpressLine) {
  if (SUBWAY_LINE_PATTERN.test(name)) return LINE_SPEEDS.subway;
  if (TRAM_LINE_PATTERN.test(name)) return LINE_SPEEDS.tram;
  if (isExpressLine || LOOP_LINES.has(name) || name.startsWith("JR") || FORMER_TRUNK_LINE_PATTERN.test(name)) {
    return LINE_SPEEDS.main;
  }
  return LINE_SPEEDS.local;
}

// 路線の駅の並びを、線路がひと続きになる区間へ分ける(支線は分岐駅から始まる区間になる)
// 返り値: [[駅名, ...], ...]
export function splitLineIntoSections(line) {
  const fix = LINE_SHAPE_FIXES[line.name] ?? {};
  const branches = fix.branches ?? {};
  const sections = [[]];
  for (const name of line.stations) {
    if (Object.hasOwn(branches, name)) {
      sections.push(branches[name] === null ? [] : [branches[name]]);
    }
    sections.at(-1).push(name);
  }
  if (LOOP_LINES.has(line.name)) sections[0].push(line.stations[0]);
  for (const link of fix.links ?? []) sections.push([...link]);
  return sections.filter((section) => section.length >= 2);
}

// 優等列車の停車駅とみなすか(主要駅、または乗換駅)
function isExpressStop(station) {
  return station.isMajor === true || (station.lines?.length ?? 0) >= EXPRESS_STOP_MIN_LINES;
}

// 頂点(駅 × 路線)と辺を貯める入れ物を作る
function createNetworkBuilder(stationCount) {
  /** @type {Array<Array<[number, number, number]>>} */
  const adjacency = [];
  /** @type {number[]} */
  const nodeStation = [];
  /** @type {string[]} */
  const nodeLine = [];
  /** @type {number[][]} */
  const stationNodes = Array.from({ length: stationCount }, () => []);

  // 駅と路線の組の頂点を返す(無ければ作る)
  const nodeFor = (stationIndex, lineName) => {
    const existing = stationNodes[stationIndex].find((node) => nodeLine[node] === lineName);
    if (existing !== undefined) return existing;
    const node = nodeStation.length;
    nodeStation.push(stationIndex);
    nodeLine.push(lineName);
    adjacency.push([]);
    stationNodes[stationIndex].push(node);
    return node;
  };
  // 両方向の辺を足す
  const connect = (a, b, meters, minutes) => {
    adjacency[a].push([b, meters, minutes]);
    adjacency[b].push([a, meters, minutes]);
  };
  return { adjacency, nodeStation, nodeLine, stationNodes, nodeFor, connect };
}

// 1区間分の隣どうしの辺(各停)を足す
function addLocalEdges(builder, stations, lineName, section, speeds) {
  for (let i = 1; i < section.length; i++) {
    const meters = distanceBetween(stations[section[i - 1]], stations[section[i]]);
    const minutes = minutesAtSpeed(meters * TRACK_DETOUR_FACTOR, speeds.speedKmh) + speeds.perHopMin;
    builder.connect(
      builder.nodeFor(section[i - 1], lineName),
      builder.nodeFor(section[i], lineName),
      meters,
      minutes
    );
  }
}

// 1区間の停車駅どうしを結ぶ優等列車の辺を足す.
// 1回の乗車を1本の辺で表すので、途中の停車駅を経由しない組み合わせもすべて結ぶ.
function addExpressEdges(builder, stations, lineName, section, service) {
  // 運賃の概算に使う距離は、直線ではなく線路に沿って足し上げる
  const alongMeters = [0];
  for (let i = 1; i < section.length; i++) {
    alongMeters.push(alongMeters[i - 1] + distanceBetween(stations[section[i - 1]], stations[section[i]]));
  }
  const stops = section.map((_, position) => position).filter((position) => isExpressStop(stations[section[position]]));
  for (let i = 0; i < stops.length; i++) {
    for (let j = i + 1; j < stops.length; j++) {
      const from = section[stops[i]];
      const to = section[stops[j]];
      const straightMeters = distanceBetween(stations[from], stations[to]);
      if (straightMeters < service.minSpanM) continue;
      builder.connect(
        builder.nodeFor(from, lineName),
        builder.nodeFor(to, lineName),
        alongMeters[stops[j]] - alongMeters[stops[i]],
        service.boardingMin + minutesAtSpeed(straightMeters * EXPRESS_DETOUR_FACTOR, service.speedKmh)
      );
    }
  }
}

// 直通運転の境目を引くためのキー(路線の順序によらない)
function throughServiceKey(lineA, lineB, stationName) {
  return [...[lineA, lineB].sort(), stationName].join("\n");
}

// 路線名から区間や愛称のカッコを除く(「JR東海道本線(東京～熱海)」→「JR東海道本線」)
function baseLineName(name) {
  return name.split("(")[0];
}

// 同じ駅の別路線へ移る辺を足す
function addTransferEdges(builder, stations, terminalsByLine) {
  const throughKeys = new Set(THROUGH_SERVICES.map(([a, b, station]) => throughServiceKey(a, b, station)));
  const isThrough = (lineA, lineB, stationIndex) => {
    if (throughKeys.has(throughServiceKey(lineA, lineB, stations[stationIndex].name))) return true;
    return (
      baseLineName(lineA) === baseLineName(lineB) &&
      terminalsByLine.get(lineA).has(stationIndex) &&
      terminalsByLine.get(lineB).has(stationIndex)
    );
  };
  builder.stationNodes.forEach((nodes, stationIndex) => {
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const through = isThrough(builder.nodeLine[nodes[i]], builder.nodeLine[nodes[j]], stationIndex);
        builder.connect(nodes[i], nodes[j], 0, through ? THROUGH_SERVICE_MIN : TRANSFER_MIN);
      }
    }
  });
}

// 2駅が同じ路線に乗り入れているか
function sharesLine(builder, a, b) {
  const lines = new Set(builder.stationNodes[a].map((node) => builder.nodeLine[node]));
  return builder.stationNodes[b].some((node) => lines.has(builder.nodeLine[node]));
}

// 駅名は違うが歩いて乗り換えられる駅どうしを結ぶ(梅田の各駅、浜松町と大門など)
// 返り値: walkLinks[駅index] = [[歩いて行ける駅index, 徒歩の時間分], ...]
//   出発駅・到着駅の前後では乗換が起きないので、呼び出し側が徒歩の時間だけを足すのに使う.
function addWalkEdges(builder, stations) {
  /** @type {Array<Array<[number, number]>>} */
  const walkLinks = Array.from({ length: stations.length }, () => []);
  const order = stations
    .map((_, index) => index)
    .filter((index) => builder.stationNodes[index].length > 0)
    .sort((a, b) => stations[a].lat - stations[b].lat);
  const latitudeSpan = WALK_TRANSFER_MAX_M / METERS_PER_LATITUDE_DEGREE;
  for (let i = 0; i < order.length; i++) {
    for (let j = i + 1; j < order.length; j++) {
      const a = order[i];
      const b = order[j];
      if (stations[b].lat - stations[a].lat > latitudeSpan) break;
      const meters = distanceBetween(stations[a], stations[b]);
      if (meters > WALK_TRANSFER_MAX_M || sharesLine(builder, a, b)) continue;
      const walkMinutes = (meters * WALK_DETOUR_FACTOR) / WALK_METERS_PER_MIN;
      walkLinks[a].push([b, walkMinutes]);
      walkLinks[b].push([a, walkMinutes]);
      // 歩く区間に運賃はかからないので、距離は 0 とする
      for (const nodeA of builder.stationNodes[a]) {
        for (const nodeB of builder.stationNodes[b]) {
          builder.connect(nodeA, nodeB, 0, TRANSFER_MIN + walkMinutes);
        }
      }
    }
  }
  return walkLinks;
}

// 使える路線の無い駅(新幹線だけの駅)を、最寄りの駅へつなぐ
function addConnectorEdges(builder, stations) {
  const connected = stations.map((_, index) => index).filter((index) => builder.stationNodes[index].length > 0);
  stations.forEach((station, index) => {
    if (builder.stationNodes[index].length > 0) return;
    let nearest = -1;
    let nearestMeters = CONNECTOR_MAX_M;
    for (const other of connected) {
      const meters = distanceBetween(station, stations[other]);
      if (meters <= nearestMeters) {
        nearest = other;
        nearestMeters = meters;
      }
    }
    if (nearest < 0) return;
    const node = builder.nodeFor(index, "");
    const minutes = TRANSFER_MIN + minutesAtSpeed(nearestMeters * WALK_DETOUR_FACTOR, CONNECTOR_SPEED_KMH);
    for (const target of builder.stationNodes[nearest]) builder.connect(node, target, nearestMeters, minutes);
  });
}

// 路線ベースのネットワークを作る
// stations: [{ name, lat, lng, lines, isMajor }]
// railLines: [{ name, stations: [駅名, ...] }](data/rail-lines.json)
// 返り値: { adjacency, nodeStation, nodeLine, stationNodes, walkLinks }
//   adjacency[頂点] = [[隣の頂点, 距離m, 所要時間分], ...]
//   nodeStation[頂点] = 駅index、nodeLine[頂点] = 路線名、stationNodes[駅index] = [頂点, ...]
//   walkLinks[駅index] = [[歩いて行ける駅index, 徒歩の時間分], ...]
export function buildRailNetwork(stations, railLines) {
  const indexByName = new Map(stations.map((station, index) => [station.name, index]));
  const builder = createNetworkBuilder(stations.length);
  /** @type {Map<string, Set<number>>} */
  const terminalsByLine = new Map();

  for (const line of railLines) {
    if (!line?.name || !Array.isArray(line.stations) || SURCHARGE_LINE_PATTERN.test(line.name)) continue;
    // 駅マスタに無い駅は飛ばして、前後の駅をつなぐ
    const sections = splitLineIntoSections(line).map((section) =>
      section.map((name) => indexByName.get(name)).filter((index) => index !== undefined)
    );
    const stationIndexes = [...new Set(sections.flat())];
    const isSpecialRapid = SPECIAL_RAPID_LINES.has(line.name);
    const isExpressLine = isSpecialRapid || hasExpressService(line.name, stationIndexes, stations);
    const speeds = speedsForLine(line.name, isExpressLine);
    for (const section of sections) {
      addLocalEdges(builder, stations, line.name, section, speeds);
      if (isExpressLine) {
        const service = isSpecialRapid ? SPECIAL_RAPID_SERVICE : EXPRESS_SERVICE;
        addExpressEdges(builder, stations, line.name, section, service);
      }
    }
    const mainSection = sections[0] ?? [];
    terminalsByLine.set(line.name, new Set([mainSection[0], sections.at(-1)?.at(-1), mainSection.at(-1)]));
  }

  addTransferEdges(builder, stations, terminalsByLine);
  const walkLinks = addWalkEdges(builder, stations);
  addConnectorEdges(builder, stations);
  const { adjacency, nodeStation, nodeLine, stationNodes } = builder;
  return { adjacency, nodeStation, nodeLine, stationNodes, walkLinks };
}
