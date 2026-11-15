import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ControlError, controlRequest, isUnknownMethod, sendControl, serveControl, type ControlRequest } from "./control.ts";

const dir = mkdtempSync(join(tmpdir(), "komux-control-"));
const path = join(dir, "mux.sock");

afterAll(() => rmSync(dir, { recursive: true, force: true }));
let stop: (() => void) | undefined;

afterEach(() => {
  stop?.();
  stop = undefined;
  rmSync(path, { force: true });
});

describe("control socket", () => {
  test("delivers requests to the handler and returns its response", async () => {
    const received: ControlRequest[] = [];
    stop = serveControl(path, (request) => {
      received.push(request);
      return { ok: true };
    }).stop;
    const request: ControlRequest = { method: "popup.open", params: { title: "Pick", command: ["true"] } };
    expect(await sendControl(path, request)).toEqual({ ok: true });
    expect(received).toEqual([request]);
  });

  test("pane.open defaults to a focused pane on the right", () => {
    expect(controlRequest.parse({ method: "pane.open", params: { command: ["htop"], near: 3 } })).toEqual({
      method: "pane.open",
      params: { command: ["htop"], near: 3, placement: "right", focus: true },
    });
    expect(controlRequest.safeParse({ method: "pane.open", params: { command: ["htop"], near: 3, placement: "left" } }).success).toBe(false);
    expect(controlRequest.parse({ method: "pane.open", params: { command: ["claude"], cwd: "/w" } })).toEqual({ method: "pane.open", params: { command: ["claude"], cwd: "/w", placement: "right", focus: true } });
  });

  test("claude.start names a project, and a session to resume or a first prompt", () => {
    expect(controlRequest.parse({ method: "claude.start", params: { target: "/w/ptyparty", resume: "c1" } })).toEqual({ method: "claude.start", params: { target: "/w/ptyparty", resume: "c1" } });
    expect(controlRequest.safeParse({ method: "claude.start", params: { target: "" } }).success).toBe(false);
  });

  test("rejects malformed requests without calling the handler", async () => {
    stop = serveControl(path, () => {
      throw new Error("should not be called");
    }).stop;
    const response = await sendControl(path, { method: "popup.open", params: { title: "x", command: [] } } as ControlRequest);
    expect(response.ok).toBe(false);
  });

  test("a method this server doesn't know is answered as unknown, so callers can tell an older komux", async () => {
    stop = serveControl(path, () => {
      throw new Error("should not be called");
    }).stop;
    const response = await sendControl(path, { method: "job.teleport", params: {} } as unknown as ControlRequest);
    expect(response).toEqual({ ok: false, error: 'unknown method "job.teleport"', unknownMethod: true });
    expect(isUnknownMethod(response)).toBe(true);
    expect(isUnknownMethod({ ok: false, error: "✖ Invalid discriminator value" })).toBe(true);
    expect(isUnknownMethod(await sendControl(path, { method: "popup.open", params: { title: "x", command: [] } } as ControlRequest))).toBe(false);
  });

  test("handler errors come back as failed responses", async () => {
    stop = serveControl(path, () => {
      throw new Error("no room");
    }).stop;
    expect(await sendControl(path, { method: "popup.open", params: { title: "x", command: ["true"] } })).toEqual({ ok: false, error: "no room" });
  });

  test("a missing socket is a ControlError", async () => {
    await expect(sendControl(join(dir, "missing.sock"), { method: "popup.open", params: { title: "x", command: ["true"] } })).rejects.toThrow(ControlError);
  });
});

process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
