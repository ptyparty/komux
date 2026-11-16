import { afterAll, describe, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JobLogLines, LogGoneError, parseDuration, waitForLine, type JobProgress } from "./job-wait.ts";

const dir = mkdtempSync(join(tmpdir(), "komux-job-wait-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let logs = 0;
function newLog(text = ""): string {
  const path = join(dir, `${logs++}.log`);
  writeFileSync(path, text);
  return path;
}

const running = async (): Promise<JobProgress> => ({ running: true, code: null });
const fast = { pollMs: 5, settleMs: 0 };

describe("JobLogLines", () => {
  test("reads whole lines without colours or carriage-return overwrites, and starts over when the log is cut", async () => {
    const path = newLog("\x1b[32mgreen\x1b[0m\r\nloading 10%\rloading 100%\npart");
    const lines = new JobLogLines(path);
    expect(await lines.read()).toEqual(["green", "loading 100%"]);
    appendFileSync(path, "ial\n");
    expect(await lines.read()).toEqual(["partial"]);
    writeFileSync(path, "fresh\n");
    expect(await lines.read()).toEqual(["fresh"]);
    appendFileSync(path, "no newline");
    expect(await lines.read(true)).toEqual(["no newline"]);
    rmSync(path);
    await expect(lines.read()).rejects.toBeInstanceOf(LogGoneError);
  });

  test("a big log is read from near its end, without the cut first line, and --new skips what is there", async () => {
    const path = newLog(`${"x".repeat(50)}\nold ready\n`);
    expect(await new JobLogLines(path, "start", 20).read()).toEqual(["old ready"]);
    const fresh = new JobLogLines(path, "end");
    expect(await fresh.read()).toEqual([]);
    appendFileSync(path, "new ready\n");
    expect(await fresh.read()).toEqual(["new ready"]);
  });

  test("--new starts where the log was when komux found the job, so a line printed since still counts", async () => {
    const path = newLog("old ready\n");
    const found = Bun.file(path).size;
    appendFileSync(path, "new ready\n");
    expect(await new JobLogLines(path, found).read()).toEqual(["new ready"]);
  });

  test("--new reads a restarted job's log from the top once it has been cut short", async () => {
    const path = newLog("old ready\nmore old output\n");
    const lines = new JobLogLines(path, Bun.file(path).size);
    expect(await lines.read()).toEqual([]);
    writeFileSync(path, "new ready\n");
    expect(await lines.read()).toEqual(["new ready"]);
  });
});

describe("waitForLine", () => {
  test("a line printed before the wait started counts, and says so only if it was there when komux found the job", async () => {
    const text = "building\nListening on :20600\n";
    const before = await waitForLine(/Listening on/, new JobLogLines(newLog(text)), running, { ...fast, before: text.length });
    expect(before).toMatchObject({ kind: "ready", line: "Listening on :20600", already: true });
    const since = await waitForLine(/Listening on/, new JobLogLines(newLog(text)), running, { ...fast, before: "building\n".length });
    expect(since).toMatchObject({ kind: "ready", line: "Listening on :20600", already: false });
    const unbounded = await waitForLine(/Listening on/, new JobLogLines(newLog(text)), running, fast);
    expect(unbounded).toMatchObject({ already: false });
  });

  test("a restarted job is read from the top of its new log, even when the new run is already longer", async () => {
    const path = newLog("old run\nListening on :1\n");
    let run = 1;
    const progress = async (): Promise<JobProgress> => ({ running: true, code: null, run });
    const lines = new JobLogLines(path, "end");
    setTimeout(() => {
      writeFileSync(path, `${"booting again, with a much longer first line\n".repeat(3)}Listening on :2\n`);
      run = 2;
    }, 30);
    expect(await waitForLine(/Listening on/, lines, progress, fast)).toMatchObject({ kind: "ready", line: "Listening on :2", already: false });
  });

  test("waits for a line that comes later", async () => {
    const path = newLog("building\n");
    setTimeout(() => appendFileSync(path, "\x1b[1mListening\x1b[0m on :3000\n"), 30);
    const outcome = await waitForLine(/Listening on :\d+/, new JobLogLines(path), running, fast);
    expect(outcome).toMatchObject({ kind: "ready", line: "Listening on :3000", already: false });
  });

  test("only whole lines match, so a port still being printed isn't cut short", async () => {
    const path = newLog("Listening on :3");
    setTimeout(() => appendFileSync(path, "000\n"), 40);
    expect(await waitForLine(/Listening on :\d+/, new JobLogLines(path), running, fast)).toMatchObject({ kind: "ready", line: "Listening on :3000" });
  });

  test("reports a job that ends first, with its last lines", async () => {
    const path = newLog("building\n");
    let calls = 0;
    const progress = async (): Promise<JobProgress> => (++calls < 3 ? { running: true, code: null } : { running: false, code: 2 });
    setTimeout(() => appendFileSync(path, "error: port in use"), 5);
    expect(await waitForLine(/Listening/, new JobLogLines(path), progress, fast)).toEqual({ kind: "exited", code: 2, closed: false, tail: ["building", "error: port in use"] });
    expect(await waitForLine(/Listening/, new JobLogLines(newLog()), async () => ({ running: false, code: null, closed: true }), fast)).toMatchObject({ kind: "exited", closed: true });
  });

  test("a job that printed the line and then ended is not ready", async () => {
    const outcome = await waitForLine(/Listening/, new JobLogLines(newLog("Listening on :1\ncrashed\n")), async () => ({ running: false, code: 1 }), fast);
    expect(outcome).toEqual({ kind: "exited", code: 1, closed: false, tail: ["Listening on :1", "crashed"] });
  });

  test("a log deleted with its tab reads as the job closing", async () => {
    const path = newLog("building\n");
    rmSync(path);
    expect(await waitForLine(/x/, new JobLogLines(path), running, fast)).toMatchObject({ kind: "exited", closed: true });
  });

  test("gives up after the timeout while the job keeps running", async () => {
    let now = 0;
    const outcome = await waitForLine(/never/, new JobLogLines(newLog("still building\n")), running, { ...fast, timeoutMs: 1000, now: () => (now += 400) });
    expect(outcome).toEqual({ kind: "timeout", tail: ["still building"] });
  });
});

test("durations take ms, s, m and h, and plain numbers are seconds", () => {
  expect([parseDuration("90"), parseDuration("90s"), parseDuration("15m"), parseDuration("1.5h"), parseDuration("250ms")]).toEqual([90_000, 90_000, 900_000, 5_400_000, 250]);
  expect(parseDuration("soon")).toBeUndefined();
});
