import Database from "better-sqlite3";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { SHARE_LINK_DAYS } from "@/lib/shareLink";
import { MemberApiError } from "@/server/memberApi";

const LIFETIME_MS = SHARE_LINK_DAYS * 24 * 60 * 60 * 1000;

/** リンクには最寄駅が入るので、総当たりで当てられない長さにする（72ビット） */
const ID_BYTES = 9;

/**
 * ログインなしで書き込めるため、荒らされても保存量が膨らまないように止める。
 * 上限に達しても長いURLは使えるので、既存のリンクは消さずに新規だけを断る。
 */
export const MAX_LINKS = 20_000;
export const MAX_NEW_LINKS_PER_MINUTE = 20;
const RATE_WINDOW_MS = 60 * 1000;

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

  function assertCanAdd(time: number) {
    const recent = count(
      "SELECT COUNT(*) AS n FROM share_links WHERE created_at > ?",
      time - RATE_WINDOW_MS,
    );
    if (recent >= MAX_NEW_LINKS_PER_MINUTE)
      throw new MemberApiError(
        "短縮リンクの作成が混み合っています。時間をおいて試してください。",
        429,
      );
    if (count("SELECT COUNT(*) AS n FROM share_links") >= MAX_LINKS)
      throw new MemberApiError("短縮リンクをこれ以上作れません。", 503);
  }

  const create = db.transaction((query: string): string => {
    const time = now();
    db.prepare("DELETE FROM share_links WHERE expires_at <= ?").run(time);
    const existing = db
      .prepare("SELECT id FROM share_links WHERE query = ?")
      .get(query) as { id: string } | undefined;
    if (existing) {
      // 作ったばかりのつもりのリンクがすぐ切れないよう、期限を延ばす
      db.prepare("UPDATE share_links SET expires_at = ? WHERE id = ?").run(
        time + LIFETIME_MS,
        existing.id,
      );
      return existing.id;
    }
    assertCanAdd(time);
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
