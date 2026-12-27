"use client";

import Link from "next/link";
import { useLayoutEffect } from "react";

import { LocaleToggle } from "@/components/LocaleToggle";
import { useTranslation } from "@/i18n/LocaleProvider";
import { readDesignTheme } from "@/lib/designTheme";
import { SHARE_LINK_DAYS } from "@/lib/shareLink";

interface Props {
  /** 見つからなかったもの。link は期限切れなどの短縮リンク */
  reason?: "page" | "link";
}

export function NotFoundContent({ reason = "page" }: Props) {
  const { t } = useTranslation();

  // 動的なページの404は Next.js がブラウザ側で組み立てるため、layout の
  // 起動スクリプトが動かない。デザインが当たっていなければここで当てる
  useLayoutEffect(() => {
    readDesignTheme();
  }, []);

  return (
    <main className="app not-found-page">
      <div className="not-found-page__locale"><LocaleToggle /></div>
      <section className="not-found-card" aria-labelledby="not-found-title">
        <span className="not-found-card__code">404</span>
        <h1 id="not-found-title">{t(reason === "link" ? "notFound.linkTitle" : "notFound.title")}</h1>
        <p>
          {reason === "link"
            ? t("notFound.linkDescription", { days: SHARE_LINK_DAYS })
            : t("notFound.description")}
        </p>
        <div className="not-found-card__actions">
          <Link className="not-found-card__home" href="/">{t("nav.home")}</Link>
          <Link href="/howto">{t("nav.howto")}</Link>
        </div>
      </section>
    </main>
  );
}
