"use client";

import { useCallback, useState } from "react";

import { createShareLink } from "@/lib/api";
import { shareLinkPath } from "@/lib/shareLink";

type State = { query: string } & (
  | { status: "creating" | "failed" }
  | { status: "ready"; url: string }
);

/**
 * 共有する条件の短縮リンク。利用者が作ったときだけ保存する。
 * 作った後に条件や駅が変わったら、古いリンクは使わない。
 */
export function useShortLink(query: string) {
  const [state, setState] = useState<State | null>(null);
  const current = state?.query === query ? state : null;

  const create = useCallback(async () => {
    setState({ query, status: "creating" });
    let next: State;
    try {
      const id = await createShareLink(query);
      next = {
        query,
        status: "ready",
        url: window.location.origin + shareLinkPath(id),
      };
    } catch (error) {
      console.error("短縮リンクの作成に失敗しました", error);
      next = { query, status: "failed" };
    }
    // 待っている間に別の駅のリンクを作り始めていたら、そちらを優先する
    setState((latest) => (latest?.query === query ? next : latest));
  }, [query]);

  return {
    status: current?.status ?? "idle",
    url: current?.status === "ready" ? current.url : null,
    create,
  };
}
