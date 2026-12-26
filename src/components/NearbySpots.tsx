"use client";

import { useTranslation } from "@/i18n/LocaleProvider";
import type { RankingEntry, SpotCategory } from "@/types/ekihub";

interface Props {
  station: RankingEntry;
}

/** 表示順（文言は辞書の spots.categories から引く） */
const CATEGORIES: SpotCategory[] = [
  "cafe",
  "restaurant",
  "fastfood",
  "izakaya",
  "karaoke",
  "convenience",
  "park",
];

const MAP_SEARCH_URL = "https://www.google.com/maps/search/?api=1&query=";

/** 同名駅を区別するための「日吉(神奈川)」の形 */
const QUALIFIED_NAME_PATTERN = /^(.+)\((.+)\)$/;

/**
 * 地図で探しやすい駅名にする。
 * 「日吉(神奈川)駅」という駅は無いので、「神奈川 日吉」に直す。
 */
function toSearchName(stationName: string): string {
  return stationName.replace(QUALIFIED_NAME_PATTERN, "$2 $1");
}

/** 集合駅の周辺で集まれる場所を探す */
export function NearbySpots({ station }: Props) {
  const { t } = useTranslation();

  function mapUrl(category: string): string {
    const query = t("spots.mapQuery", {
      station: toSearchName(station.name),
      category,
    }).trim();
    return MAP_SEARCH_URL + encodeURIComponent(query);
  }

  return (
    <details className="disclosure nearby-spots">
      <summary>
        <h3 className="fpanel__title">{t("spots.title")}</h3>
      </summary>
      <div className="nearby-spots__content">
        <p className="spot-note">
          {t("spots.mapHint", { station: station.name })}
        </p>
        <div className="spot-controls">
          {CATEGORIES.map((option) => (
            <a
              key={option}
              className="tool-btn"
              href={mapUrl(t(`spots.categories.${option}`))}
              target="_blank"
              rel="noopener noreferrer"
            >
              {t(`spots.categories.${option}`)}
            </a>
          ))}
        </div>

        <div className="spot-controls spot-controls--map">
          <a
            className="tool-btn"
            href={mapUrl("")}
            target="_blank"
            rel="noopener noreferrer"
          >
            {t("spots.openMap")}
          </a>
        </div>
      </div>
    </details>
  );
}
