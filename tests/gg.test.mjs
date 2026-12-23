import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

const harnessRoot = resolve(import.meta.dirname, "..");
const gg = join(harnessRoot, "bin", "gg.mjs");

function runGg(project, args, env = process.env) {
  return new Promise((resolvePromise) => {
    const child = spawn(process.execPath, [gg, ...args, "--project", project], { shell: false, windowsHide: true, env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("close", (code) => resolvePromise({ code, stdout, stderr }));
  });
}

function runCommand(command, args, cwd) {
  return new Promise((resolvePromise) => {
    const child = spawn(command, args, { cwd, shell: false, windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("close", (code) => resolvePromise({ code, stdout, stderr }));
  });
}

// 0.6 이상 체커의 결과에는 gate 가 있어야 한다(없으면 incomplete, 47차 M3) — 기본 보고서에 approved gate 를 둔다.
async function fakeCheckerEnvironment(report = { scanned_files: ["app.ts"], skipped_files: [], profile: "web-civil-service", summary: { finding_count: 0 }, gate: { verdict: "approved", reason: "", block_reasons: [], conditional_criteria: [], intel_gap: "" } }) {
  const directory = await mkdtemp(join(tmpdir(), "vibecode-harness-fake-gvskb-"));
  const scripts = join(directory, "Python", "Python313", "Scripts");
  await mkdir(scripts, { recursive: true });
  await copyFile(process.execPath, join(scripts, "gvskb.exe"));
  return {
    report,
    directory,
    env: { ...process.env, APPDATA: directory, GG_TEST_CHECKER_REPORT: JSON.stringify(report) }
  };
}

// 가짜 체커는 node 가 하위 명령 이름의 파일을 실행하는 구조다. 47차부터 하네스가 검사 전에
// `status --json` 으로 버전·위협정보 상태를 묻고 실패하면 `version` 으로 폴백하므로 둘 다 둔다.
async function writeFakeChecker(project) {
  await writeFile(join(project, "scan"), "process.stdout.write(process.env.GG_TEST_CHECKER_REPORT + '\\n');\n");
  await writeFile(join(project, "status"), "process.stdout.write(JSON.stringify({ version: process.env.GG_TEST_CHECKER_VERSION || '0.6.1', intel: { state: 'ok', as_of: '2026-11-03T00:00:00+00:00', age_days: 0, max_age_days: 2, missing: [], stale: [], signature: { required: false, trusted_keys: 1 } }, install_identity: { commit_id: 'fake' } }) + '\\n');\n");
  await writeFile(join(project, "version"), "process.stdout.write('vibecode-checker (gvskb) ' + (process.env.GG_TEST_CHECKER_VERSION || '0.6.1') + '\\n');\n");
}

async function removeTemporaryDirectory(directory) {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      await rm(directory, { recursive: true, force: true });
      return;
    } catch (error) {
      const retryable = error?.code === "EBUSY" || error?.code === "EPERM";
      if (!retryable || attempt === 5) throw error;
      await delay(100 * (attempt + 1));
    }
  }
}

async function makeProject({ runtime = "typescript_web", level = "L1", source = "export const add = (a, b) => a + b;\n", testSource = null } = {}) {
  const project = await mkdtemp(join(tmpdir(), "vibecode-harness-test-"));
  const init = await runGg(project, ["init", "--tools", "both", "--runtime", runtime, "--level", level]);
  assert.equal(init.code, 0, init.stderr || init.stdout);
  if (runtime !== "python_internal") {
    await writeFile(join(project, "package.json"), JSON.stringify({
      name: "harness-test",
      private: true,
      type: "module",
      scripts: { test: "node --test" }
    }, null, 2));
    await writeFile(join(project, runtime === "typescript_web" ? "app.ts" : "app.js"), source);
    if (testSource) {
      await writeFile(join(project, "app.test.js"), testSource);
    } else {
      await writeFile(join(project, "app.test.js"), "import test from 'node:test'; import assert from 'node:assert/strict'; test('works', () => assert.equal(1 + 1, 2));\n");
    }
  }
  return project;
}

async function withProject(factory, body) {
  const project = await factory();
  try { await body(project); } finally { await rm(project, { recursive: true, force: true }); }
}

test("init creates locked policy, adapters, and project evidence", async () => {
  await withProject(makeProject, async (project) => {
    const lock = JSON.parse(await readFile(join(project, ".vibecode-harness", "harness.lock.json"), "utf8"));
    assert.deepEqual(lock.allowed_languages, ["javascript", "typescript"]);
    assert.equal(lock.policy_profile, "typescript_web");
    assert.equal(lock.schema_version, 3);
    assert.match(await readFile(join(project, ".vibecode-harness", "policy", "policy-profiles.json"), "utf8"), /typescript_postgres/);
    assert.match(await readFile(join(project, ".vibecode-harness", "lib", "policy-engine.mjs"), "utf8"), /languageFailureForPath/);
    assert.match(await readFile(join(project, "AGENTS.md"), "utf8"), /vibecode-harness/);
    assert.match(await readFile(join(project, "CLAUDE.md"), "utf8"), /vibecode-harness/);
    assert.match(await readFile(join(project, ".claude", "settings.json"), "utf8"), /PreToolUse/);
    assert.match(await readFile(join(project, ".vibecode-harness", "bin", "gg.mjs"), "utf8"), /verifyCommand/);
    const localRunner = await runCommand(process.execPath, [join(project, ".vibecode-harness", "bin", "gg.mjs"), "doctor", "--project", project], project);
    assert.notEqual(localRunner.code, 70, localRunner.stderr || localRunner.stdout);
    assert.doesNotMatch(localRunner.stderr, /ERR_MODULE_NOT_FOUND/);
  });
});

test("init applies every supported tool adapter when all is selected", async () => {
  const project = await mkdtemp(join(tmpdir(), "vibecode-harness-all-tools-"));
  try {
    const init = await runGg(project, ["init", "--tools", "all", "--level", "L1"]);
    assert.equal(init.code, 0, init.stdout + init.stderr);
    const lock = JSON.parse(await readFile(join(project, ".vibecode-harness", "harness.lock.json"), "utf8"));
    assert.equal(lock.runtime_profile, "gg_standard");
    assert.deepEqual(lock.tools, ["codex", "claude-code", "claude-desktop", "chatgpt-codex-desktop", "lovable-github"]);
    assert.deepEqual(lock.allowed_languages, ["python", "javascript", "typescript"]);
    await writeFile(join(project, "worker.py"), "def ready():\n    return True\n");
    const PythonAllowed = await runGg(project, ["build"]);
    assert.equal(PythonAllowed.code, 0, PythonAllowed.stdout + PythonAllowed.stderr);
    await writeFile(join(project, "unsafe.go"), "package main\n");
    const GoBlocked = await runGg(project, ["build"]);
    assert.equal(GoBlocked.code, 10, GoBlocked.stdout + GoBlocked.stderr);
    assert.match(GoBlocked.stdout, /unsafe\.go/);
    await assert.rejects(stat(join(project, ".agents", "plugins", "vibecode-harness", "plugin.json")));
    assert.match(await readFile(join(project, "VIBECODE-LOVABLE.md"), "utf8"), /TypeScript/);
    assert.ok(await stat(join(project, ".github", "workflows", "vibecode-harness.yml")));
    const doctor = await runGg(project, ["doctor"]);
    assert.notEqual(doctor.code, 70, doctor.stdout + doctor.stderr);
    assert.doesNotMatch(doctor.stdout, /antigravity/i);
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("retired Antigravity cannot be selected for a new project", async () => {
  const project = await mkdtemp(join(tmpdir(), "vibecode-harness-retired-tool-"));
  try {
    const result = await runGg(project, ["init", "--tools", "antigravity", "--runtime", "gg_standard", "--level", "L1"]);
    assert.equal(result.code, 70, result.stdout + result.stderr);
    assert.match(result.stderr, /--tools/);
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("init --tools all produces exactly the five supported tools and no Antigravity keys or files", async () => {
  const project = await mkdtemp(join(tmpdir(), "vibecode-harness-five-tools-"));
  try {
    const init = await runGg(project, ["init", "--tools", "all", "--runtime", "gg_standard", "--level", "L1"]);
    assert.equal(init.code, 0, init.stdout + init.stderr);
    const lockText = await readFile(join(project, ".vibecode-harness", "harness.lock.json"), "utf8");
    const lock = JSON.parse(lockText);
    assert.deepEqual(lock.tools, ["codex", "claude-code", "claude-desktop", "chatgpt-codex-desktop", "lovable-github"]);
    assert.equal(Object.hasOwn(lock, "antigravity_hook_sha256"), false);
    assert.equal(Object.hasOwn(lock.managed_adapters, "antigravity_plugin"), false);
    assert.doesNotMatch(lockText, /antigravity/i);
    // 파일도 남지 않아야 한다 — 어댑터 사본, 훅, 플러그인 모두.
    const generated = [];
    async function walk(directory) {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (/antigravity/i.test(entry.name)) generated.push(path);
        if (entry.isDirectory()) await walk(path);
      }
    }
    await walk(project);
    assert.deepEqual(generated, []);
    await assert.rejects(stat(join(project, ".agents")));
    await assert.rejects(stat(join(project, ".vibecode-harness", "bin", "antigravity-pre-tool.mjs")));
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("configure adds and safely removes selected tool adapters", async () => {
  const project = await mkdtemp(join(tmpdir(), "vibecode-harness-configure-"));
  try {
    const init = await runGg(project, ["init", "--tools", "codex", "--runtime", "typescript_postgres", "--level", "L1"]);
    assert.equal(init.code, 0, init.stdout + init.stderr);
    const added = await runGg(project, ["configure", "--tools", "all"]);
    assert.equal(added.code, 0, added.stdout + added.stderr);
    let lock = JSON.parse(await readFile(join(project, ".vibecode-harness", "harness.lock.json"), "utf8"));
    assert.deepEqual(lock.tools, ["codex", "claude-code", "claude-desktop", "chatgpt-codex-desktop", "lovable-github"]);
    assert.match(await readFile(join(project, ".claude", "settings.json"), "utf8"), /claude-pre-tool/);

    const removed = await runGg(project, ["configure", "--remove", "claude,claude-desktop,chatgpt-desktop,lovable"]);
    assert.equal(removed.code, 0, removed.stdout + removed.stderr);
    lock = JSON.parse(await readFile(join(project, ".vibecode-harness", "harness.lock.json"), "utf8"));
    assert.deepEqual(lock.tools, ["codex"]);
    assert.doesNotMatch(await readFile(join(project, ".claude", "settings.json"), "utf8"), /claude-pre-tool/);
    assert.match(await readFile(join(project, "CLAUDE.md"), "utf8"), /vibecode-harness/);
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("update retires a managed legacy Antigravity adapter", async () => {
  const project = await mkdtemp(join(tmpdir(), "vibecode-harness-retired-antigravity-"));
  const plugin = join(project, ".agents", "plugins", "vibecode-harness");
  try {
    const init = await runGg(project, ["init", "--tools", "codex", "--runtime", "typescript_web", "--level", "L1"]);
    assert.equal(init.code, 0, init.stdout + init.stderr);
    await mkdir(plugin, { recursive: true });
    await writeFile(join(plugin, "plugin.json"), "{\"name\":\"existing-plugin\"}\n");
    const lockPath = join(project, ".vibecode-harness", "harness.lock.json");
    const lock = JSON.parse(await readFile(lockPath, "utf8"));
    lock.tools.push("google-antigravity");
    lock.antigravity_hook_sha256 = "legacy";
    lock.managed_adapters.antigravity_plugin = true;
    await writeFile(lockPath, JSON.stringify(lock, null, 2));
    await writeFile(join(project, ".vibecode-harness", "bin", "antigravity-pre-tool.mjs"), "legacy handler\n");
    await mkdir(join(project, ".vibecode-harness", "adapters", "antigravity"), { recursive: true });

    const update = await runGg(project, ["update"]);
    assert.equal(update.code, 0, update.stdout + update.stderr);
    const updated = JSON.parse(await readFile(lockPath, "utf8"));
    assert.equal(updated.tools.includes("google-antigravity"), false);
    assert.equal(updated.antigravity_hook_sha256, undefined);
    await assert.rejects(stat(plugin));
    await assert.rejects(stat(join(project, ".vibecode-harness", "bin", "antigravity-pre-tool.mjs")));
    await assert.rejects(stat(join(project, ".vibecode-harness", "adapters", "antigravity")));
    assert.match(update.stdout, /retired_adapters/);
    assert.equal(updated.managed_adapters.antigravity_plugin, undefined);
    // 지운 사실은 영수증에 남아야 한다 — 어느 파일을 하네스 소유로 보고 지웠는지가 근거다.
    const receipts = (await readdir(join(project, "evidence"))).filter((name) => name.endsWith("-legacy-adapter-removed.json"));
    assert.equal(receipts.length, 1, "legacy_adapter_removed 영수증이 정확히 한 장 있어야 한다");
    const receipt = JSON.parse(await readFile(join(project, "evidence", receipts[0]), "utf8"));
    assert.equal(receipt.kind, "legacy_adapter_removed");
    assert.equal(receipt.adapter, "google-antigravity");
    const removed = receipt.removed_files.map((item) => item.replace(/\\/g, "/"));
    assert.ok(removed.includes(".vibecode-harness/bin/antigravity-pre-tool.mjs"), JSON.stringify(removed));
    assert.ok(removed.includes(".vibecode-harness/adapters/antigravity"), JSON.stringify(removed));
    assert.ok(removed.includes(".agents/plugins/vibecode-harness"), JSON.stringify(removed));
    assert.deepEqual(receipt.manual_review_required, []);
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("an unowned retired Antigravity plugin blocks verification until manual cleanup", async () => {
  const project = await mkdtemp(join(tmpdir(), "vibecode-harness-retired-plugin-review-"));
  const plugin = join(project, ".agents", "plugins", "vibecode-harness");
  try {
    const init = await runGg(project, ["init", "--tools", "codex", "--runtime", "gg_standard", "--level", "L1"]);
    assert.equal(init.code, 0, init.stdout + init.stderr);
    await mkdir(plugin, { recursive: true });
    const lockPath = join(project, ".vibecode-harness", "harness.lock.json");
    const lock = JSON.parse(await readFile(lockPath, "utf8"));
    lock.tools.push("google-antigravity");
    await writeFile(lockPath, JSON.stringify(lock, null, 2));

    const update = await runGg(project, ["update"]);
    assert.equal(update.code, 0, update.stdout + update.stderr);
    const updated = JSON.parse(await readFile(lockPath, "utf8"));
    assert.deepEqual(updated.retired_adapters_pending_cleanup, ["google-antigravity"]);
    // 소유가 불분명한 플러그인은 자동 삭제되지 않고 그대로 남아야 한다.
    assert.ok(await stat(plugin));
    assert.match(update.stdout, /manual_plugin_review_required/);
    const receipts = (await readdir(join(project, "evidence"))).filter((name) => name.endsWith("-legacy-adapter-removed.json"));
    assert.equal(receipts.length, 1);
    const receipt = JSON.parse(await readFile(join(project, "evidence", receipts[0]), "utf8"));
    assert.deepEqual(receipt.removed_files, []);
    assert.deepEqual(receipt.manual_review_required.map((item) => item.replace(/\\/g, "/")), [".agents/plugins/vibecode-harness"]);
    const blocked = await runGg(project, ["build"]);
    assert.equal(blocked.code, 10, blocked.stdout + blocked.stderr);
    assert.match(blocked.stdout, /Retired Google Antigravity plugin remains/);
    // verify 도 같은 이유로 막혀야 한다 — build 만 막고 verify 가 통과하면 훅과 CI 가 열린다.
    const verifyBlocked = await runGg(project, ["verify"]);
    assert.equal(verifyBlocked.code, 10, verifyBlocked.stdout + verifyBlocked.stderr);
    assert.match(verifyBlocked.stdout, /Retired Google Antigravity plugin remains/);

    await rm(plugin, { recursive: true, force: true });
    const cleared = await runGg(project, ["update"]);
    assert.equal(cleared.code, 0, cleared.stdout + cleared.stderr);
    const clean = await runGg(project, ["build"]);
    assert.equal(clean.code, 0, clean.stdout + clean.stderr);
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("desktop integrations create a CI gate without overwriting project workflows", async () => {
  await withProject(
    async () => {
      const project = await mkdtemp(join(tmpdir(), "vibecode-harness-ci-"));
      const init = await runGg(project, ["init", "--tools", "codex,claude-desktop", "--runtime", "gg_standard", "--level", "L1"]);
      assert.equal(init.code, 0, init.stdout + init.stderr);
      return project;
    },
    async (project) => {
      const workflow = await readFile(join(project, ".github", "workflows", "vibecode-harness.yml"), "utf8");
      assert.match(workflow, /ubuntu-latest/);
      assert.match(workflow, /actions\/setup-node@v4/);
      assert.match(workflow, /actions\/setup-python@v5/);
      assert.match(workflow, /gg\.mjs verify/);
      await rm(join(project, ".github", "workflows", "vibecode-harness.yml"));
      const missingGate = await runGg(project, ["build"]);
      assert.equal(missingGate.code, 10, missingGate.stdout + missingGate.stderr);
      assert.match(missingGate.stdout, /pull-request policy workflow/);
    }
  );
});

test("init preserves an existing default Git pre-commit hook", async () => {
  await withProject(
    async () => {
      const project = await mkdtemp(join(tmpdir(), "vibecode-harness-git-hook-"));
      const git = await runCommand("git", ["init"], project);
      assert.equal(git.code, 0, git.stdout + git.stderr);
      await writeFile(join(project, ".git", "hooks", "pre-commit"), "#!/usr/bin/env sh\necho existing\n");
      const init = await runGg(project, ["init", "--tools", "codex", "--runtime", "typescript_web", "--level", "L1"]);
      assert.equal(init.code, 0, init.stdout + init.stderr);
      return project;
    },
    async (project) => {
      assert.equal(await readFile(join(project, ".git", "hooks", "pre-commit"), "utf8"), "#!/usr/bin/env sh\necho existing\n");
      const hookPath = await runCommand("git", ["config", "--get", "core.hooksPath"], project);
      assert.notEqual(hookPath.stdout.trim(), ".githooks");
    }
  );
});

test("build blocks a denied runtime invoked from npm scripts", async () => {
  await withProject(makeProject, async (project) => {
    await writeFile(join(project, "package.json"), JSON.stringify({
      name: "runtime-violation",
      private: true,
      scripts: { test: "node --test", compile: "go test ./..." }
    }, null, 2));
    const result = await runGg(project, ["build"]);
    assert.equal(result.code, 10, result.stdout + result.stderr);
    assert.match(result.stdout, /허용되지 않은 런타임/);
  });
});

test("build blocks a denied language file", async () => {
  await withProject(makeProject, async (project) => {
    await writeFile(join(project, "unsafe.go"), "package main\n");
    const result = await runGg(project, ["build"]);
    assert.equal(result.code, 10, result.stdout + result.stderr);
    assert.match(result.stdout, /허용되지 않은 Go/);
  });
});

test("build blocks tampered policy snapshots", async () => {
  await withProject(makeProject, async (project) => {
    const policyPath = join(project, ".vibecode-harness", "policy", "harness-core.yaml");
    await writeFile(policyPath, `${await readFile(policyPath, "utf8")}\n# modified\n`);
    const result = await runGg(project, ["build"]);
    assert.equal(result.code, 10, result.stdout + result.stderr);
    assert.match(result.stdout, /정책 파일이 초기화 이후 변경/);
  });
});

test("build blocks a tampered local runner", async () => {
  await withProject(makeProject, async (project) => {
    const runner = join(project, ".vibecode-harness", "bin", "gg.mjs");
    await writeFile(runner, `${await readFile(runner, "utf8")}\n// changed\n`);
    const result = await runGg(project, ["build"]);
    assert.equal(result.code, 10, result.stdout + result.stderr);
    assert.match(result.stdout, /프로젝트 실행기 사본이 변경/);
  });
});

test("build blocks an unreadable package policy as an integrity failure", async () => {
  await withProject(makeProject, async (project) => {
    const policyPath = join(project, ".vibecode-harness", "policy", "package-policy.json");
    await writeFile(policyPath, "{ invalid json\n");
    const result = await runGg(project, ["build"]);
    assert.equal(result.code, 10, result.stdout + result.stderr);
    assert.match(result.stdout, /패키지 정책/);
  });
});

test("verify blocks a failing user test", async () => {
  await withProject(
    () => makeProject({ testSource: "import test from 'node:test'; import assert from 'node:assert/strict'; test('fails', () => assert.equal(1, 2));\n" }),
    async (project) => {
      const result = await runGg(project, ["verify", "--skip-checker", "--run-tests"]);
      assert.equal(result.code, 30, result.stdout + result.stderr);
    assert.match(result.stdout, /"status": "blocked"/);
    assert.match(result.stdout, /"status": "failed"/);
    }
  );
});

test("verify does not let a skipped checker pass", async () => {
  await withProject(makeProject, async (project) => {
    const result = await runGg(project, ["verify", "--local-checker", "--skip-checker", "--run-tests"]);
    assert.equal(result.code, 41, result.stdout + result.stderr);
    assert.match(result.stdout, /incomplete/);
    assert.match(result.stdout, /통과한 것으로 처리하지 않습니다/);
  });
});

// 0.4.0(04a 0-1) — 시험을 '실행하지 않은 것'은 차단(30)이 아니라 안내다. 같은 뜻의 단정: 명시 없이는 프로젝트 코드를
// 실행하지 않고(confirmation_required), 그 사실이 출력에 보인다. 시험 '실패'만 30 이다(위 시험).
test("verify requires an explicit decision before it executes project tests", async () => {
  await withProject(makeProject, async (project) => {
    const result = await runGg(project, ["verify", "--skip-checker"]);
    assert.equal(result.code, 0, result.stdout + result.stderr);
    const out = JSON.parse(result.stdout);
    assert.equal(out.test.status, "confirmation_required");
    assert.match(out.test.reason, /테스트 실행은 프로젝트 코드를 실행합니다/);
    assert.ok(out.advisories.some((line) => /--run-tests 로 명시/.test(line)), JSON.stringify(out.advisories));
  });
});

test("verify reports (does not block) test skipping above L1", async () => {
  await withProject(() => makeProject({ level: "L2" }), async (project) => {
    const start = await runGg(project, ["start", "--brief", "민원 안내 화면을 만듭니다."]);
    assert.equal(start.code, 0, start.stdout + start.stderr);
    const design = await runGg(project, ["design", "--database", "no", "--admin", "no", "--external-api", "no", "--confirm"]);
    assert.equal(design.code, 0, design.stdout + design.stderr);
    // 0.4.0 — L2 에서 --no-tests 는 받아들이지 않지만(시험 상태 blocked) verify 를 막지는 않고 안내한다.
    const result = await runGg(project, ["verify", "--no-tests", "--skip-checker"]);
    assert.equal(result.code, 0, result.stdout + result.stderr);
    const out = JSON.parse(result.stdout);
    assert.equal(out.test.status, "blocked");
    assert.ok(out.advisories.some((line) => /L2 이상에서는 --no-tests/.test(line)), JSON.stringify(out.advisories));
  });
});

test("verify treats an empty source scan as incomplete", async () => {
  await withProject(
    async () => {
      const project = await mkdtemp(join(tmpdir(), "vibecode-harness-empty-"));
      const init = await runGg(project, ["init", "--tools", "codex", "--runtime", "typescript_web", "--level", "L1"]);
      assert.equal(init.code, 0, init.stderr || init.stdout);
      return project;
    },
    async (project) => {
      const result = await runGg(project, ["verify", "--local-checker", "--no-tests"]);
      assert.equal(result.code, 41, result.stdout + result.stderr);
      assert.match(result.stdout, /incomplete/);
    }
  );
});

test("verify allows a complete clean scan to continue development but keeps release review required", async () => {
  await withProject(makeProject, async (project) => {
    const checker = await fakeCheckerEnvironment();
    try {
      await writeFakeChecker(project);
      const result = await runGg(project, ["verify", "--local-checker", "--run-tests"], checker.env);
      assert.equal(result.code, 0, result.stdout + result.stderr);
      assert.match(result.stdout, /review_required/);
      assert.match(result.stdout, /커밋은 가능하지만/);
    } finally {
      await removeTemporaryDirectory(checker.directory);
    }
  });
});

test("verify treats declared dependencies without a completed audit as incomplete", async () => {
  await withProject(makeProject, async (project) => {
    await writeFile(join(project, "package.json"), JSON.stringify({
      name: "dependency-audit-test", private: true, type: "module", scripts: { test: "node --test" }, dependencies: { zod: "3.24.0" }
    }));
    const checker = await fakeCheckerEnvironment({
      scanned_files: ["app.ts"], skipped_files: [], profile: "web-civil-service", summary: { finding_count: 0 },
      dependency_audit: { audits: [{ verdict: "unparsed", requires_review: true, parsed_count: 0 }] }
    });
    try {
      await writeFakeChecker(project);
      const result = await runGg(project, ["verify", "--local-checker", "--run-tests"], checker.env);
      assert.equal(result.code, 41, result.stdout + result.stderr);
      assert.match(result.stdout, /의존성 감사를 완료하지 못했습니다/);
    } finally {
      await removeTemporaryDirectory(checker.directory);
    }
  });
});

test("start and design create user-facing planning artifacts without overwriting them", async () => {
  await withProject(makeProject, async (project) => {
    const start = await runGg(project, ["start", "--brief", "반복 업무 처리 현황을 확인하는 내부 도구"]);
    assert.equal(start.code, 0, start.stdout + start.stderr);
    const design = await runGg(project, ["design", "--database", "no", "--admin", "no", "--external-api", "no", "--confirm"]);
    assert.equal(design.code, 0, design.stdout + design.stderr);
    assert.equal(JSON.parse(design.stdout).planning.review, "unconfirmed");
    await assert.rejects(stat(join(project, "evidence/design/visual-review-receipt.json")), { code: "ENOENT" });
    const confirmed = await runGg(project, ["design", "--confirm"]);
    assert.equal(JSON.parse(confirmed.stdout).planning.review, "confirmed");
    assert.match(await readFile(join(project, "evidence", "feature-brief.md"), "utf8"), /반복 업무/);
    assert.match(await readFile(join(project, "evidence", "design", "data-and-admin-decision.md"), "utf8"), /관리자/);
    assert.match(await readFile(join(project, "evidence", "design", "visual-review-receipt.json"), "utf8"), /html_prototype/);
  });
});

test("업무 질문은 빈칸만 안내하고 변경된 요약·시안·결정을 구분한다", async () => {
  await withProject(() => makeProject({ level: "L2" }), async project => {
    async function invoke(...args) {
      const response = await runGg(project, args);
      assert.equal(response.code, 0, response.stderr);
      return JSON.parse(response.stdout);
    }
    const start = await invoke("start", "--brief", "미제출 목록 대조", "--security", "외부 전송 없음");
    assert.deepEqual(start.requirements.missing, ["입력", "출력", "완료 기준"]);
    assert.equal(start.requirements.next_question, null);
    assert.notEqual((await runGg(project, ["start", "--brief", "교체"])).code, 0);
    const edited = (await readFile(start.artifact, "utf8")) + "- 입력: 가상 목록\n- 출력: <script>합성</script>\n- 완료 기준: 미제출 1곳\n";
    await writeFile(start.artifact, edited);
    assert.equal((await invoke("start", "--check")).requirements.status, "recorded");
    const design = await invoke("design", "--database", "no", "--admin", "yes", "--external-api", "no");
    const files = design.artifacts;
    const html = await readFile(files.prototype, "utf8");
    assert.match(html, /미제출 1곳 · 다팀/);
    assert.match(html, /관리 화면/);
    assert.match(html, /&lt;script&gt;/);
    assert.doesNotMatch(html, /<script>/);
    assert.equal((await invoke("design", "--request-changes", "목록 순서 변경")).planning.review, "changes_requested");
    await writeFile(files.prototype, html + "\n<!-- 담당자 수정 -->");
    assert.equal((await invoke("build")).planning.review, "stale");
    const confirmation = await invoke("design", "--confirm");
    assert.equal(confirmation.status, "design_confirmed");
    assert.equal(confirmation.planning.review, "confirmed");
    assert.match(await readFile(files.prototype, "utf8"), /담당자 수정/);
    assert.equal(JSON.parse(await readFile(files.decision, "utf8")).admin, "yes");
    const receipt = JSON.parse(await readFile(files.visual_review, "utf8"));
    assert.equal(receipt.artifact.relative_path, "evidence/design/screen-prototype.html");
    assert.match(receipt.artifact.sha256, /^[a-f0-9]{64}$/);
    assert.equal(receipt.outcome, "confirmed");
    await writeFile(start.artifact, edited + "\n기준 변경");
    assert.equal((await invoke("verify")).planning.review, "stale");
    await writeFile(start.artifact, edited);
    assert.equal((await invoke("design", "--database", "yes")).planning.review, "stale");
    await writeFile(files.visual_review, "{");
    assert.equal((await invoke("verify")).planning.review, "invalid");
    assert.equal(await readFile(files.visual_review, "utf8"), "{");
  });
});

test("설계 입력과 수정 의견의 민감값 거부 및 기존 파일 보존", async () => {
  await withProject(makeProject, async project => {
    for (const field of ["input", "output", "criteria", "security"]) {
      const bad = await runGg(project, ["start", "--brief", "합성 사례", "--" + field + "=token=synthetic-value"]);
      assert.equal(bad.code, 70);
      assert.doesNotMatch(bad.stdout + bad.stderr, /synthetic-value/);
    }
    const start = await runGg(project, ["start", "--brief", "행 변환"]);
    const plan = JSON.parse((await runGg(project, ["design", "--no-ui"])).stdout);
    assert.equal(plan.type, "convert");
    const original = await readFile(plan.scenario, "utf8");
    assert.match(original, /변환 2행/);
    await writeFile(plan.scenario, original + "기준 보완");
    const invalid = await runGg(project, ["design", "--no-ui", "--request-changes", "token=synthetic-value"]);
    assert.equal(invalid.code, 70);
    assert.doesNotMatch(invalid.stdout + invalid.stderr, /synthetic-value/);
    assert.equal((await runGg(project, ["design", "--no-ui", "--confirm"])).code, 0);
    assert.match(await readFile(plan.scenario, "utf8"), /기준 보완/);
    await writeFile(JSON.parse(start.stdout).artifact, "token=synthetic-value");
    assert.equal((await runGg(project, ["design", "--no-ui"])).code, 70);
    assert.equal((await runGg(project, ["start", "--check"])).code, 70);
  });
});

test("검증 안내는 생략·미구성·미실행·0건과 실제 시험 결과를 구분한다", async () => {
  for (const [source, expected, label, exit] of [
    ["", "unverified", "미확인", 0],
    ["import test from 'node:test'; test.skip('skip', () => {});", "skipped", "생략", 0],
    ["import test from 'node:test'; test('yes', () => {}); test.skip('skip', () => {});", "partial", "일부 생략", 0],
    ["import test from 'node:test'; test('yes', () => {});", "passed", "통과", 0],
    ["import test from 'node:test'; test('no', () => { throw Error('sample'); });", "failed", "실패", 30]
  ]) {
    await withProject(makeProject, async project => {
      if (!source) await rm(join(project, "app.test.js"));
      else await writeFile(join(project, "app.test.js"), source);
      const run = await runGg(project, ["verify", "--run-tests"]);
      assert.equal(run.code, exit, run.stderr || run.stdout);
      const out = JSON.parse(run.stdout);
      assert.equal(out.test.status, expected, run.stdout);
      assert.ok(out.summary.tests[0].includes(label));
      assert.match(out.summary.release, /담당자 검토/);
      assert.deepEqual(JSON.parse(await readFile(out.receipt, "utf8")).summary, out.summary);
    });
  }
  await withProject(makeProject, async project => {
    const verify = async (...args) => JSON.parse((await runGg(project, ["verify", ...args])).stdout);
    assert.match((await verify()).summary.tests[0], /미실행/);
    assert.match((await verify("--hook")).summary.tests[0], /미실행/);
    assert.match((await verify("--no-tests")).summary.tests[0], /생략/);
    await writeFile(join(project, "package.json"), "{}");
    assert.match((await verify()).summary.tests[0], /미구성/);
    await writeFile(join(project, ".vibecode-harness/lib/planning.mjs"), "// modified");
    const blocked = await verify();
    assert.equal(blocked.status, "blocked");
    assert.match(blocked.summary.tests[0], /미실행/);
  });
});

test("start does not save a brief that resembles personal or secret data", async () => {
  await withProject(makeProject, async (project) => {
    const result = await runGg(project, ["start", "--brief", "담당자 hong@example.go.kr의 token=not-a-real-token 값을 사용합니다."]);
    assert.equal(result.code, 70, result.stdout + result.stderr);
    assert.match(result.stderr, /개인정보 또는 비밀값/);
    await assert.rejects(readFile(join(project, "evidence", "feature-brief.md"), "utf8"));
  });
});

// 0.4.0 — 기획·설계는 안내다. 예전 단정(설계 증적 없으면 build exit 10)을 같은 뜻의 안내 단정으로 바꿨다:
// 빠진 설계 증적은 advisories 로 반드시 보이고, 기록하면 사라진다. 막지는 않는다.
test("L2 build reports a missing visual design as an advisory, not a block", async () => {
  await withProject(() => makeProject({ level: "L2" }), async (project) => {
    const before = await runGg(project, ["build"]);
    assert.equal(before.code, 0, before.stdout + before.stderr);
    const beforeOut = JSON.parse(before.stdout);
    assert.equal(beforeOut.status, "ready");
    assert.ok(beforeOut.advisories.some(line => line.includes("업무 요약")));
    assert.ok(!beforeOut.advisories.some(line => line.includes("화면 시안")));
    assert.deepEqual(beforeOut.failures, []);
    assert.equal((await runGg(project, ["start", "--brief", "제출 현황", "--input", "가상 자료", "--output", "완료 수",
      "--criteria", "합성 자료 두 건 집계", "--security", "외부 전송 없음"])).code, 0);
    assert.equal((await runGg(project, ["design", "--database", "no", "--admin", "no", "--external-api", "no"])).code, 0);
    assert.equal((await runGg(project, ["design", "--confirm"])).code, 0);
    const after = await runGg(project, ["build"]);
    assert.equal(after.code, 0, after.stdout + after.stderr);
    assert.deepEqual(JSON.parse(after.stdout).advisories, []);
  });
});

test("L2 verify does not block on missing planning evidence — it lists advisories", async () => {
  await withProject(() => makeProject({ level: "L2" }), async (project) => {
    const result = await runGg(project, ["verify", "--run-tests"]);
    assert.equal(result.code, 0, result.stdout + result.stderr);
    const out = JSON.parse(result.stdout);
    assert.equal(out.status, "ready_for_portal_scan");
    assert.equal(out.design_failures, undefined, "설계 증적은 더 이상 차단 사유 목록이 아니다");
    assert.equal(out.advisories.length, 1);
    assert.match(out.advisories[0], /업무 요약/);
    // 정책 위반은 여전히 막고, 그때도 안내는 함께 실린다.
    await writeFile(join(project, "unsafe.go"), "package main\n");
    const blocked = await runGg(project, ["verify", "--run-tests"]);
    assert.equal(blocked.code, 10, blocked.stdout + blocked.stderr);
    assert.deepEqual(JSON.parse(blocked.stdout).advisories, out.advisories);
  });
});

test("package check blocks a locally denied package before registry access", async () => {
  await withProject(makeProject, async (project) => {
    const result = await runGg(project, ["package", "check", "--ecosystem", "npm", "--name", "firebase", "--version", "10.0.0"]);
    assert.equal(result.code, 20, result.stdout + result.stderr);
    assert.match(result.stdout, /기관 기본 차단 패키지/);
  });
});

test("init merges a valid existing Claude settings file and preserves a backup", async () => {
  const project = await mkdtemp(join(tmpdir(), "vibecode-harness-settings-"));
  try {
    await mkdir(join(project, ".claude"), { recursive: true });
    await writeFile(join(project, "CLAUDE.md"), "existing instructions\n");
    await writeFile(join(project, ".claude", "settings.json"), "{}\n");
    const init = await runGg(project, ["init", "--tools", "claude", "--runtime", "typescript_web", "--level", "L1"]);
    assert.equal(init.code, 0, init.stdout + init.stderr);
    assert.match(await readFile(join(project, ".claude", "settings.json"), "utf8"), /claude-pre-tool/);
    const backups = await readdir(join(project, ".vibecode-harness", "backups"));
    assert.equal(backups.length, 1);
  } finally { await rm(project, { recursive: true, force: true }); }
});

test("release always requires human review", async () => {
  await withProject(makeProject, async (project) => {
    const result = await runGg(project, ["release"]);
    assert.equal(result.code, 42, result.stdout + result.stderr);
    assert.match(result.stdout, /review_required/);
    assert.match(await readFile(join(project, "evidence", "release-manifest.json"), "utf8"), /사람 검토/);
  });
});

test("화면 없는 업무에는 합성 입출력 시나리오와 설치된 질문집을 제공한다", async () => {
  await withProject(() => makeProject({ level: "L2" }), async (project) => {
    for (const tool of [".claude", ".codex"]) {
      assert.match(await readFile(join(project, tool, "vibecode-harness.md"), "utf8"), /no-ui/);
    }
    assert.match(await readFile(join(project, ".vibecode-harness", "policy", "design-discovery.yaml"), "utf8"), /no_ui_outputs/);
    assert.equal((await runGg(project, ["start", "--brief", "공개 합성 행 집계"])).code, 0);
    assert.equal((await runGg(project, ["design", "--no-ui"])).code, 0);
    const dir = join(project, "evidence", "design");
    assert.match(await readFile(join(dir, "input-output.md"), "utf8"), /기대 결과/);
    await assert.rejects(stat(join(dir, "screen-prototype.html")), { code: "ENOENT" });
    const verified = await runGg(project, ["verify"]);
    assert.equal(verified.code, 0);
    assert.doesNotMatch(verified.stdout, /HTML 화면 시안을 확인/);
  });
});

test("미등록 프로젝트는 검색 범위를 넓히지 않고 판정 불가로 안내한다", async () => {
  await withProject(() => mkdtemp(join(tmpdir(), "harness-unregistered-")), async (project) => {
    const result = await runGg(project, ["verify"]);
    assert.equal(result.code, 41);
    assert.equal(JSON.parse(result.stdout).status, "not_initialized");
    await assert.rejects(stat(join(project, ".vibecode-harness")), { code: "ENOENT" });
  });
});

test("재귀 표식은 검증 성공을 반환하지 않는다", async () => {
  await withProject(makeProject, async (project) => {
    const result = await runGg(project, ["verify", "--hook"], { ...process.env, GG_VERIFY_RUNNING: "1" });
    assert.equal(result.code, 41);
    assert.equal(JSON.parse(result.stdout).status, "incomplete");
  });
});

test("민감한 진단 문자열을 가려도 정책 차단과 영수증은 보존한다", async () => {
  await withProject(makeProject, async (project) => {
    const marker = "synthetic@example.invalid";
    await writeFile(join(project, marker + ".go"), "package demo");
    const result = await runGg(project, ["verify"]);
    assert.equal(result.code, 10);
    const output = JSON.parse(result.stdout);
    assert.equal(output.status, "blocked");
    assert.ok(!result.stdout.includes(marker));
    const receipt = await readFile(output.receipt, "utf8");
    assert.ok(!receipt.includes(marker));
    assert.match(receipt, /민감정보 가림/);
  });
});

test("구버전 합성 프로젝트는 갱신 전 차단하고 갱신 후 모든 실행 모듈과 원래 업무 기록을 보존한다", async () => {
  await withProject(makeProject, async project => {
    const dir = join(project, ".vibecode-harness");
    const path = join(dir, "harness.lock.json");
    const lock = JSON.parse(await readFile(path, "utf8"));
    const modules = [["planning", "planning"], ["test-results", "test_results"], ["pc-policy", "pc_policy"]];
    delete lock.delivery_target;
    for (const [file, field] of modules) {
      await rm(join(dir, "lib", file + ".mjs"));
      delete lock[field + "_sha256"];
    }
    lock.harness_version = "0.4.0";
    const oldRunner = "// previous synthetic runner\n";
    lock.runner_sha256 = createHash("sha256").update(oldRunner).digest("hex");
    await writeFile(join(dir, "bin/gg.mjs"), oldRunner);
    await writeFile(path, JSON.stringify(lock));
    const legacy = join(project, "evidence", "design");
    await mkdir(legacy, { recursive: true });
    const brief = "# 업무 기능 요약\n\n합성 목록 비교\n\n## 합의한 내용\n\n- 필요한 결과와 완료 기준\n";
    const decision = { project_id: lock.project_id, schema_version: 1, visual_interface: "html_prototype", database: "no", admin: "no", external_api: "no" };
    const receipt = JSON.stringify({ project_id: lock.project_id, schema_version: 1, reviewed_at: new Date().toISOString(),
      review_kind: "html_prototype", prototype: "evidence/design/screen-prototype.html", decision });
    await writeFile(join(project, "evidence/feature-brief.md"), brief);
    await writeFile(join(legacy, "design-decision.json"), JSON.stringify(decision));
    await writeFile(join(legacy, "screen-prototype.html"), "<main>합성 기존 화면</main>");
    await writeFile(join(legacy, "visual-review-receipt.json"), receipt);
    const blocked = await runGg(project, ["verify"]);
    assert.equal(blocked.code, 10);
    assert.match(blocked.stdout, /gg update/);
    const update = await runGg(project, ["update"]);
    assert.equal(update.code, 0, update.stderr);
    const refreshed = JSON.parse(await readFile(path, "utf8"));
    for (const [file, field] of modules) {
      const content = await readFile(join(dir, "lib", file + ".mjs"));
      assert.deepEqual(content, await readFile(join(harnessRoot, "lib", file + ".mjs")));
      assert.equal(createHash("sha256").update(content).digest("hex"), refreshed[field + "_sha256"]);
    }
    const copy = await runCommand(process.execPath, [join(dir, "bin/gg.mjs"), "verify", "--project", project, "--hook"], project);
    assert.equal(copy.code, 0, copy.stderr || copy.stdout);
    assert.equal(JSON.parse(copy.stdout).planning.review, "legacy");
    assert.equal((await runGg(project, ["design"])).code, 0);
    assert.equal(await readFile(join(legacy, "visual-review-receipt.json"), "utf8"), receipt);
    assert.equal(await readFile(join(legacy, "screen-prototype.html"), "utf8"), "<main>합성 기존 화면</main>");
    assert.equal(await readFile(join(project, "evidence/feature-brief.md"), "utf8"), brief);
    delete refreshed.planning_sha256;
    await writeFile(path, JSON.stringify(refreshed));
    assert.equal((await runGg(project, ["verify"])).code, 10);
    assert.equal((await runGg(project, ["update"])).code, 0);
    await writeFile(join(dir, "lib/test-results.mjs"), "// changed");
    assert.equal((await runGg(project, ["verify"])).code, 10);
  });
});

test("자유 설명과 불확실성은 그대로 남기고 설계 조건이 달라져도 수정 의견을 잃지 않는다", async () => {
  await withProject(() => makeProject({level:"L2"}), async project => {
    const call = async (...args) => {
      const run = await runGg(project, args);
      assert.equal(run.code, 0, run.stderr);
      return JSON.parse(run.stdout);
    };
    const brief = "가상 목록 비교\n- 출력: a=b=c\n외부 연계는 잘 모르겠음";
    const start = await call("start", "--brief=" + brief);
    assert.equal(start.requirements.status, "uncertain");
    assert.equal(start.requirements.next_question, null);
    assert.ok((await readFile(start.artifact, "utf8")).includes("> - 출력: a=b=c"));
    assert.notEqual((await runGg(project, ["start", "--check", "--input", "무시 금지"])).code, 0);
    const first = await call("design", "--no-ui", "--request-changes", "누락된 항목 먼저");
    assert.equal(first.planning.pending_changes, true);
    const second = await call("design", "--database", "no", "--request-changes", "중복 제외");
    assert.equal(second.planning.no_ui, true);
    assert.equal(second.planning.pending_changes, true);
    const dir = join(project, "evidence", "design");
    const notes = await Promise.all((await readdir(dir)).filter(f => f.startsWith("visual-review")).map(async f =>
      JSON.parse(await readFile(join(dir, f), "utf8")).decision_summary));
    assert.deepEqual(notes.sort(), ["누락된 항목 먼저", "중복 제외"].sort());
    assert.equal((await call("design", "--confirm")).status, "confirmation_not_recorded");
    await assert.rejects(stat(join(dir, "screen-prototype.html")), {code:"ENOENT"});
    const verify = await call("verify");
    assert.deepEqual(JSON.parse(await readFile(verify.receipt,"utf8")).planning, verify.planning);
    assert.doesNotMatch(JSON.stringify(verify), /a=b=c|중복 제외/);
  });
});

test("기존 시안에 변경한 요구를 다시 결속하거나 확인하지 않는다", async () => {
  await withProject(makeProject, async project => {
    const invoke = async (...args) => JSON.parse((await runGg(project, args)).stdout);
    const start = await invoke("start", "--brief", "합성 행을 두 개로 변환");
    assert.equal(start.requirements.next_question, null);
    const design = await invoke("design", "--confirm");
    assert.equal(design.status, "confirmation_not_recorded");
    assert.equal((await invoke("design", "--confirm")).planning.review, "confirmed");
    const old = await readFile(design.artifacts.visual_review, "utf8");
    await writeFile(start.artifact, "합성 행을 세 개로 변환");
    await invoke("design");
    const result = await invoke("design", "--confirm");
    assert.equal(result.planning.review, "stale");
    assert.equal(result.status, "confirmation_not_recorded");
    assert.equal(await readFile(design.artifacts.visual_review, "utf8"), old);
    await writeFile(design.artifacts.prototype, "<main>세 개로 변환</main>");
    assert.equal((await invoke("design","--confirm")).planning.review, "confirmed");
  });
});

test("Node 내장 TypeScript 실행은 업무 시험만 확인한다", { skip: !process.features.typescript }, async () => {
  await withProject(makeProject, async project => {
    await rm(join(project,"app.test.js"));
    await writeFile(join(project,"app.test.ts"), [
      'import test from "node:test";', 'import assert from "node:assert/strict";',
      'const total = (rows: number[]): number => rows.reduce((a, b) => a + b, 0);',
      'test("synthetic sum", () => assert.equal(total([2, 3]), 5));'
    ].join("\n"));
    const result = await runGg(project, ["verify", "--run-tests"]);
    assert.equal(result.code, 0, result.stderr);
    const out = JSON.parse(result.stdout);
    assert.equal(out.test.counts.passed, 1);
    assert.equal(out.test.status, "passed");
    assert.equal(out.checker.status, "server_scan_required");
    assert.equal(out.summary.typecheck, "TypeScript 타입 검사 미실행");
  });
});

test("새 확인 기록은 공통 정책의 필드를 갖추고 1.0 기록은 재승인하지 않는다", async () => {
  const schema = JSON.parse(await readFile(join(harnessRoot, "templates/visual-review-receipt.schema.json"), "utf8"));
  const policy = await readFile(join(harnessRoot, "shared/policies/design-discovery.yaml"), "utf8");
  const required = policy.match(/required_fields: \[([^\]]+)\]/)[1].split(", ");
  await withProject(makeProject, async project => {
    const invoke = async (...args) => {
      const run = await runGg(project,args);
      assert.equal(run.code, 0, run.stderr);
      return JSON.parse(run.stdout);
    };
    await invoke("start", "--brief", "가상 제출 현황 화면");
    const design = await invoke("design");
    await invoke("design","--confirm");
    const path = design.artifacts.visual_review;
    const first = await readFile(path, "utf8");
    const receipt = JSON.parse(first);
    for (const key of required) {
      assert.ok(schema.oneOf.find(v => v.properties.schema_version.const === "1.1").required.includes(key));
      assert.ok(Object.hasOwn(receipt,key));
    }
    assert.deepEqual(receipt.reviewed_screens, ["screen-prototype.html"]);
    await invoke("design","--confirm");
    assert.equal(await readFile(path,"utf8"), first);
    await writeFile(path, JSON.stringify({...receipt, review_kind:"cli_io_example"}));
    assert.equal((await invoke("verify")).planning.review, "stale");
    const legacy = JSON.stringify({ schema_version:"1.0", reviewed_at:receipt.reviewed_at,
      review_kind:receipt.review_kind, artifact:receipt.artifact, outcome:"approved" });
    await writeFile(path, legacy);
    assert.equal((await invoke("design")).planning.review, "legacy");
    assert.equal(await readFile(path,"utf8"),legacy);
  });
});

test("Node 단일 프로필의 원문·허가되지 않은 시험 명령은 검증 자료에 담지 않는다", async () => {
  const marker = "PRIVATE_SYNTHETIC_NODE_TEXT";
  await withProject(makeProject, async project => {
    await writeFile(join(project, "app.test.js"), "import test from 'node:test'; test('case', () => {console.error('" + marker + "'); throw Error('" + marker + "');});");
    for (const blockedScript of [false,true]) {
      if (blockedScript) await writeFile(join(project,"package.json"),JSON.stringify({scripts:{test:"echo " + marker}}));
      const run = await runGg(project, ["verify", "--run-tests"]);
      const out = JSON.parse(run.stdout);
      const saved = await readFile(out.receipt, "utf8");
      assert.equal(run.code, blockedScript ? 0 : 30);
      assert.equal(out.test.status, blockedScript ? "blocked" : "failed");
      assert.ok(out.test.reason);
      assert.equal((run.stdout + run.stderr + saved).includes(marker), false);
    }
  });
});
