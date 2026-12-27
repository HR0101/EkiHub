"use client";

import QRCode from "qrcode";
import { useCallback, useEffect, useMemo, useState } from "react";

import { useCopyToClipboard } from "@/hooks/useCopyToClipboard";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useShortLink } from "@/hooks/useShortLink";
import { SHARE_LINK_DAYS } from "@/lib/shareLink";
import { buildShareQuery } from "@/lib/shareUrl";
import { buildSummaryText } from "@/lib/summary";
import { useTranslation } from "@/i18n/LocaleProvider";
import { useEkiHubStore } from "@/stores/useEkiHubStore";
import type { RankingEntry } from "@/types/ekihub";

interface Props {
  station: RankingEntry;
}

/** QRコードの一辺（px） */
const QR_SIZE = 180;

/** 利用者が共有シートを閉じた・すでに開いている場合の例外名。失敗として扱わない */
const IGNORED_SHARE_ERRORS = ["AbortError", "InvalidStateError"];

/** 知らせる必要のない共有の中断か */
function isIgnoredShareError(error: unknown): boolean {
  // DOMException は環境によって Error を継承しないため、名前だけで見分ける
  const name = (error as { name?: unknown } | null)?.name;
  return typeof name === "string" && IGNORED_SHARE_ERRORS.includes(name);
}

/** 結果カード下のアクション列。共有・コピー・印刷をまとめる */
export function ResultActions({ station }: Props) {
  const { t } = useTranslation();
  const rows = useEkiHubStore((state) => state.rows);
  const resultQuery = useEkiHubStore((state) => state.resultQuery);
  const mode = useEkiHubStore((state) => state.mode);
  const fairnessWeight = useEkiHubStore((state) => state.fairnessWeight);
  const fareWeight = useEkiHubStore((state) => state.fareWeight);

  const urlCopy = useCopyToClipboard();
  const summaryCopy = useCopyToClipboard();
  const [isQrOpen, setIsQrOpen] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [canWebShare, setCanWebShare] = useState(false);
  const [hasShareFailed, setHasShareFailed] = useState(false);
  const isMobile = useIsMobile();
  // スマホでは、LINEなどへそのまま送れる共有シートを主な操作にする
  const isSharePrimary = isMobile && canWebShare;

  // navigator.share はサーバーで参照できないため、マウント後に判定する
  useEffect(() => {
    // navigator はサーバーに無いので、判定はマウント後にしかできない
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCanWebShare(typeof navigator.share === "function");
  }, []);

  const shareQuery = useMemo((): string => {
    const conditions =
      resultQuery ??
      buildShareQuery({
        origins: rows
          .filter((row) => row.name.trim().length > 0)
          .map((row) => ({ name: row.name.trim(), people: row.people })),
        mode,
        fairnessWeight,
        fareWeight,
      });
    return `${conditions}&station=${encodeURIComponent(station.name)}`;
  }, [resultQuery, station.name, rows, mode, fairnessWeight, fareWeight]);

  const shortLink = useShortLink(shareQuery);

  // 短縮リンクを作ってあれば、コピー・共有・QRのすべてでそれを使う
  const currentShareUrl = useCallback(
    (): string =>
      shortLink.url ?? `${window.location.origin}/results?${shareQuery}`,
    [shortLink.url, shareQuery],
  );

  // QRは開いた時にだけ作る（閉じている間は生成コストを払わない）
  useEffect(() => {
    if (!isQrOpen) return;
    let cancelled = false;
    QRCode.toDataURL(currentShareUrl(), { width: QR_SIZE, margin: 1 })
      .then((dataUrl) => {
        if (!cancelled) setQrDataUrl(dataUrl);
      })
      .catch((error: unknown) => {
        console.error("QRコードの生成に失敗しました", error);
        if (!cancelled) setQrDataUrl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [isQrOpen, currentShareUrl]);

  async function handleWebShare() {
    setHasShareFailed(false);
    try {
      await navigator.share({
        title: t("actions.shareTitle"),
        text: t("actions.shareText", {
          name: station.name,
          minutes: station.averageMinutes,
        }),
        url: currentShareUrl(),
      });
    } catch (error) {
      if (isIgnoredShareError(error)) return;
      console.error("共有に失敗しました", error);
      setHasShareFailed(true);
    }
  }

  const shareButton = canWebShare && (
    <button
      type="button"
      className={`tool-btn ${isSharePrimary ? "result-actions__primary" : ""}`}
      onClick={() => void handleWebShare()}
    >
      {t("actions.share")}
    </button>
  );

  return (
    <div className="hero-actions result-actions">
      {isSharePrimary && shareButton}

      <button
        type="button"
        className={`tool-btn ${isSharePrimary ? "" : "result-actions__primary"}`}
        onClick={() => void urlCopy.copy(currentShareUrl())}
      >
        {t(
          urlCopy.status === "copied"
            ? "actions.copied"
            : urlCopy.status === "failed"
              ? "actions.copyFailed"
              : "actions.copyUrl",
        )}
      </button>

      {!isSharePrimary && shareButton}

      <details className="disclosure result-actions__more">
        <summary>{t("actions.more")}</summary>
        <div className="result-actions__secondary">
          <button
            type="button"
            className="tool-btn"
            aria-expanded={isQrOpen}
            onClick={() => setIsQrOpen((current) => !current)}
          >
            {t("actions.qr")}
          </button>

          <button
            type="button"
            className="tool-btn"
            disabled={shortLink.status === "creating"}
            aria-describedby="short-link-note"
            onClick={() => void shortLink.create()}
          >
            {t(
              shortLink.status === "creating"
                ? "actions.shortLinkCreating"
                : "actions.shortLink",
            )}
          </button>

          <button
            type="button"
            className="tool-btn"
            onClick={() => void summaryCopy.copy(buildSummaryText(station))}
          >
            {t(
              summaryCopy.status === "copied"
                ? "actions.copied"
                : summaryCopy.status === "failed"
                  ? "actions.copyFailed"
                  : "actions.copySummary",
            )}
          </button>

          <button type="button" className="tool-btn" onClick={() => window.print()}>
            {t("actions.print")}
          </button>

          <p id="short-link-note" className="result-actions__note">
            {t("actions.shortLinkNote", { days: SHARE_LINK_DAYS })}
          </p>
          <div className="result-actions__short-link" role="status">
            {shortLink.url && (
              <p>
                {t("actions.shortLinkReady")}
                <br />
                <strong>{shortLink.url}</strong>
              </p>
            )}
            {shortLink.status === "failed" && (
              <p className="result-actions__error">
                {t("actions.shortLinkFailed")}
              </p>
            )}
          </div>

          {isQrOpen && (
            <div className="qr-panel">
              {qrDataUrl ? (
                // next/image は data URL を最適化できないため通常の img を使う
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={qrDataUrl}
                  alt={t("actions.qrAlt")}
                  width={QR_SIZE}
                  height={QR_SIZE}
                />
              ) : (
                <p className="qr-panel__note">{t("actions.qrPreparing")}</p>
              )}
              <p className="qr-panel__note">{t("actions.qrNote")}</p>
            </div>
          )}
        </div>
      </details>

      {hasShareFailed && (
        <p className="result-actions__error" role="alert">
          {t("actions.shareFailed")}
        </p>
      )}
    </div>
  );
}
