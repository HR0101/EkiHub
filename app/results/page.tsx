import type { Metadata } from "next";
import { headers } from "next/headers";

import { HomeView } from "@/components/HomeView";
import { Footer } from "@/components/PageChrome";
import {
  buildResultsMetadata,
  loadSharePreview,
} from "@/server/sharePreview";
import "../home.css";

interface Props {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** 共有リンクのプレビューに、候補駅と平均所要時間を出す */
export async function generateMetadata({
  searchParams,
}: Props): Promise<Metadata> {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    // 同じ名前が重なったときは、画面側の URLSearchParams.get と同じく先頭を使う
    const first = Array.isArray(value) ? value[0] : value;
    if (first !== undefined) query.set(key, first);
  }
  return buildResultsMetadata(await loadSharePreview(query.toString(), await headers()));
}

export default function ResultsPage() {
  return (
    <>
      <div className="aurora" aria-hidden="true" />
      <main className="app home-app">
        <HomeView page="results" />
        <Footer />
      </main>
    </>
  );
}
