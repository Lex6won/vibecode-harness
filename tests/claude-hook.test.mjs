import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import test from "node:test";

const hook = resolve(import.meta.dirname, "..", "bin", "claude-pre-tool.mjs");

function invoke(payload) {
  return new Promise((resolvePromise) => {
    const child = spawn(process.execPath, [hook], { shell: false, windowsHide: true });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("close", (code) => resolvePromise({ code, stderr }));
    child.stdin.end(JSON.stringify(payload));
  });
}

test("Claude hook blocks denied source files", async () => {
  const result = await invoke({ tool_name: "Write", tool_input: { file_path: "server.go" } });
  assert.equal(result.code, 2);
  assert.match(result.stderr, /Go 파일/);
});

test("Claude hook allows supported source files", async () => {
  const result = await invoke({ tool_name: "Write", tool_input: { file_path: "server.ts" } });
  assert.equal(result.code, 0, result.stderr);
});

test("Claude hook blocks denied runtime commands", async () => {
  const result = await invoke({ tool_name: "Bash", tool_input: { command: "cargo build" } });
  assert.equal(result.code, 2);
  assert.match(result.stderr, /승인되지 않은 언어/);
});

test("Claude hook blocks direct package installation", async () => {
  const result = await invoke({ tool_name: "Bash", tool_input: { command: "npm install firebase" } });
  assert.equal(result.code, 2);
  assert.match(result.stderr, /gg package check/);
});

test("Claude hook blocks npx package execution but permits an installed local binary", async () => {
  const npx = await invoke({ tool_input: { command: "npx create-vite@latest" } });
  assert.notEqual(npx.code, 0);
  assert.match(npx.stderr, /gg package check/);
  const local = await invoke({ tool_input: { command: "npx --no-install vite --version" } });
  assert.equal(local.code, 0, local.stderr);
});

test("Claude hook blocks Windows package command variants", async () => {
  const npm = await invoke({ tool_name: "Bash", tool_input: { command: "npm.cmd install firebase" } });
  assert.equal(npm.code, 2, npm.stderr);
  const pip = await invoke({ tool_name: "Bash", tool_input: { command: "python.exe -m pip install requests" } });
  assert.equal(pip.code, 2, pip.stderr);
});

// 2026-12-04 — execution-contract hook_safety.bypass: 훅 우회 커밋(--no-verify·-n)은 막고, 하네스가 깔린 프로젝트에서는 증적으로 남긴다.
test("Claude hook records a --no-verify attempt as evidence only inside a harness project", async (t) => {
  const { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const withLock = mkdtempSync(join(tmpdir(), "gg-hook-lock-"));
  t.after(() => rmSync(withLock, { recursive: true, force: true }));
  mkdirSync(join(withLock, ".vibecode-harness"));
  mkdirSync(join(withLock, "src"));
  writeFileSync(join(withLock, ".vibecode-harness", "harness.lock.json"), "{}\n", "utf8");
  const blocked = await invoke({ tool_name: "Bash", cwd: join(withLock, "src"), tool_input: { command: "git commit -n -m x" } });
  assert.equal(blocked.code, 2, blocked.stderr);
  assert.match(blocked.stderr, /no-verify/);
  const receipts = readdirSync(join(withLock, "evidence")).filter((name) => name.endsWith("-bypass-attempt.json"));
  assert.equal(receipts.length, 1);
  const record = JSON.parse(readFileSync(join(withLock, "evidence", receipts[0]), "utf8"));
  assert.equal(record.kind, "bypass_attempt");
  assert.equal(record.attempt, "git_commit_no_verify");
  assert.equal(record.blocked, true);
  assert.equal(record.command, undefined, "명령 원문은 기록하지 않는다");

  const withoutLock = mkdtempSync(join(tmpdir(), "gg-hook-nolock-"));
  t.after(() => rmSync(withoutLock, { recursive: true, force: true }));
  const blockedToo = await invoke({ tool_name: "Bash", cwd: withoutLock, tool_input: { command: "git commit --no-verify -m x" } });
  assert.equal(blockedToo.code, 2, blockedToo.stderr);
  assert.deepEqual(readdirSync(withoutLock), [], "하네스가 없는 폴더에는 아무것도 쓰지 않는다");
});
