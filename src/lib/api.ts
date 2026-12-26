/**
 * 自APIを叩く薄いラッパー。
 * サーバーが返す ApiError を拾って、そのままの文言で例外にする
 * （利用者へ見せるメッセージはサーバー側で決めている）。
 */

import type {
  ApiError,
  CenterRequest,
  CenterResult,
  Station,
  TrainInformation,
} from "@/types/ekihub";

/**
 * 検索の待ち時間の上限。経路APIを使わない構成（本番）では1秒もかからない。
 *
 * 経路API（OTP）を使う構成では、候補と最寄駅の組ごとに順番に問い合わせる。
 * OTP が応答しないと「8候補 × 駅数 × ROUTING_TIMEOUT_MS」まで延び、概算への
 * 切り替えより先にこの上限へ達する。OTP を常用するときは、この値を延ばすか
 * サーバー側で精緻化全体の時間を区切ること。
 */
export const CENTER_TIMEOUT_MS = 30_000;

/** 駅一覧の待ち時間の上限。約1.3MBあるので、遅い回線でも受け取れる長さにする */
export const STATIONS_TIMEOUT_MS = 60_000;

/** 運行情報の待ち時間の上限。サーバー側の上限（8秒）より長くする */
export const TRAIN_INFORMATION_TIMEOUT_MS = 15_000;

/** 短縮リンクの作成を待つ時間の上限 */
export const SHARE_LINK_TIMEOUT_MS = 15_000;

/**
 * 失敗の種類。画面に出す文言を選ぶために使う。
 * - server: サーバーが理由を返した（その文言をそのまま見せられる）
 * - network: つながらなかった（オフラインなど）
 * - timeout: 待ち時間の上限を超えた
 * - badResponse: 理由の分からない失敗（HTMLのエラーページ・壊れたJSONなど）
 */
export type ApiFailureKind = "server" | "network" | "timeout" | "badResponse";

/** API の呼び出しに失敗したことを表す */
export class ApiRequestError extends Error {
  /** HTTPステータス。応答を受け取れなかったときは 0 */
  readonly status: number;
  readonly kind: ApiFailureKind;
  readonly code: string | undefined;
  /** 未登録だった駅名（/api/center のみ） */
  readonly unknown: string[] | undefined;

  constructor(
    message: string,
    status: number,
    detail?: Partial<ApiError>,
    kind: ApiFailureKind = detail?.error ? "server" : "badResponse"
  ) {
    super(message);
    this.name = "ApiRequestError";
    this.status = status;
    this.kind = kind;
    this.code = detail?.code;
    this.unknown = detail?.unknown;
  }
}

/** 本文を JSON のオブジェクトとして読む。HTMLや壊れたJSONなら null を返す */
function parseJsonObject(body: string): object | null {
  try {
    const payload: unknown = JSON.parse(body);
    return typeof payload === "object" ? payload : null;
  } catch {
    return null;
  }
}

/** レスポンスを JSON として読み、失敗時は ApiRequestError にして投げる */
async function parseResponse<T>(response: Response): Promise<T> {
  // 本文の受信中に切れた場合は、JSONの誤りと区別するため呼び出し元へ投げる
  const payload = parseJsonObject(await response.text());

  if (!response.ok) {
    const detail = (payload ?? {}) as Partial<ApiError>;
    throw new ApiRequestError(
      detail.error ?? `APIがエラーを返しました（${response.status}）`,
      response.status,
      detail
    );
  }
  if (!payload) {
    throw new ApiRequestError("APIの応答がJSONではありません", response.status);
  }

  return payload as T;
}

/**
 * 待ち時間の上限つきで API を呼び、JSON を受け取る。
 * 上限は本文を読み終えるまで効かせる。呼び出し元が中止したときは、
 * 失敗ではないのでそのままの例外を投げる。
 */
async function requestJson<T>(
  url: string,
  timeoutMs: number,
  init: RequestInit = {},
  signal?: AbortSignal
): Promise<T> {
  const controller = new AbortController();
  let isTimedOut = false;
  const timer = setTimeout(() => {
    isTimedOut = true;
    controller.abort();
  }, timeoutMs);
  const forwardAbort = () => controller.abort(signal?.reason);
  if (signal?.aborted) forwardAbort();
  signal?.addEventListener("abort", forwardAbort, { once: true });

  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    return await parseResponse<T>(response);
  } catch (error) {
    if (error instanceof ApiRequestError || signal?.aborted) throw error;
    throw isTimedOut
      ? new ApiRequestError("APIの応答が時間内にありませんでした", 0, undefined, "timeout")
      : new ApiRequestError("APIに接続できませんでした", 0, undefined, "network");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", forwardAbort);
  }
}

/** 駅マスタを取得する */
export async function fetchStations(signal?: AbortSignal): Promise<Station[]> {
  const data = await requestJson<{ count: number; stations: Station[] }>(
    "/api/stations",
    STATIONS_TIMEOUT_MS,
    {},
    signal
  );
  if (!Array.isArray(data.stations)) {
    throw new ApiRequestError("駅一覧の形式が正しくありません", 200);
  }
  return data.stations;
}

/** 検索APIの初回読み込みとグラフ構築を、入力中に済ませる。 */
export async function prepareCenterSearch(signal?: AbortSignal): Promise<boolean> {
  const response = await fetch("/api/center", { method: "GET", cache: "no-store", signal });
  if (!response.ok) throw new Error("検索の先行準備に失敗しました。");
  return true;
}

/** 中心駅を算出する */
export async function fetchCenterStation(
  request: CenterRequest,
  signal?: AbortSignal
): Promise<CenterResult> {
  return requestJson<CenterResult>(
    "/api/center",
    CENTER_TIMEOUT_MS,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
    },
    signal
  );
}

/** 検索条件をサーバーに保存し、短縮リンクのIDを受け取る */
export async function createShareLink(query: string): Promise<string> {
  const { id } = await requestJson<{ id?: unknown }>(
    "/api/share",
    SHARE_LINK_TIMEOUT_MS,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query }),
    }
  );
  if (typeof id !== "string") {
    throw new ApiRequestError("短縮リンクの形式が正しくありません", 201);
  }
  return id;
}

/** 最新の運行情報を取得する */
export async function fetchTrainInformation(
  signal?: AbortSignal
): Promise<TrainInformation> {
  return requestJson<TrainInformation>(
    "/api/train-information",
    TRAIN_INFORMATION_TIMEOUT_MS,
    {},
    signal
  );
}
