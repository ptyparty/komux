import { describe, expect, test } from "bun:test";
import { Pty, ReadScheduler } from "./pty.ts";

describe("Pty", () => {
  test("writing to a program that is not reading does not block", async () => {
    let output = "";
    const pty = new Pty({
      command: ["sh", "-c", "kill -STOP $$; cat"],
      cols: 80,
      rows: 24,
      scheduler: new ReadScheduler(6, 16),
      onData: (data) => {
        output += new TextDecoder().decode(data);
      },
    });
    await Bun.sleep(200);
    const started = performance.now();
    pty.write("x".repeat(200_000));
    expect(performance.now() - started).toBeLessThan(100);
    pty.child.kill("SIGCONT");
    await Bun.sleep(300);
    expect(output.length).toBeGreaterThan(0);
    pty.kill();
  });

  test("echoes input and reports exit", async () => {
    let output = "";
    let exited = false;
    const pty = new Pty({
      command: ["sh", "-c", "read line; echo got:$line"],
      cols: 80,
      rows: 24,
      scheduler: new ReadScheduler(6, 16),
      onData: (data) => {
        output += new TextDecoder().decode(data);
      },
      onExit: () => {
        exited = true;
      },
    });
    pty.write("hello\r");
    for (let i = 0; i < 100 && !exited; i++) await Bun.sleep(20);
    expect(output).toContain("got:hello");
    expect(exited).toBe(true);
  });

  test("redraw sends SIGWINCH to the program in front, even when the size is unchanged", async () => {
    let output = "";
    const pty = new Pty({
      command: ["bash", "-c", "trap 'echo winched' WINCH; echo ready; while true; do sleep 0.05; done"],
      cols: 80,
      rows: 24,
      scheduler: new ReadScheduler(6, 16),
      onData: (data) => {
        output += new TextDecoder().decode(data);
      },
    });
    for (let i = 0; i < 100 && !output.includes("ready"); i++) await Bun.sleep(20);
    pty.redraw();
    for (let i = 0; i < 100 && !output.includes("winched"); i++) await Bun.sleep(20);
    expect(output).toContain("winched");
    pty.kill();
  });

  test("stop ends the whole program group, forcing it when it ignores SIGTERM, and leaves the pty to close by itself", async () => {
    let exited = false;
    const pty = new Pty({
      command: ["bash", "-c", "trap '' TERM; (trap '' TERM; while true; do sleep 0.05; done) & wait"],
      cols: 80,
      rows: 24,
      scheduler: new ReadScheduler(6, 16),
      onData: () => {},
      onExit: () => {
        exited = true;
      },
    });
    await Bun.sleep(200);
    pty.stop(300);
    for (let i = 0; i < 100 && !exited; i++) await Bun.sleep(20);
    expect(exited).toBe(true);
  });
});
