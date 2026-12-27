import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

import { shareLinkRepository } from "@/server/shareLinkRepository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
  alternates: { canonical: null },
};

interface Props {
  params: Promise<{ id: string }>;
}

/** 短縮リンクを、元の条件の結果画面へ転送する */
export default async function ShortLinkPage({ params }: Props) {
  const query = shareLinkRepository().find((await params).id);
  if (!query) notFound();
  redirect(`/results?${query}`);
}
