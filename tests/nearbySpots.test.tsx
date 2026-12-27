// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { NearbySpots } from "@/components/NearbySpots";
import { LocaleProvider } from "@/i18n/LocaleProvider";
import type { RankingEntry } from "@/types/ekihub";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function view(name: string) {
  return (
    <LocaleProvider>
      <NearbySpots station={{ name } as RankingEntry} />
    </LocaleProvider>
  );
}

/** リンク先の地図で検索する言葉 */
function queryOf(linkName: string) {
  const link = screen.getByRole("link", { name: linkName, hidden: true });
  return new URL(link.getAttribute("href")!).searchParams.get("query");
}

it("カテゴリから直接、選んだ駅の周辺を地図で開ける（通信はしない）", () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const { rerender } = render(view("渋谷"));
  expect(queryOf("カフェ")).toBe("渋谷駅 周辺 カフェ");
  expect(queryOf("Googleマップで探す")).toBe("渋谷駅 周辺");
  rerender(view("新宿"));
  expect(queryOf("カフェ")).toBe("新宿駅 周辺 カフェ");
  expect(fetch).not.toHaveBeenCalled();
});

it("同名駅の区別は、地図で通じる言葉の並びに直す", () => {
  render(view("日吉(神奈川)"));
  expect(queryOf("カフェ")).toBe("神奈川 日吉駅 周辺 カフェ");
});
