/**
 * 会員データ（SQLite）を、書き込みが続いていても整合性を保ってバックアップする。
 *
 *   node scripts/backupMembers.mjs <保存先のファイル>
 *   node scripts/backupMembers.mjs --rotate <保存先のフォルダ>
 *
 * --rotate は日時を付けた名前で保存し、古いバックアップを消す（デプロイで使う）。
 */
import Database from "better-sqlite3";
import { chmod, mkdir, open, readdir, rename, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

const DAY_MS = 24 * 60 * 60 * 1000;
/** --rotate で残す数と日数。削除された会員データを、いつまでも残さないため */
const MAX_BACKUPS = 10;
const MAX_BACKUP_AGE_DAYS = 90;

/** --rotate が付ける名前。この形のファイルだけを消す（.partial は書きかけ） */
const BACKUP_NAME =
  /^members-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z\.sqlite(\.partial)?$/;

const USAGE =
  "Usage: npm run backup:members -- /secure/path/backup.sqlite\n" +
  "       npm run backup:members -- --rotate /secure/path";

function tableNames(db) {
  return db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    )
    .pluck()
    .all();
}

/** 壊れていないことと、元のテーブルがすべて読めることを確かめる */
function verify(path, expectedTables) {
  const backup = new Database(path, { readonly: true, fileMustExist: true });
  try {
    if (backup.pragma("integrity_check", { simple: true }) !== "ok")
      throw new Error("Backup integrity check failed.");
    if (expectedTables.length === 0)
      throw new Error("The member database has no tables.");
    for (const table of expectedTables)
      backup.prepare(`SELECT COUNT(*) FROM "${table}"`).get();
  } finally {
    backup.close();
  }
}

/** 確認できたバックアップだけを target に残す。既存のファイルは上書きしない */
async function backUp(source, target) {
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  const reservation = await open(target, "wx", 0o600);
  await reservation.close();
  let db;
  try {
    // 読み取り専用で開く。場所を間違えても空のDBを作らない
    db = new Database(source, { readonly: true, fileMustExist: true });
    await db.backup(target);
    verify(target, tableNames(db));
    await chmod(target, 0o600);
  } catch (error) {
    await rm(target, { force: true });
    throw error;
  } finally {
    db?.close();
    // 確認のために開いたときにできる作業用ファイルを片付ける
    for (const suffix of ["-wal", "-shm"])
      await rm(target + suffix, { force: true });
  }
}

/** 「members-20261228T001530Z.sqlite」の形の名前 */
function backupName(time) {
  const stamp = new Date(time).toISOString().replace(/\.\d+Z$/, "Z");
  return `members-${stamp.replace(/[-:]/g, "")}.sqlite`;
}

function backupTime(name) {
  const [, year, month, day, hour, minute, second] = BACKUP_NAME.exec(name);
  return Date.UTC(year, month - 1, day, hour, minute, second);
}

/** 新しいものから MAX_BACKUPS 件を残し、期限切れと書きかけも消す */
async function removeOldBackups(directory, newest, time) {
  const names = (await readdir(directory, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && BACKUP_NAME.test(entry.name))
    .map((entry) => entry.name);
  const complete = names.filter((name) => !name.endsWith(".partial"));
  const kept = new Set(
    complete
      .sort()
      .reverse()
      .slice(0, MAX_BACKUPS)
      .filter((name) => time - backupTime(name) < MAX_BACKUP_AGE_DAYS * DAY_MS),
  );
  kept.add(newest);
  for (const name of names)
    if (!kept.has(name)) await rm(join(directory, name), { force: true });
  return kept.size;
}

async function rotate(source, directory) {
  const time = Date.now();
  const target = join(directory, backupName(time));
  // 途中で止まったものを正しいバックアップと数えないよう、確認後に名前を付ける
  await backUp(source, `${target}.partial`);
  await rename(`${target}.partial`, target);
  const count = await removeOldBackups(directory, basename(target), time);
  console.log(
    `Member database backup verified: ${basename(target)} (${count} kept).`,
  );
}

process.umask(0o077);
const source = resolve(
  process.env.MEMBER_DATABASE_PATH || "var/members.sqlite",
);
const args = process.argv.slice(2);
const isRotating = args[0] === "--rotate";
const destination = args[isRotating ? 1 : 0];
if (!destination || destination.startsWith("--")) throw new Error(USAGE);

if (isRotating) {
  await rotate(source, resolve(destination));
} else {
  const target = resolve(destination);
  if (target === source)
    throw new Error("Backup destination must differ from the live database.");
  await backUp(source, target);
  console.log("Member database backup verified.");
}
