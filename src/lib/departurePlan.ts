/**
 * 集合時刻から、各最寄駅を出発する時刻の目安を逆算する。
 *
 * 日時は「YYYY-MM-DDTHH:mm」（datetime-local の値）のまま日本時間として扱う。
 * 端末のタイムゾーンに頼ると、海外から予定を立てたときに時刻がずれるため、
 * UTC の欄を借りて壁時計の時刻だけを計算する。
 */

const MS_PER_MINUTE = 60_000;
const JST_OFFSET_MINUTES = 9 * 60;

/** 余裕時間の選択肢と既定値（分）。駅構内の移動や列車を待つ時間を見込む */
export const BUFFER_OPTIONS = [0, 5, 10, 15, 20, 30] as const;
export const DEFAULT_BUFFER_MINUTES = 10;

/** 予定の長さは決められないので、カレンダー上の仮の長さにする */
const EVENT_DURATION_MINUTES = 60;

/** iCalendar の1行の上限（改行を除くバイト数） */
const ICS_LINE_MAX_BYTES = 75;

const MEETING_TIME_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/** 日時の入力値を読み取る。未入力・実在しない日時なら null */
export function parseMeetingTime(value: string): Date | null {
  const match = MEETING_TIME_PATTERN.exec(value);
  if (!match) return null;
  const date = new Date(`${value}:00Z`);
  // 2月30日のような日付は別の日へ繰り上がることがあるので、書き戻して確かめる
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().startsWith(value) ? date : null;
}

/** 出発時刻の目安。集合時刻から所要時間と余裕時間を引く */
export function calculateDeparture(
  meeting: Date,
  travelMinutes: number,
  bufferMinutes: number,
): Date {
  return new Date(
    meeting.getTime() - (travelMinutes + bufferMinutes) * MS_PER_MINUTE,
  );
}

/** 「18:05」の形にする。集合日と違う日なら「12/27 23:50」のように日付も付ける */
export function formatDeparture(departure: Date, meeting: Date): string {
  const [date = "", time = ""] = departure.toISOString().split("T");
  const clock = time.slice(0, 5);
  if (meeting.toISOString().startsWith(date)) return clock;
  return `${departure.getUTCMonth() + 1}/${departure.getUTCDate()} ${clock}`;
}

/** 日本時間の日時を、iCalendar の UTC 表記（20261227T090000Z）にする */
function toIcsUtc(wallClock: Date): string {
  const utc = new Date(wallClock.getTime() - JST_OFFSET_MINUTES * MS_PER_MINUTE);
  return utc.toISOString().replace(/[-:]|\.\d{3}/g, "");
}

/** iCalendar の文字列値で特別な意味を持つ文字を打ち消す */
function escapeIcsText(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r?\n/g, "\\n");
}

/** 長い行を、文字の途中で切らずに折り返す（続きの行は空白で始める） */
function foldIcsLine(line: string): string {
  const encoder = new TextEncoder();
  const folded: string[] = [];
  let current = "";
  let bytes = 0;
  for (const character of line) {
    const size = encoder.encode(character).length;
    if (bytes + size > ICS_LINE_MAX_BYTES) {
      folded.push(current);
      current = " ";
      bytes = 1;
    }
    current += character;
    bytes += size;
  }
  folded.push(current);
  return folded.join("\r\n");
}

/**
 * 集合の予定を iCalendar 形式にする。
 * 予定は人へ転送されることがあるので、各メンバーの最寄駅は含めない。
 */
export function buildMeetingIcs(input: {
  meeting: Date;
  stationName: string;
  title: string;
  /** 作成日時（DTSTAMP） */
  now: Date;
}): string {
  const start = toIcsUtc(input.meeting);
  const end = toIcsUtc(
    new Date(input.meeting.getTime() + EVENT_DURATION_MINUTES * MS_PER_MINUTE),
  );
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//EkiHub//Departure Plan//JA",
    "BEGIN:VEVENT",
    `UID:${start}-${encodeURIComponent(input.stationName)}@ekihub.jp`,
    `DTSTAMP:${input.now.toISOString().replace(/[-:]|\.\d{3}/g, "")}`,
    `DTSTART:${start}`,
    `DTEND:${end}`,
    `SUMMARY:${escapeIcsText(input.title)}`,
    `LOCATION:${escapeIcsText(input.stationName)}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return `${lines.map(foldIcsLine).join("\r\n")}\r\n`;
}
