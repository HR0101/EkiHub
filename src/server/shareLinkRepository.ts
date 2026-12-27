import Database from "better-sqlite3";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { isIP } from "node:net";
import { dirname, resolve } from "node:path";

import { SHARE_LINK_DAYS } from "@/lib/shareLink";
import { MemberApiError } from "@/server/memberApi";

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const LIFETIME_MS = SHARE_LINK_DAYS * DAY_MS;

/** リンクには最寄駅が入るので、総当たりで当てられない長さにする（72ビット） */
const ID_BYTES = 9;

/**
 * ログインなしで書き込めるため、荒らされても保存量が膨らまないように止める。
 * 上限に達しても長いURLは使えるので、既存のリンクは消さずに新規だけを断る。
 *
 * 「1日の上限 × 有効日数」を MAX_LINKS より小さく保つこと。こうすると期限切れで
 * 空く分が必ず間に合い、保存件数が満杯になって何日も作れなくなることがない。
 */
export const MAX_LINKS = 20_000;
export const MAX_LINKS_PER_DAY = 200;
export const MAX_LINKS_PER_MINUTE = 20;

/** 1つの接続元が作れる数。1人が全体の枠を使い切るのを防ぐ */
export const MAX_CLIENT_LINKS_PER_DAY = 30;
export const MAX_CLIENT_LINKS_PER_MINUTE = 5;

/** 覚えておく接続元の数の上限（メモリを使い切らないため） */
const MAX_TRACKED_CLIENTS = 10_000;

const busyError = () =>
  new MemberApiError(
    "短縮リンクの作成が混み合っています。時間をおいて試してください。",
    429,
  );

/**
 * 接続元を区別するキー。わからないときは null（全体の上限だけで守る）。
 * Cloudflare が付け直す CF-Connecting-IP だけを使う。X-Forwarded-For の先頭は
 * 利用者が自由に書けるので使わない。
 */
export function shareLinkClientKey(request: Request): string | null {
  const ip = request.headers.get("CF-Connecting-IP") ?? "";
  if (isIP(ip) === 4) return ip;
  if (isIP(ip) !== 6 || ip.includes("%")) return null;

  // URL に通すと、同じアドレスの書き方の違いがそろう
  const address = new URL(`http://[${ip}]`).hostname.slice(1, -1);
  if (address.startsWith("::ffff:")) return address;
  // IPv6 は1契約で大量のアドレスを使えるので、回線単位（/64）でまとめる
  const [head, tail] = address.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const zeros = Array<string>(8 - left.length - right.length).fill("0");
  return [...left, ...zeros, ...right].slice(0, 4).join(":");
}

/**
 * 接続元ごとの回数制限。IPアドレスをデータベースやバックアップに残さないよう、
 * メモリにだけ持つ（本番は1プロセスで動く。再起動すると数え直しになる）。
 */
export function createShareLinkLimiter(now: () => number = Date.now) {
  // 最後に使った順に並ぶ。先頭ほど古い
  const usedAt = new Map<string, number[]>();

  function forgetOldClients(time: number) {
    for (const [client, times] of usedAt) {
      const expired = !times.some((used) => used > time - DAY_MS);
      if (!expired && usedAt.size < MAX_TRACKED_CLIENTS) return;
      usedAt.delete(client);
    }
  }

  return {
    /** 1回分を数える。上限を超えていたら例外を投げる */
    consume(client: string): void {
      const time = now();
      forgetOldClients(time);
      const times = (usedAt.get(client) ?? []).filter(
        (used) => used > time - DAY_MS,
      );
      const lastMinute = times.filter((used) => used > time - MINUTE_MS);
      if (
        times.length >= MAX_CLIENT_LINKS_PER_DAY ||
        lastMinute.length >= MAX_CLIENT_LINKS_PER_MINUTE
      )
        throw busyError();
      usedAt.delete(client);
      usedAt.set(client, [...times, time]);
    },
  };
}

const limiter = createShareLinkLimiter();
/** 接続元ごとの上限を確かめる。同じ条件での作り直しも1回と数える */
export function limitShareLinkClient(request: Request): void {
  const client = shareLinkClientKey(request);
  if (client) limiter.consume(client);
}

/** 短縮リンクの保存先。now はテストで時刻を進めるために差し替える */
export function createShareLinkRepository(
  path: string,
  now: () => number = Date.now,
) {
  if (path !== ":memory:")
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new Database(path);
  if (path !== ":memory:") chmodSync(path, 0o600);
  db.pragma("journal_mode = WAL");
  db.pragma("busy_timeout = 5000");
  db.exec(`CREATE TABLE IF NOT EXISTS share_links (
    id TEXT PRIMARY KEY, query TEXT UNIQUE NOT NULL,
    created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
  );`);

  const count = (sql: string, ...values: number[]) =>
    (db.prepare(sql).get(...values) as { n: number }).n;
  // 期限は「作成または延長した時刻 + 有効日数」なので、期限から件数を逆算できる
  const issuedWithin = (windowMs: number, time: number) =>
    count(
      "SELECT COUNT(*) AS n FROM share_links WHERE expires_at > ?",
      time - windowMs + LIFETIME_MS,
    );

  function assertCanIssue(time: number) {
    if (
      issuedWithin(MINUTE_MS, time) >= MAX_LINKS_PER_MINUTE ||
      issuedWithin(DAY_MS, time) >= MAX_LINKS_PER_DAY
    )
      throw busyError();
    if (count("SELECT COUNT(*) AS n FROM share_links") >= MAX_LINKS)
      throw new MemberApiError("短縮リンクをこれ以上作れません。", 503);
  }

  const create = db.transaction((query: string): string => {
    const time = now();
    db.prepare("DELETE FROM share_links WHERE expires_at <= ?").run(time);
    const existing = db
      .prepare("SELECT id, expires_at FROM share_links WHERE query = ?")
      .get(query) as { id: string; expires_at: number } | undefined;
    // 期限の延長も保存件数を増やし続ける手段になるので、新規と同じく数える。
    // この1日に作成・延長したものは数え済みなので、上限に達していても使い回せる
    const alreadyCounted =
      existing && existing.expires_at > time - DAY_MS + LIFETIME_MS;
    if (!alreadyCounted) assertCanIssue(time);
    if (existing) {
      // 作ったばかりのつもりのリンクがすぐ切れないよう、期限を延ばす
      db.prepare("UPDATE share_links SET expires_at = ? WHERE id = ?").run(
        time + LIFETIME_MS,
        existing.id,
      );
      return existing.id;
    }
    const id = randomBytes(ID_BYTES).toString("base64url");
    db.prepare(
      "INSERT INTO share_links (id, query, created_at, expires_at) VALUES (?, ?, ?, ?)",
    ).run(id, query, time, time + LIFETIME_MS);
    return id;
  });

  return {
    /** 条件を保存してIDを返す。同じ条件なら同じIDを使い回す */
    create: (query: string): string => create.immediate(query),
    /** IDから条件を取り出す。無い・期限切れなら null */
    find(id: string): string | null {
      const row = db
        .prepare("SELECT query FROM share_links WHERE id = ? AND expires_at > ?")
        .get(id, now()) as { query: string } | undefined;
      return row?.query ?? null;
    },
    close() {
      db.close();
    },
  };
}

let repository: ReturnType<typeof createShareLinkRepository> | undefined;
export function shareLinkRepository() {
  return (repository ??= createShareLinkRepository(
    // 会員データと同じファイルに置く（デプロイ後も残り、バックアップにも入る）
    resolve(
      /* turbopackIgnore: true */ process.env.MEMBER_DATABASE_PATH ||
        "var/members.sqlite",
    ),
  ));
}
