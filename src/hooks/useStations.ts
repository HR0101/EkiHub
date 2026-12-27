"use client";

import { useMutation, useQuery } from "@tanstack/react-query";

import {
  ApiRequestError,
  fetchCenterStation,
  fetchStations,
  prepareCenterSearch,
} from "@/lib/api";
import type { CenterRequest, CenterResult, Station } from "@/types/ekihub";

/** 駅一覧の自動の取り直しは1回まで。時間切れのときは待たせすぎるので行わない */
const STATIONS_MAX_RETRIES = 1;

function shouldRetryStations(failureCount: number, error: Error): boolean {
  if (error instanceof ApiRequestError && error.kind === "timeout") return false;
  return failureCount < STATIONS_MAX_RETRIES;
}

/** 駅マスタ。約8,000件あるので1度取ったら使い回す */
export function useStations() {
  const stations = useQuery<Station[]>({
    queryKey: ["stations"],
    queryFn: ({ signal }) => fetchStations(signal),
    retry: shouldRetryStations,
    // 既定ではオフライン中に取得を保留し、失敗も成功もしない状態が続く。
    // すぐ失敗させて理由と再試行を見せ、回線が戻ったら自動で取り直す。
    networkMode: "always",
    refetchOnReconnect: true,
  });
  // 入力候補の取得は妨げない。複数の画面・再マウントでも同じ準備を共有する。
  // 失敗しても通常の検索には影響させず、入力のたびのリトライもしない。
  useQuery({
    queryKey: ["center-search-preparation"],
    queryFn: ({ signal }) => prepareCenterSearch(signal),
    enabled: stations.isSuccess,
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
    retryOnMount: false,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  return stations;
}

/**
 * 中心駅の算出。
 * 条件を変えるたびに投げ直すので、キャッシュではなく mutation で扱う。
 */
export function useCenterStation(options?: {
  onSuccess?: (result: CenterResult, request: CenterRequest) => void;
}) {
  return useMutation<CenterResult, Error, CenterRequest>({
    mutationFn: (request) => fetchCenterStation(request),
    // 既定ではオフライン中に保留され「検索中…」のまま止まるため、すぐ失敗させる
    networkMode: "always",
    onSuccess: options?.onSuccess,
  });
}
