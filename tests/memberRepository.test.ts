import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  createMemberRepository,
  GroupLimitError,
} from "@/server/memberRepository";
import { parseGroupInput } from "@/lib/memberGroups";
const input = parseGroupInput({
  name: "友達",
  origins: [
    { name: "新宿", people: 2 },
    { name: "横浜", people: 3 },
  ],
  mode: "B",
  fairnessWeight: 0.8,
  fareWeight: 0.4,
});
const repositories: ReturnType<typeof createMemberRepository>[] = [];
afterEach(() => {
  repositories.splice(0).forEach((r) => r.close());
});
function repository() {
  const repo = createMemberRepository(":memory:");
  repositories.push(repo);
  return repo;
}
it("isolates listing, updates and deletions by authenticated owner", () => {
  const repo = repository();
  const group = repo.create("google:alice", input);
  expect(repo.list("google:alice")[0]).toEqual(group);
  expect(repo.list("google:bob")).toEqual([]);
  expect(
    repo.update("google:bob", group.id, { ...input, name: "改ざん" }),
  ).toBeNull();
  expect(repo.remove("google:bob", group.id)).toBe(false);
  expect(repo.list("google:alice")[0]).toEqual(group);
  expect(
    repo.update("google:alice", group.id, {
      ...input,
      name: "大学の友達",
      fareWeight: 0.7,
    })?.fareWeight,
  ).toBe(0.7);
  expect(repo.remove("google:alice", group.id)).toBe(true);
  expect(repo.list("google:alice")).toEqual([]);
});
it("persists all search settings across database connections", () => {
  const directory = mkdtempSync(join(tmpdir(), "ekihub-members-"));
  try {
    const file = join(directory, "members.sqlite");
    const first = createMemberRepository(file);
    const saved = first.create("google:alice", input);
    first.close();
    const second = createMemberRepository(file);
    try {
      expect(second.list("google:alice")).toEqual([saved]);
    } finally {
      second.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
it("enforces the group limit atomically per owner", () => {
  const repo = repository();
  for (let i = 0; i < 30; i++) repo.create("google:alice", input);
  expect(() => repo.create("google:alice", input)).toThrow(GroupLimitError);
  expect(repo.list("google:alice")).toHaveLength(30);
  expect(repo.create("google:bob", input).name).toBe(input.name);
});
it.each([
  { ...input, name: " " },
  { ...input, origins: [input.origins[0]] },
  { ...input, origins: [{ name: "新宿", people: 11 }, input.origins[1]] },
  { ...input, fairnessWeight: NaN },
  { ...input, mode: "C" },
])("rejects malformed saved search input", (value) => {
  expect(() => parseGroupInput(value)).toThrow();
});

describe("デプロイ前のバックアップ（--rotate）", () => {
  const DAY_MS = 24 * 60 * 60 * 1000;
  let directory: string;
  let backups: string;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "ekihub-backup-"));
    backups = join(directory, "backups");
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  const live = () => join(directory, "members.sqlite");
  const backUp = () =>
    execFileSync(
      process.execPath,
      ["scripts/backupMembers.mjs", "--rotate", backups],
      { env: { ...process.env, MEMBER_DATABASE_PATH: live() }, stdio: "pipe" },
    );
  /** 指定した日数だけ前に取ったことにする、バックアップの名前 */
  const nameFromDaysAgo = (days: number) => {
    const stamp = new Date(Date.now() - days * DAY_MS).toISOString();
    return `members-${stamp.slice(0, 19).replace(/[-:]/g, "")}Z.sqlite`;
  };
  const place = (...names: string[]) => {
    mkdirSync(backups, { recursive: true });
    for (const name of names) writeFileSync(join(backups, name), "old");
  };

  it("使用中の会員データを控え、そこから元に戻せる", () => {
    const repo = createMemberRepository(live());
    repositories.push(repo);
    const group = repo.create("google:alice", input);
    backUp();

    const [name, ...rest] = readdirSync(backups);
    expect(rest).toEqual([]);
    expect(statSync(join(backups, name!)).mode & 0o777).toBe(0o600);
    repo.remove("google:alice", group.id);
    const restored = createMemberRepository(join(backups, name!));
    repositories.push(restored);
    expect(restored.list("google:alice")).toEqual([group]);
  });

  it("新しい10件だけを残し、期限切れと書きかけを消す。ほかのファイルには触れない", () => {
    repositories.push(createMemberRepository(live()));
    const recent = Array.from({ length: 12 }, (_, i) => nameFromDaysAgo(i + 1));
    place(...recent, `${nameFromDaysAgo(3)}.partial`, "memo.txt", "members.sqlite");
    backUp();
    const names = readdirSync(backups);
    expect(names).toHaveLength(12);
    expect(names).toEqual(
      expect.arrayContaining([...recent.slice(0, 9), "memo.txt", "members.sqlite"]),
    );
  });

  it("件数が少なくても、90日を過ぎたものは消す", () => {
    repositories.push(createMemberRepository(live()));
    const recent = nameFromDaysAgo(89);
    place(recent, nameFromDaysAgo(91));
    backUp();
    const names = readdirSync(backups);
    expect(names).toHaveLength(2);
    expect(names).toContain(recent);
  });

  it.each([
    ["会員データが無い", () => {}],
    ["壊れている", () => writeFileSync(live(), "broken".repeat(1000))],
  ])("%sときは失敗を知らせ、前のバックアップを消さない", (_, prepare) => {
    prepare();
    place(nameFromDaysAgo(100));
    expect(backUp).toThrow();
    expect(readdirSync(backups)).toHaveLength(1);
  });
});
