"use client";

import { useState } from "react";

import { useTranslation } from "@/i18n/LocaleProvider";
import {
  BUFFER_OPTIONS,
  buildMeetingIcs,
  calculateDeparture,
  formatDeparture,
  parseMeetingTime,
} from "@/lib/departurePlan";
import { useEkiHubStore } from "@/stores/useEkiHubStore";
import type { RankingEntry } from "@/types/ekihub";

interface Props {
  station: RankingEntry;
}

const ICS_FILE_NAME = "ekihub-meeting.ics";

/** 文字列をファイルとして保存させる */
function downloadText(text: string, fileName: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  // 保存が始まる前に無効にしないよう、解放は後回しにする
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** 集合時刻から、各最寄駅を出発する時刻の目安を示す */
export function DeparturePlan({ station }: Props) {
  const { t } = useTranslation();
  const meetingTime = useEkiHubStore((state) => state.meetingTime);
  const bufferMinutes = useEkiHubStore((state) => state.bufferMinutes);
  const setMeetingTime = useEkiHubStore((state) => state.setMeetingTime);
  const setBufferMinutes = useEkiHubStore((state) => state.setBufferMinutes);
  const [hasFailed, setHasFailed] = useState(false);

  if (station.travelTimes.length === 0) return null;
  const meeting = parseMeetingTime(meetingTime);

  function handleDownload(meetingAt: Date) {
    try {
      const ics = buildMeetingIcs({
        meeting: meetingAt,
        stationName: station.name,
        title: t("departure.eventTitle", { station: station.name }),
        now: new Date(),
      });
      downloadText(ics, ICS_FILE_NAME, "text/calendar;charset=utf-8");
      setHasFailed(false);
    } catch (error) {
      console.error("予定ファイルの作成に失敗しました", error);
      setHasFailed(true);
    }
  }

  return (
    <details className="disclosure departure-plan">
      <summary>
        <h3 className="fpanel__title">{t("departure.title")}</h3>
      </summary>
      <div className="departure-plan__content">
        <div className="departure-plan__fields">
          <label>
            {t("departure.meetingTime")}
            <input
              type="datetime-local"
              value={meetingTime}
              onChange={(event) => setMeetingTime(event.target.value)}
            />
          </label>
          <label>
            {t("departure.buffer")}
            <select
              value={bufferMinutes}
              onChange={(event) => setBufferMinutes(Number(event.target.value))}
            >
              {BUFFER_OPTIONS.map((minutes) => (
                <option key={minutes} value={minutes}>
                  {t("travel.minutes", { count: minutes })}
                </option>
              ))}
            </select>
          </label>
        </div>

        {meeting && (
          <>
            <ul className="departure-plan__list">
              {station.travelTimes.map((travel) => (
                <li key={travel.from}>
                  <span>{travel.from}</span>
                  <strong>
                    {t("departure.leaveAt", {
                      time: formatDeparture(
                        calculateDeparture(
                          meeting,
                          travel.minutes,
                          bufferMinutes,
                        ),
                        meeting,
                      ),
                    })}
                  </strong>
                </li>
              ))}
            </ul>
            <button
              type="button"
              className="tool-btn"
              onClick={() => handleDownload(meeting)}
            >
              {t("departure.addToCalendar")}
            </button>
            {hasFailed && <p role="alert">{t("departure.failed")}</p>}
          </>
        )}
        <p className="departure-plan__note">{t("departure.note")}</p>
      </div>
    </details>
  );
}
