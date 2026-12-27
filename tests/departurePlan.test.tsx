// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DeparturePlan } from "@/components/DeparturePlan";
import { LocaleProvider } from "@/i18n/LocaleProvider";
import {
  buildMeetingIcs,
  calculateDeparture,
  formatDeparture,
  parseMeetingTime,
} from "@/lib/departurePlan";
import { useEkiHubStore } from "@/stores/useEkiHubStore";
import type { RankingEntry } from "@/types/ekihub";

/** 集合日時・所要時間・余裕から、画面に出す文字列を求める */
function departureText(meetingTime: string, minutes: number, buffer: number) {
  const meeting = parseMeetingTime(meetingTime)!;
  return formatDeparture(calculateDeparture(meeting, minutes, buffer), meeting);
}

describe("出発時刻の逆算", () => {
  it.each([
    ["所要時間と余裕を引く", "2026-12-27T18:00", 45, 10, "17:05"],
    ["ちょうど0時は当日のまま", "2026-12-27T00:30", 20, 10, "00:00"],
    ["日付をまたぐと日付を付ける", "2026-12-27T00:15", 20, 5, "12/26 23:50"],
    ["年をまたぐ", "2027-01-01T00:10", 30, 0, "12/31 23:40"],
    ["うるう日へ戻る", "2028-03-01T00:10", 30, 0, "2/29 23:40"],
  ])("%s", (_name, meetingTime, minutes, buffer, expected) => {
    expect(departureText(meetingTime, minutes, buffer)).toBe(expected);
  });

  it.each(["", "2026-12-27", "2026-02-30T10:00", "2026-13-01T10:00", "abc"])(
    "読み取れない日時（%s）は使わない",
    (value) => expect(parseMeetingTime(value)).toBeNull(),
  );
});

describe("予定ファイル", () => {
  const now = new Date("2026-12-20T03:04:05.678Z");

  it("日本時間の集合時刻を UTC で書く", () => {
    const ics = buildMeetingIcs({
      meeting: parseMeetingTime("2026-12-27T08:30")!,
      stationName: "品川",
      title: "集合: 品川",
      now,
    });
    expect(ics).toContain("DTSTART:20261226T233000Z\r\n");
    expect(ics).toContain("DTEND:20261227T003000Z\r\n");
    expect(ics).toContain("DTSTAMP:20261220T030405Z\r\n");
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
  });

  it("特別な文字を打ち消し、長い行を75バイト以内に折り返す", () => {
    const title = `集合, 品川; ${"とても長い駅名".repeat(10)}`;
    const ics = buildMeetingIcs({
      meeting: parseMeetingTime("2026-12-27T18:00")!,
      stationName: "品川",
      title,
      now,
    });
    for (const line of ics.split("\r\n")) {
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    }
    const unfolded = ics.replace(/\r\n /g, "");
    expect(unfolded).toContain(`SUMMARY:${title.replace(",", "\\,").replace(";", "\\;")}`);
  });
});

describe("出発時刻の画面", () => {
  const station = {
    name: "品川",
    travelTimes: [
      { from: "新宿", minutes: 20 },
      { from: "横浜", minutes: 35 },
    ],
  } as RankingEntry;

  beforeEach(() => {
    localStorage.clear();
    useEkiHubStore.setState({ meetingTime: "", bufferMinutes: 10 });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  function mount() {
    return render(
      <LocaleProvider>
        <DeparturePlan station={station} />
      </LocaleProvider>,
    );
  }

  it("集合日時を入れると出発時刻を出し、余裕の変更を反映する", () => {
    mount();
    expect(screen.queryByText(/発$/)).toBeNull();
    fireEvent.change(screen.getByLabelText(/集合する日時/), {
      target: { value: "2026-12-27T18:00" },
    });
    expect(screen.getByText("17:30 発")).toBeDefined();
    expect(screen.getByText("17:15 発")).toBeDefined();
    fireEvent.change(screen.getByLabelText("余裕をみる時間"), {
      target: { value: "0" },
    });
    expect(screen.getByText("17:40 発")).toBeDefined();
    expect(screen.getByText(/所要時間は推定/)).toBeDefined();
  });

  it("予定ファイルに各メンバーの最寄駅を含めない", async () => {
    useEkiHubStore.setState({ meetingTime: "2026-12-27T18:00" });
    let saved: Blob | null = null;
    URL.createObjectURL = vi.fn((blob: Blob) => {
      saved = blob;
      return "blob:test";
    }) as typeof URL.createObjectURL;
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    mount();
    fireEvent.click(screen.getByRole("button", { name: "カレンダーに追加" }));
    const text = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(saved!);
    });
    expect(text).toContain("SUMMARY:集合: 品川");
    expect(text).not.toContain("新宿");
    expect(text).not.toContain("横浜");
  });
});
