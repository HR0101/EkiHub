import { describe, expect, it } from "vitest";

import { generateMetadata } from "../app/results/page";
import { POST } from "../app/api/center/route";
import type { CenterResult } from "@/types/ekihub";

const conditions = {
  o: "西馬込,光が丘,船橋",
  people: "2,1,3",
  mode: "A",
  w: "60",
  fw: "0",
};

function metadataFor(params: Record<string, string | string[]>) {
  return generateMetadata({ searchParams: Promise.resolve(params) });
}

/** 画面が使う検索APIの結果 */
async function searchByApi(): Promise<CenterResult> {
  const response = await POST(
    new Request("http://localhost/api/center", {
      method: "POST",
      body: JSON.stringify({
        origins: conditions.o.split(","),
        peopleCounts: conditions.people.split(",").map(Number),
        mode: "A",
        weight: 0.6,
        fareWeight: 0,
      }),
    }),
  );
  return (await response.json()) as CenterResult;
}

describe("共有リンクのプレビュー", () => {
  it("画面と同じ候補駅・平均所要時間を出す", async () => {
    const { best } = await searchByApi();
    const metadata = await metadataFor(conditions);
    expect(metadata.openGraph?.title).toBe(`集合駅の候補: ${best.name}`);
    expect(metadata.openGraph?.description).toContain(
      `約${best.averageMinutes}分（推定）`,
    );
    expect(metadata.twitter?.title).toBe(metadata.openGraph?.title);
  });

  it("選んだ候補駅のリンクなら、その駅を出す", async () => {
    const { ranking } = await searchByApi();
    const picked = ranking[2]!;
    const metadata = await metadataFor({ ...conditions, station: picked.name });
    expect(metadata.openGraph?.title).toBe(`集合駅の候補: ${picked.name}`);
    expect(metadata.description).toContain(`約${picked.averageMinutes}分`);
  });

  it("各メンバーの最寄駅・人数・元のURLを含めない", async () => {
    const text = JSON.stringify(await metadataFor(conditions));
    for (const origin of conditions.o.split(",")) {
      expect(text).not.toContain(origin);
      expect(text).not.toContain(encodeURIComponent(origin));
    }
    expect(text).not.toContain("people");
    expect(text).not.toContain("/results");
  });

  it("候補に無い station は、書き換えとみなして出さない", async () => {
    const metadata = await metadataFor({
      ...conditions,
      station: '"><script>alert(1)</script>',
    });
    expect(JSON.stringify(metadata)).not.toContain("<script");
    expect(metadata.openGraph?.title).toMatch(/^集合駅の候補: /);
  });

  it.each([
    ["条件なし", {}],
    ["未登録の駅", { ...conditions, o: "架空の駅,新宿" }],
    ["駅が多すぎる", { ...conditions, o: Array(21).fill("新宿").join(",") }],
  ])("%s なら共通のプレビューのままにし、検索には載せない", async (_name, params) => {
    const metadata = await metadataFor(params as Record<string, string>);
    expect(metadata.openGraph).toBeUndefined();
    expect(metadata.title).toBeUndefined();
    expect(metadata.robots).toEqual({ index: false, follow: true });
    expect(metadata.alternates?.canonical).toBeNull();
  });
});
