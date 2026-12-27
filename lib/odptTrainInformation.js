const ODPT_API_BASE = "https://api.odpt.org/api/v4";
const DEFAULT_REFRESH_SECONDS = 60;
const MIN_REFRESH_SECONDS = 15;
const MAX_REFRESH_SECONDS = 300;

function pickJapanese(value, fallback = "") {
  if (typeof value === "string") return value.trim();
  if (!value || typeof value !== "object") return fallback;
  return String(value.ja || value.en || Object.values(value).find(Boolean) || fallback).trim();
}

function referenceTail(value) {
  if (typeof value !== "string") return "";
  const afterColon = value.includes(":") ? value.split(":").pop() : value;
  return afterColon.split(".").pop() || afterColon;
}

function safeDate(value) {
  if (!value) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

function clampRefreshSeconds(value) {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) return DEFAULT_REFRESH_SECONDS;
  return Math.min(MAX_REFRESH_SECONDS, Math.max(MIN_REFRESH_SECONDS, Math.round(seconds)));
}

// 「遅延や運休はありません」のように、問題が無い・解消したと伝える言い回し
const TROUBLE = "(?:遅延|遅れ|運休|(?:運転)?見合わせ|異常|支障|影響|乱れ)";
const NO_TROUBLE_PATTERN = new RegExp(
  `${TROUBLE}(?:(?:や|・|、|及び|および|または)${TROUBLE})*(?:など|等)?(?:は|が|も)?、?` +
    "(?:ありません|ございません|発生していません|発生しておりません|ない|なし|無し|解消)" +
    "|\\bno delays?\\b",
  "g"
);
// 運行に問題があることを示す言葉
const ALERT_PATTERN =
  /遅延|遅れ|運休|見合わせ|見合せ|乱れ|取りやめ|(?:運転|運行|直通).{0,4}中止|折り?返し運転|徐行|減便|\bdelay|\bsuspend|\bcancel/;
// 「平常運転ではありません」「通常より」のように、平常であることを打ち消す言い回し
const NOT_NORMAL_PATTERN =
  /(?:平常|通常|正常)[^。、]*(?:ません|ない)|(?:平常|通常)(?:時)?(?:より|と異な)|\bnot (?:\w+ )?(?:normal|on.time)/;
const NORMAL_PATTERN = /平常|通常|正常|\bnormal|\bon.time/;
const SERVICE_ENDED_PATTERNS = [
  /本日.*(?:運転|運行).*終了/,
  /(?:最終列車|最終電車|終電).*(?:終了|発車|到着)/,
  /営業運転.*終了/
];

/**
 * 運行情報の文章から状態を判定する.
 * 遅れているのに「平常」と見せるのが最も困るため、問題を示す言葉を先に調べ、
 * どれにも当てはまらない文章も alert（本文を表示する）にする.
 */
function classifyServiceState(status, text) {
  const combined = `${status} ${text}`.toLowerCase();
  const remaining = combined.replace(NO_TROUBLE_PATTERN, "");
  if (ALERT_PATTERN.test(remaining) || NOT_NORMAL_PATTERN.test(remaining)) return "alert";
  if (NORMAL_PATTERN.test(remaining) || remaining !== combined) return "normal";
  if (SERVICE_ENDED_PATTERNS.some((pattern) => pattern.test(combined))) return "ended";
  return "alert";
}

export function buildRailwayTitleMap(rawRailways) {
  const titles = new Map();
  if (!Array.isArray(rawRailways)) return titles;

  rawRailways.forEach((item) => {
    const title = pickJapanese(item?.["odpt:railwayTitle"], item?.["dc:title"]);
    const keys = [item?.["@id"], item?.["owl:sameAs"]].filter(Boolean);
    keys.forEach((key) => {
      if (title) titles.set(String(key), title);
    });
  });
  return titles;
}

export function normalizeTrainInformation(rawItems, railwayTitles = new Map(), now = new Date()) {
  if (!Array.isArray(rawItems)) return [];
  const nowMs = now.getTime();

  return rawItems
    .map((item) => {
      const validUntil = safeDate(item?.["dct:valid"]);
      if (validUntil && Date.parse(validUntil) < nowMs) return null;

      const railwayRef = String(item?.["odpt:railway"] || "");
      const status = pickJapanese(item?.["odpt:trainInformationStatus"]);
      const text = pickJapanese(item?.["odpt:trainInformationText"]);
      const serviceState = classifyServiceState(status, text);
      const railway =
        railwayTitles.get(railwayRef) ||
        pickJapanese(item?.["odpt:railwayTitle"]) ||
        referenceTail(railwayRef) ||
        "路線名未提供";
      const updatedAt = safeDate(item?.["dc:date"] || item?.["odpt:timeOfOrigin"]);
      const refreshAfterSeconds = clampRefreshSeconds(item?.["odpt:frequency"]);

      return {
        id: String(item?.["@id"] || `${railwayRef}:${updatedAt || text}`),
        railway,
        railwayRef,
        status:
          status ||
          (serviceState === "normal"
            ? "平常運転"
            : serviceState === "ended"
              ? "本日の運行終了"
              : "運行情報あり"),
        text: text || status || "運行情報の本文は提供されていません。",
        updatedAt,
        validUntil,
        refreshAfterSeconds,
        serviceState,
        isNormal: serviceState === "normal",
        isServiceEnded: serviceState === "ended"
      };
    })
    .filter(Boolean)
    .sort((a, b) => {
      const stateOrder = { alert: 0, normal: 1, ended: 2 };
      if (a.serviceState !== b.serviceState) {
        return stateOrder[a.serviceState] - stateOrder[b.serviceState];
      }
      return a.railway.localeCompare(b.railway, "ja");
    });
}

function buildOdptUrl(resource, token) {
  const url = new URL(`${ODPT_API_BASE}/${resource}`);
  url.searchParams.set("acl:consumerKey", token);
  return url;
}

async function fetchJson(url, fetchImpl, timeoutMs) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      headers: { Accept: "application/json" },
      signal: controller.signal
    });
    if (!response.ok) {
      throw new Error(`ODPT応答エラー: ${response.status}`);
    }
    const json = await response.json();
    if (!Array.isArray(json)) {
      throw new Error("ODPT応答の形式が不正です");
    }
    return json;
  } finally {
    clearTimeout(timeout);
  }
}

export function createOdptTrainInformationClient({
  token,
  fetchImpl = globalThis.fetch,
  timeoutMs = 8000,
  now = () => new Date()
}) {
  const normalizedToken = typeof token === "string" ? token.trim() : "";
  let railwayTitleCache = null;
  let railwayTitleExpiresAt = 0;
  let informationCache = null;
  let informationExpiresAt = 0;
  // 取得中の Promise. 同時に来た要求で使い回し、ODPT への問い合わせを1回にまとめる
  let inFlight = null;

  async function getRailwayTitles() {
    const currentMs = now().getTime();
    if (railwayTitleCache && currentMs < railwayTitleExpiresAt) return railwayTitleCache;

    const rawRailways = await fetchJson(
      buildOdptUrl("odpt:Railway", normalizedToken),
      fetchImpl,
      timeoutMs
    );
    railwayTitleCache = buildRailwayTitleMap(rawRailways);
    railwayTitleExpiresAt = currentMs + 24 * 60 * 60 * 1000;
    return railwayTitleCache;
  }

  async function getTrainInformation() {
    if (!normalizedToken) {
      const error = new Error("ODPTアクセストークンが設定されていません");
      error.code = "ODPT_NOT_CONFIGURED";
      throw error;
    }
    if (typeof fetchImpl !== "function") {
      throw new Error("fetch APIを利用できません");
    }

    const current = now();
    if (informationCache && current.getTime() < informationExpiresAt) {
      return informationCache;
    }
    inFlight ??= refreshInformation(current).finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  async function refreshInformation(current) {
    const [rawInformation, railwayTitles] = await Promise.all([
      fetchJson(buildOdptUrl("odpt:TrainInformation", normalizedToken), fetchImpl, timeoutMs),
      getRailwayTitles().catch((error) => {
        console.warn("ODPT路線名の取得に失敗したため識別子で表示します:", error.message);
        return new Map();
      })
    ]);
    const items = normalizeTrainInformation(rawInformation, railwayTitles, current);
    const refreshAfterSeconds =
      items.length > 0
        ? Math.min(...items.map((item) => item.refreshAfterSeconds))
        : DEFAULT_REFRESH_SECONDS;
    const updatedAt = items
      .map((item) => item.updatedAt)
      .filter(Boolean)
      .sort()
      .pop() || current.toISOString();

    informationCache = {
      items,
      updatedAt,
      refreshAfterSeconds,
      fetchedAt: current.toISOString()
    };
    informationExpiresAt = current.getTime() + refreshAfterSeconds * 1000;
    return informationCache;
  }

  return { getTrainInformation };
}
