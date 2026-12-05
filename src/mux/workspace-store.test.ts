import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkspaceStore, loadWorkspaces, saveWorkspaces, type WorkspaceRecord } from "./workspace-store.ts";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "komux-workspaces-"));
  dirs.push(dir);
  return dir;
}

function record(id: string, usedAt: number, title = id): WorkspaceRecord {
  return { id, title, project: { name: title, dir: `/w/${title}` }, createdAt: usedAt, usedAt };
}

describe("workspace records", () => {
  test("survive a save and a load, with their saved panes", () => {
    const path = join(scratch(), "state", "workspaces.json");
    const records: WorkspaceRecord[] = [
      {
        ...record("a", 5, "merlot #12"),
        args: { pr: "12" },
        saved: { layout: { row: [{ command: ["remax"], cwd: "/w/merlot" }, { cwd: "/w/merlot/api" }] }, jobs: [{ name: "claude", command: ["komux", "claude", "--resume", "s1"], dock: true }], start: [0], labels: { strand: "merlot" } },
        described: { title: "sc-1 Rates" },
      },
    ];
    saveWorkspaces(records, path);
    expect(loadWorkspaces(path)).toEqual(records);
  });

  test("an unreadable file is moved aside rather than written over", () => {
    const dir = scratch();
    const path = join(dir, "workspaces.json");
    writeFileSync(path, "[{\"id\": tru");
    expect(loadWorkspaces(path)).toEqual([]);
    expect(readdirSync(dir).some((name) => name.startsWith("workspaces.json.unreadable-"))).toBe(true);
  });

  test("skip entries that don't look right, and tell a missing file from an empty one", () => {
    const path = join(scratch(), "workspaces.json");
    expect(loadWorkspaces(path)).toBeUndefined();
    writeFileSync(path, JSON.stringify([{ id: "x" }, record("ok", 1)]));
    expect(loadWorkspaces(path)).toEqual([record("ok", 1)]);
  });
});

describe("WorkspaceStore", () => {
  test("starts from the old recent tabs once", () => {
    const dir = scratch();
    const legacy = join(dir, "recent-tabs.json");
    writeFileSync(legacy, JSON.stringify([{ title: "merlot #12", project: { name: "merlot", dir: "/w/merlot", layout: "pr-review" }, args: { pr: "12" }, at: 5 }]));
    const store = new WorkspaceStore(join(dir, "workspaces.json"), legacy, 10_000);
    const [migrated] = store.list();
    expect(migrated).toMatchObject({ title: "merlot #12", project: { name: "merlot", dir: "/w/merlot", layout: "pr-review" }, args: { pr: "12" }, usedAt: 5 });
    store.delete(migrated!.id);
    store.flush();
    expect(new WorkspaceStore(join(dir, "workspaces.json"), legacy, 10_000).list()).toEqual([]);
  });

  test("two sessions saving to the same file keep each other's workspaces, and nothing ages out", () => {
    const dir = scratch();
    const path = join(dir, "workspaces.json");
    const first = new WorkspaceStore(path, join(dir, "none.json"), 10_000);
    const second = new WorkspaceStore(path, join(dir, "none.json"), 10_000);
    first.save(record("merlot", 1));
    second.save(record("penny", 2));
    expect(loadWorkspaces(path)).toEqual([]);
    first.flush();
    second.flush();
    first.save(record("merlot", 3, "api"));
    for (let n = 0; n < 50; n++) first.save(record(`extra${n}`, 0));
    first.flush();
    const titles = loadWorkspaces(path)!.map((kept) => kept.title);
    expect(titles.slice(0, 2)).toEqual(["api", "penny"]);
    expect(titles).toHaveLength(52);
  });
});
