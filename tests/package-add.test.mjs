import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, link, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test, { after, before } from "node:test";

/**
 * 0.4.0 — gg package add · gg package baseline (04 2절 + 04a 5절).
 *
 * 실제 레지스트리에 접속하지 않고 실제 패키지를 설치하지 않는다. 세 가지를 가짜로 세운다.
 *  - 체커: node 를 gvskb.exe 자리에 두고 프로젝트의 `scan`·`status` 파일이 하위 명령 역할(checker-contract-0.6 방식).
 *    가짜 scan 은 넘겨받은 임시 폴더의 잠금·고정 목록을 읽어 checks[] 를 만들고, gate 는 환경변수로 정한다.
 *  - npm: node 를 복사한 폴더에 `node_modules/npm/bin/npm-cli.js` 를 둔다. gg 는 실행 중인 node 옆의 npm-cli.js 를
 *    쓰므로, 이 node 로 gg 를 띄우면 가짜 npm 이 불린다. 받은 인자를 기록하고 정해 둔 잠금 파일을 내놓는다.
 *  - pip: 프로젝트 `.venv/Scripts/pip.exe` 자리에 node 를 두고, 프로젝트의 `install` 파일이 pip 역할을 한다.
 */

const harnessRoot = resolve(import.meta.dirname, "..");
const gg = join(harnessRoot, "bin", "gg.mjs");
const isWindows = process.platform === "win32";
let fixture;

async function linkOrCopy(source, target) {
  try { await link(source, target); } catch { await copyFile(source, target); }
}

const FAKE_NPM = `const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
if (process.env.GG_TEST_NPM_LOG) fs.appendFileSync(process.env.GG_TEST_NPM_LOG, JSON.stringify({ args, cwd: process.cwd(), ignore_scripts: process.env.npm_config_ignore_scripts }) + "\\n");
if (args[0] === "install") {
  const spec = args[1];
  const at = spec.lastIndexOf("@");
  const name = spec.slice(0, at);
  const version = spec.slice(at + 1);
  const manifestPath = path.join(process.cwd(), "package.json");
  const manifest = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, "utf8")) : { name: "x", version: "0.0.0" };
  const group = args.includes("--save-dev") ? "devDependencies" : "dependencies";
  manifest[group] = { ...(manifest[group] || {}), [name]: version };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\\n");
  fs.writeFileSync(path.join(process.cwd(), "package-lock.json"), process.env.GG_TEST_NPM_LOCK || "{}");
  process.exitCode = Number(process.env.GG_TEST_NPM_RESOLVE_EXIT || 0);
} else if (args[0] === "ci") {
  process.exitCode = Number(process.env.GG_TEST_NPM_CI_EXIT || 0);
} else if (args[0] === "rebuild") {
  process.exitCode = Number(process.env.GG_TEST_NPM_REBUILD_EXIT || 0);
}
`;

// 가짜 체커 scan — 넘겨받은 폴더의 잠금·고정 목록에서 checks[] 를 만든다. gate 는 GG_TEST_GATE, 패키지별 덮어쓰기는 GG_TEST_CHECKS.
const FAKE_SCAN = `import("node:fs").then((fs) => {
  const dir = process.argv[2];
  const log = process.env.GG_TEST_SCAN_LOG;
  const files = fs.readdirSync(dir);
  if (log) fs.appendFileSync(log, JSON.stringify({ args: process.argv.slice(2), files }) + "\\n");
  const checks = [];
  const push = (ecosystem, name, version) => checks.push({ name, version, ecosystem, checked: true, verdict: "checked_clean", vulnerability_count: 0, in_kev: false, ...((JSON.parse(process.env.GG_TEST_CHECKS || "{}"))[name] || {}) });
  if (files.includes("package-lock.json")) {
    const lock = JSON.parse(fs.readFileSync(dir + "/package-lock.json", "utf8"));
    for (const [key, entry] of Object.entries(lock.packages || {})) if (key) push("npm", key.slice(key.lastIndexOf("node_modules/") + 13), entry.version);
  } else if (files.includes("package.json")) {
    const manifest = JSON.parse(fs.readFileSync(dir + "/package.json", "utf8"));
    for (const [name, version] of Object.entries(manifest.dependencies || {})) push("npm", name, version);
  }
  for (const file of files.filter((f) => /^requirements.*\\.txt$/.test(f))) {
    for (const line of fs.readFileSync(dir + "/" + file, "utf8").replace(/\\\\\\r?\\n/g, " ").split(/\\r?\\n/)) {
      const m = line.trim().match(/^([A-Za-z0-9._-]+)==([^\\s]+)/);
      if (m) push("pypi", m[1], m[2]);
    }
  }
  const gate = { verdict: "approved", reason: "조치할 항목이 없습니다.", complete: true, blocked_dependency: false, blocked_source: false, block_reasons: [], conditional_criteria: [], dependency_unchecked: 0, dependency_vulnerable: 0, dependency_not_found: 0, intel_gap: "", malicious_possible: [], ...JSON.parse(process.env.GG_TEST_GATE || "{}") };
  process.stdout.write(JSON.stringify({ schema_version: 1, engine_version: "0.6.7", scanned_files: files, summary: { finding_count: 0 }, dependency_check: { mode: "local", packages_parsed: checks.length, intel: { state: "ok" } }, dependency_audit: { audits: [{ checks }] }, gate }) + "\\n");
});
`;

const FAKE_STATUS = "process.stdout.write(JSON.stringify({ version: '0.6.7', intel: { state: 'ok', as_of: '2026-11-22T00:00:00+00:00', age_days: 0, max_age_days: 2, missing: [], stale: [], signature: { required: false } }, install_identity: { commit_id: 'fake' } }) + '\\n');\n";

// 가짜 pip — `pip install --dry-run … --report <경로>` 이면 GG_TEST_PIP_REPORT 를 보고서로 쓰고, 아니면 설치 인자만 기록한다.
const FAKE_PIP = `import("node:fs").then((fs) => {
  const args = process.argv.slice(2);
  if (process.env.GG_TEST_PIP_LOG) fs.appendFileSync(process.env.GG_TEST_PIP_LOG, JSON.stringify({ args }) + "\\n");
  if (args.includes("--dry-run")) {
    if (process.env.GG_TEST_PIP_STDERR) process.stderr.write(process.env.GG_TEST_PIP_STDERR);
    const code = Number(process.env.GG_TEST_PIP_RESOLVE_EXIT || 0);
    if (code === 0) fs.writeFileSync(args[args.indexOf("--report") + 1], process.env.GG_TEST_PIP_REPORT || "{}");
    process.exitCode = code;
  } else {
    process.exitCode = Number(process.env.GG_TEST_PIP_INSTALL_EXIT || 0);
  }
});
`;

before(async () => {
  const root = await mkdtemp(join(tmpdir(), "vibecode-harness-package-add-"));
  const nodeDir = join(root, "node");
  await mkdir(join(nodeDir, "node_modules", "npm", "bin"), { recursive: true });
  const node = join(nodeDir, isWindows ? "node.exe" : "node");
  await linkOrCopy(process.execPath, node);
  await writeFile(join(nodeDir, "node_modules", "npm", "bin", "npm-cli.js"), FAKE_NPM);
  const scripts = join(root, "appdata", "Python", "Python313", "Scripts");
  await mkdir(scripts, { recursive: true });
  await linkOrCopy(process.execPath, join(scripts, "gvskb.exe"));
  fixture = { root, node, appdata: join(root, "appdata") };
});

after(async () => {
  if (fixture) await rm(fixture.root, { recursive: true, force: true }).catch(() => {});
});

function runGg(project, args, env) {
  return new Promise((resolvePromise) => {
    const child = spawn(fixture.node, [gg, ...args, "--project", project], { shell: false, windowsHide: true, env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("close", (code) => resolvePromise({ code, stdout, stderr }));
  });
}

const printed = (run) => JSON.parse(run.stdout.slice(run.stdout.indexOf("{")));
const sha = (text) => createHash("sha256").update(text).digest("hex");

async function readLog(path) {
  try { return (await readFile(path, "utf8")).split("\n").filter(Boolean).map((line) => JSON.parse(line)); } catch { return []; }
}

async function latestReceipt(project, suffix) {
  const names = (await readdir(join(project, "evidence")).catch(() => [])).filter((name) => name.endsWith(suffix)).sort();
  return names.length ? JSON.parse(await readFile(join(project, "evidence", names.at(-1)), "utf8")) : null;
}

function lockWith(packages) {
  const root = { name: "svc", version: "1.0.0", dependencies: {} };
  const entries = { "": root };
  for (const item of packages) {
    entries[`node_modules/${item.name}`] = {
      version: item.version,
      resolved: item.resolved ?? `https://registry.npmjs.org/${item.name}/-/${item.name}-${item.version}.tgz`,
      integrity: item.integrity ?? `sha512-${item.name}${item.version}`,
      ...(item.hasInstallScript ? { hasInstallScript: true } : {})
    };
    if (item.direct) root.dependencies[item.name] = item.version;
  }
  return JSON.stringify({ name: "svc", version: "1.0.0", lockfileVersion: 3, requires: true, packages: entries }, null, 2);
}

async function makeProject({ runtime = "typescript_web", existingLock = null, env = {} } = {}) {
  const project = await mkdtemp(join(tmpdir(), "vibecode-harness-add-project-"));
  const logs = { npm: join(project, "..", `${project.split(/[\\/]/).pop()}-npm.log`), scan: join(project, "..", `${project.split(/[\\/]/).pop()}-scan.log`), pip: join(project, "..", `${project.split(/[\\/]/).pop()}-pip.log`) };
  const baseEnv = { ...process.env, APPDATA: fixture.appdata, GG_TEST_NPM_LOG: logs.npm, GG_TEST_SCAN_LOG: logs.scan, GG_TEST_PIP_LOG: logs.pip };
  delete baseEnv.NODE_TEST_CONTEXT;
  const init = await runGg(project, ["init", "--tools", "codex", "--runtime", runtime, "--level", "L1"], baseEnv);
  assert.equal(init.code, 0, init.stdout + init.stderr);
  await writeFile(join(project, "scan"), FAKE_SCAN);
  await writeFile(join(project, "status"), FAKE_STATUS);
  await writeFile(join(project, "version"), "process.stdout.write('vibecode-checker (gvskb) 0.6.7\\n');\n");
  if (runtime !== "python_internal") {
    await writeFile(join(project, "package.json"), `${JSON.stringify({ name: "svc", version: "1.0.0", private: true, ...(existingLock ? { dependencies: { "old-dep": "1.0.0" } } : {}) }, null, 2)}\n`);
    if (existingLock) await writeFile(join(project, "package-lock.json"), existingLock);
    await writeFile(join(project, "app.ts"), "export const ok = true;\n");
  }
  return { project, logs, env: { ...baseEnv, ...env }, cleanup: async () => { for (const path of [project, logs.npm, logs.scan, logs.pip]) await rm(path, { recursive: true, force: true }).catch(() => {}); } };
}

const EXISTING_LOCK = lockWith([{ name: "old-dep", version: "1.0.0", direct: true }]);
const RESOLVED_LOCK = lockWith([{ name: "old-dep", version: "1.0.0", direct: true }, { name: "left-pad", version: "1.3.0", direct: true }, { name: "dep-a", version: "2.0.0" }]);
const ADD_ARGS = ["package", "add", "--ecosystem", "npm", "--name", "left-pad", "--version", "1.3.0"];

// ---------------------------------------------------------------------------
// npm
// ---------------------------------------------------------------------------

test("통과 → 임시 폴더에서 lock 만 풀고, 검사한 lock 그대로 npm ci --ignore-scripts 로 설치하고, 영수증 해시가 실제 파일과 같다", async () => {
  const ctx = await makeProject({ existingLock: EXISTING_LOCK, env: { GG_TEST_NPM_LOCK: RESOLVED_LOCK } });
  try {
    const run = await runGg(ctx.project, ADD_ARGS, ctx.env);
    assert.equal(run.code, 0, run.stdout + run.stderr);
    const out = printed(run);
    assert.equal(out.status, "installed");
    assert.equal(out.incoming.transitive_count, 1, "딸려 오는 패키지 수를 설치 전에 알린다");
    assert.match(out.incoming.summary, /직접 1개\(left-pad@1\.3\.0\) \+ 딸려 오는 패키지 1개/);
    const npm = await readLog(ctx.logs.npm);
    assert.deepEqual(npm.map((entry) => entry.args[0]), ["install", "ci"]);
    const resolveCall = npm[0];
    for (const flag of ["--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund", "--save-exact"]) assert.ok(resolveCall.args.includes(flag), flag);
    assert.notEqual(resolve(resolveCall.cwd), resolve(ctx.project), "풀기는 프로젝트 밖 임시 폴더에서 한다");
    assert.deepEqual(npm[1].args, ["ci", "--ignore-scripts", "--no-audit", "--no-fund"]);
    assert.equal(resolve(npm[1].cwd), resolve(ctx.project));
    assert.equal(npm[1].ignore_scripts, "true");
    const scans = await readLog(ctx.logs.scan);
    assert.deepEqual(scans.at(-1).files.sort(), ["package-lock.json", "package.json"], "체커에는 잠금·선언 파일만 넘긴다");
    for (const flag of ["--deps", "local", "--fail-on", "never"]) assert.ok(scans.at(-1).args.includes(flag));
    const lockText = await readFile(join(ctx.project, "package-lock.json"), "utf8");
    assert.equal(lockText, RESOLVED_LOCK, "검사한 잠금 그대로 프로젝트에 쓴다");
    const receipt = await latestReceipt(ctx.project, "-package-add.json");
    assert.equal(receipt.status, "installed");
    assert.equal(receipt.lock.after_sha256, sha(lockText));
    assert.equal(receipt.lock.before_sha256, sha(EXISTING_LOCK));
    assert.equal(receipt.declared.after_sha256, sha(await readFile(join(ctx.project, "package.json"), "utf8")));
    assert.deepEqual(receipt.requested, { ecosystem: "npm", name: "left-pad", version: "1.3.0", dev: false });
    assert.deepEqual(receipt.resolved.map((item) => [item.name, item.direct]), [["left-pad", true], ["dep-a", false]]);
    assert.equal(receipt.install.command, "npm ci --ignore-scripts --no-audit --no-fund");
    assert.deepEqual(receipt.approvals, []);
    assert.equal(receipt.dependency_state.present, true);
    const text = JSON.stringify(receipt);
    for (const value of [process.env.USERNAME, process.env.COMPUTERNAME].filter((item) => item && item.length > 3)) {
      assert.ok(!new RegExp(`"${value}"`, "i").test(text), "영수증에 사용자·PC 이름을 넣지 않는다");
    }
  } finally {
    await ctx.cleanup();
  }
});

test("전이 의존성 하나가 체커 차단 → exit 20, 프로젝트 잠금·선언 파일이 한 글자도 안 바뀜, 대안을 순서대로 제시", async () => {
  const ctx = await makeProject({ existingLock: EXISTING_LOCK, env: {
    GG_TEST_NPM_LOCK: RESOLVED_LOCK,
    GG_TEST_GATE: JSON.stringify({ verdict: "blocked", blocked_dependency: true, reason: "배포 불가 — CVSS CRITICAL(dep-a 2.0.0)", block_reasons: [{ package: "dep-a", version: "2.0.0", criteria: ["critical"], recommended_version: "2.0.1" }] }),
    GG_TEST_CHECKS: JSON.stringify({ "dep-a": { verdict: "vulnerable", vulnerability_count: 1 } })
  } });
  const beforeManifest = await readFile(join(ctx.project, "package.json"), "utf8");
  try {
    const run = await runGg(ctx.project, ADD_ARGS, ctx.env);
    assert.equal(run.code, 20, run.stdout + run.stderr);
    const out = printed(run);
    assert.equal(out.status, "blocked");
    assert.equal(out.installed, false);
    assert.equal(await readFile(join(ctx.project, "package-lock.json"), "utf8"), EXISTING_LOCK);
    assert.equal(await readFile(join(ctx.project, "package.json"), "utf8"), beforeManifest);
    assert.deepEqual((await readLog(ctx.logs.npm)).map((entry) => entry.args[0]), ["install"], "npm ci 는 불리지 않는다");
    assert.deepEqual(out.alternatives.map((item) => item.kind), ["safe_version", "builtin"]);
    assert.equal(out.alternatives[0].to_version, "2.0.1");
    const receipt = await latestReceipt(ctx.project, "-package-add.json");
    assert.equal(receipt.status, "blocked");
    assert.equal(receipt.resolved.find((item) => item.name === "dep-a").verdict, "vulnerable");
  } finally {
    await ctx.cleanup();
  }
});

test("조건부 → check 는 0, add 는 42(설치 없음), 사람이 --approve-review 를 붙이면 설치하고 사유가 영수증에 남는다", async () => {
  const gate = JSON.stringify({ verdict: "conditional", conditional_criteria: ["vulnerable"], dependency_vulnerable: 1, reason: "차단 사유는 없습니다. 확인이 필요한 항목이 있습니다." });
  const ctx = await makeProject({ existingLock: EXISTING_LOCK, env: { GG_TEST_NPM_LOCK: RESOLVED_LOCK, GG_TEST_GATE: gate } });
  try {
    const check = await runGg(ctx.project, ["package", "check", "--ecosystem", "npm", "--name", "left-pad", "--version", "1.3.0"], ctx.env);
    assert.equal(check.code, 0, check.stdout + check.stderr);
    assert.equal(printed(check).status, "review_required");
    const add = await runGg(ctx.project, ADD_ARGS, ctx.env);
    assert.equal(add.code, 42, add.stdout + add.stderr);
    assert.equal(printed(add).status, "review_required");
    assert.equal(await readFile(join(ctx.project, "package-lock.json"), "utf8"), EXISTING_LOCK);
    assert.ok(!(await readLog(ctx.logs.npm)).some((entry) => entry.args[0] === "ci"));
    const empty = await runGg(ctx.project, [...ADD_ARGS, "--approve-review"], ctx.env);
    assert.notEqual(empty.code, 0, "사유 없는 승인은 받지 않는다");
    const approved = await runGg(ctx.project, [...ADD_ARGS, "--approve-review", "권고 버전이 없고 내부망 전용"], ctx.env);
    assert.equal(approved.code, 0, approved.stdout + approved.stderr);
    const receipt = await latestReceipt(ctx.project, "-package-add.json");
    assert.equal(receipt.status, "installed");
    assert.equal(receipt.gate.verdict, "conditional");
    assert.deepEqual(receipt.approvals, [{ kind: "review", by: "human", reason: "권고 버전이 없고 내부망 전용" }]);
  } finally {
    await ctx.cleanup();
  }
});

test("체커 결과가 미완(판정 불가·미확인 패키지) → 41, 설치 없음", async () => {
  for (const gate of [{ verdict: "undetermined", intel_gap: "missing" }, { verdict: "conditional", dependency_unchecked: 2, conditional_criteria: ["unchecked"] }, { complete: false }]) {
    const ctx = await makeProject({ existingLock: EXISTING_LOCK, env: { GG_TEST_NPM_LOCK: RESOLVED_LOCK, GG_TEST_GATE: JSON.stringify(gate) } });
    try {
      const run = await runGg(ctx.project, ADD_ARGS, ctx.env);
      assert.equal(run.code, 41, JSON.stringify(gate) + run.stdout + run.stderr);
      assert.equal(printed(run).status, "incomplete");
      assert.equal(await readFile(join(ctx.project, "package-lock.json"), "utf8"), EXISTING_LOCK);
    } finally {
      await ctx.cleanup();
    }
  }
});

test("공식 레지스트리가 아닌 resolved → 41, 체커에 넘기기 전에 멈추고 설치 없음", async () => {
  const lock = lockWith([{ name: "left-pad", version: "1.3.0", direct: true }, { name: "dep-a", version: "2.0.0", resolved: "git+ssh://git@example.com/x/dep-a.git#abc" }]);
  const ctx = await makeProject({ env: { GG_TEST_NPM_LOCK: lock } });
  try {
    const run = await runGg(ctx.project, ADD_ARGS, ctx.env);
    assert.equal(run.code, 41, run.stdout + run.stderr);
    assert.match(printed(run).reason, /승인 레지스트리가 아닌 곳/);
    assert.deepEqual(await readLog(ctx.logs.scan), []);
    await assert.rejects(readFile(join(ctx.project, "package-lock.json"), "utf8"), "잠금 파일을 만들지 않는다");
  } finally {
    await ctx.cleanup();
  }
});

test("설치 실패 → exit 70, 잠금·선언 파일을 설치 전 내용으로 되돌린다", async () => {
  const ctx = await makeProject({ existingLock: EXISTING_LOCK, env: { GG_TEST_NPM_LOCK: RESOLVED_LOCK, GG_TEST_NPM_CI_EXIT: "1" } });
  const beforeManifest = await readFile(join(ctx.project, "package.json"), "utf8");
  try {
    const run = await runGg(ctx.project, ADD_ARGS, ctx.env);
    assert.equal(run.code, 70, run.stdout + run.stderr);
    assert.equal(printed(run).status, "install_failed");
    assert.equal(await readFile(join(ctx.project, "package-lock.json"), "utf8"), EXISTING_LOCK);
    assert.equal(await readFile(join(ctx.project, "package.json"), "utf8"), beforeManifest);
  } finally {
    await ctx.cleanup();
  }
});

test("설치 스크립트가 있는 패키지는 스크립트 없이 설치하고 목록을 남긴다 · --allow-scripts 는 그 패키지만 rebuild", async () => {
  const lock = lockWith([{ name: "left-pad", version: "1.3.0", direct: true, hasInstallScript: true }]);
  const ctx = await makeProject({ env: { GG_TEST_NPM_LOCK: lock } });
  try {
    const run = await runGg(ctx.project, ADD_ARGS, ctx.env);
    assert.equal(run.code, 0, run.stdout + run.stderr);
    const out = printed(run);
    assert.deepEqual(out.install.scripts_skipped, ["left-pad"]);
    assert.ok(out.advisories.some((line) => /설치 스크립트/.test(line)));
    const wrong = await runGg(ctx.project, [...ADD_ARGS, "--allow-scripts", "other"], ctx.env);
    assert.equal(wrong.code, 64, wrong.stdout + wrong.stderr);
    const allowed = await runGg(ctx.project, [...ADD_ARGS, "--allow-scripts", "left-pad"], ctx.env);
    assert.equal(allowed.code, 0, allowed.stdout + allowed.stderr);
    const rebuild = (await readLog(ctx.logs.npm)).filter((entry) => entry.args[0] === "rebuild");
    assert.deepEqual(rebuild.at(-1).args.slice(0, 2), ["rebuild", "left-pad"]);
    assert.equal(rebuild.at(-1).ignore_scripts, "false");
    const receipt = await latestReceipt(ctx.project, "-package-add.json");
    assert.deepEqual(receipt.approvals, [{ kind: "scripts", by: "human", packages: ["left-pad"] }]);
  } finally {
    await ctx.cleanup();
  }
});

test("이름·버전 형식 — 범위·태그·옵션처럼 보이는 이름은 받지 않는다", async () => {
  const ctx = await makeProject();
  try {
    for (const [name, version] of [["left-pad", "^1.3.0"], ["left-pad", "latest"], ["--registry=http://x", "1.0.0"], ["left-pad", "1.3"]]) {
      const run = await runGg(ctx.project, ["package", "add", "--ecosystem", "npm", "--name", name, "--version", version], ctx.env);
      assert.notEqual(run.code, 0, `${name}@${version}`);
    }
    assert.deepEqual(await readLog(ctx.logs.npm), []);
  } finally {
    await ctx.cleanup();
  }
});

test("기관 금지 목록의 패키지는 체커 앞에서 막는다(20)", async () => {
  const ctx = await makeProject();
  try {
    const run = await runGg(ctx.project, ["package", "add", "--ecosystem", "npm", "--name", "firebase", "--version", "10.0.0"], ctx.env);
    assert.equal(run.code, 20, run.stdout + run.stderr);
    assert.match(printed(run).reason, /기관 기본 차단/);
    assert.deepEqual(await readLog(ctx.logs.npm), []);
  } finally {
    await ctx.cleanup();
  }
});

test("트랙이 허용하지 않는 패키지 관리자는 쓰지 않는다 — typescript_web 에서 pypi 는 10", async () => {
  const ctx = await makeProject();
  try {
    const run = await runGg(ctx.project, ["package", "add", "--ecosystem", "pypi", "--name", "six", "--version", "1.17.0"], ctx.env);
    assert.equal(run.code, 10, run.stdout + run.stderr);
    assert.match(printed(run).reason, /pip 패키지를 허용하지 않습니다/);
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// PyPI
// ---------------------------------------------------------------------------

function pipReport(items) {
  return JSON.stringify({ version: "1", install: items.map((item) => ({
    metadata: { name: item.name, version: item.version },
    requested: Boolean(item.requested),
    download_info: { url: item.url ?? `https://files.pythonhosted.org/packages/xx/${item.name}-${item.version}-py3-none-any.whl`, archive_info: { hashes: { sha256: item.sha256 ?? sha(`${item.name}${item.version}`) } } }
  })) });
}

async function withVenv(ctx) {
  const scripts = join(ctx.project, ".venv", isWindows ? "Scripts" : "bin");
  await mkdir(scripts, { recursive: true });
  await linkOrCopy(process.execPath, join(scripts, isWindows ? "pip.exe" : "pip"));
  await writeFile(join(scripts, isWindows ? "python.exe" : "python"), "");
  await writeFile(join(ctx.project, "install"), FAKE_PIP);
}

test("PyPI: .venv 가 없으면 설치하지 않는다(PC 전체 Python 에 깔지 않음)", async () => {
  const ctx = await makeProject({ runtime: "gg_standard", env: { GG_TEST_PIP_REPORT: pipReport([{ name: "six", version: "1.17.0", requested: true }]) } });
  try {
    const run = await runGg(ctx.project, ["package", "add", "--ecosystem", "pypi", "--name", "six", "--version", "1.17.0"], ctx.env);
    assert.equal(run.code, 10, run.stdout + run.stderr);
    assert.equal(printed(run).status, "venv_required");
    assert.match(printed(run).reason, /python -m venv \.venv/);
    assert.deepEqual(await readLog(ctx.logs.pip), []);
    await assert.rejects(readFile(join(ctx.project, "requirements.txt"), "utf8"));
  } finally {
    await ctx.cleanup();
  }
});

test("PyPI: 휠이 없으면(소스 배포본·pip 가 휠을 못 찾음) 41, 설치 없음", async () => {
  const sdist = await makeProject({ runtime: "gg_standard", env: { GG_TEST_PIP_REPORT: pipReport([{ name: "legacy", version: "1.0.0", requested: true, url: "https://files.pythonhosted.org/packages/xx/legacy-1.0.0.tar.gz" }]) } });
  try {
    await withVenv(sdist);
    const run = await runGg(sdist.project, ["package", "add", "--ecosystem", "pypi", "--name", "legacy", "--version", "1.0.0"], sdist.env);
    assert.equal(run.code, 41, run.stdout + run.stderr);
    assert.match(printed(run).reason, /휠이 없어 자동 설치하지 않습니다/);
    assert.equal((await readLog(sdist.logs.pip)).length, 1, "dry-run 한 번뿐, 설치 호출 없음");
  } finally {
    await sdist.cleanup();
  }
  const nowheel = await makeProject({ runtime: "gg_standard", env: { GG_TEST_PIP_RESOLVE_EXIT: "1", GG_TEST_PIP_STDERR: "ERROR: Could not find a version that satisfies the requirement legacy==1.0.0 (from versions: none)\nERROR: No matching distribution found for legacy==1.0.0\n" } });
  try {
    await withVenv(nowheel);
    const run = await runGg(nowheel.project, ["package", "add", "--ecosystem", "pypi", "--name", "legacy", "--version", "1.0.0"], nowheel.env);
    assert.equal(run.code, 41, run.stdout + run.stderr);
    assert.match(printed(run).reason, /휠이 없어/);
    const dry = (await readLog(nowheel.logs.pip))[0].args;
    assert.ok(dry.includes("--dry-run") && dry.includes("--only-binary") && dry[dry.indexOf("--only-binary") + 1] === ":all:");
  } finally {
    await nowheel.cleanup();
  }
});

test("PyPI: 통과 → 해시 고정 목록으로 --require-hashes --no-deps 설치, requirements.txt·requirements.lock.txt 갱신, 영수증", async () => {
  const ctx = await makeProject({ runtime: "gg_standard", env: { GG_TEST_PIP_REPORT: pipReport([{ name: "six", version: "1.17.0", requested: true }, { name: "Typing_Extensions", version: "4.12.2" }]) } });
  try {
    await withVenv(ctx);
    await writeFile(join(ctx.project, "requirements.txt"), "six==1.16.0\n");
    const run = await runGg(ctx.project, ["package", "add", "--ecosystem", "pypi", "--name", "six", "--version", "1.17.0"], ctx.env);
    assert.equal(run.code, 0, run.stdout + run.stderr);
    const calls = await readLog(ctx.logs.pip);
    const install = calls.find((entry) => !entry.args.includes("--dry-run")).args;
    for (const flag of ["--require-hashes", "--no-deps", "--only-binary"]) assert.ok(install.includes(flag), flag);
    assert.equal(await readFile(join(ctx.project, "requirements.txt"), "utf8"), "six==1.17.0\n");
    const lockText = await readFile(join(ctx.project, "requirements.lock.txt"), "utf8");
    assert.match(lockText, /six==1\.17\.0 \\\n {4}--hash=sha256:[0-9a-f]{64}/);
    const receipt = await latestReceipt(ctx.project, "-package-add.json");
    assert.equal(receipt.status, "installed");
    assert.equal(receipt.lock.file, "requirements.lock.txt");
    assert.equal(receipt.lock.after_sha256, sha(lockText));
    const scans = await readLog(ctx.logs.scan);
    assert.deepEqual(scans.at(-1).files, ["requirements.lock.txt"]);
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// baseline
// ---------------------------------------------------------------------------

test("baseline: 영수증 없는 기존 프로젝트의 잠금 상태를 전수 검사해 기준 영수증을 만든다 — 조건부는 사람 승인, 차단이면 만들지 않음", async () => {
  const ctx = await makeProject({ existingLock: EXISTING_LOCK });
  try {
    const clean = await runGg(ctx.project, ["package", "baseline"], ctx.env);
    assert.equal(clean.code, 0, clean.stdout + clean.stderr);
    assert.equal(printed(clean).status, "baselined");
    const receipt = await latestReceipt(ctx.project, "-package-baseline.json");
    assert.equal(receipt.status, "baselined");
    assert.equal(receipt.dependency_state.present, true);
    assert.deepEqual((await readLog(ctx.logs.npm)), [], "baseline 은 설치하지 않는다");
    const conditional = { ...ctx.env, GG_TEST_GATE: JSON.stringify({ verdict: "conditional", conditional_criteria: ["vulnerable"] }) };
    assert.equal((await runGg(ctx.project, ["package", "baseline"], conditional)).code, 42);
    assert.equal((await runGg(ctx.project, ["package", "baseline", "--approve-review", "기존 의존성 기준"], conditional)).code, 0);
    const blocked = { ...ctx.env, GG_TEST_GATE: JSON.stringify({ verdict: "blocked", blocked_dependency: true, block_reasons: [{ package: "old-dep", version: "1.0.0", criteria: ["kev"] }] }) };
    const before = (await readdir(join(ctx.project, "evidence"))).filter((name) => name.endsWith("-package-baseline.json")).length;
    const run = await runGg(ctx.project, ["package", "baseline", "--approve-review", "x"], blocked);
    assert.equal(run.code, 20, run.stdout + run.stderr);
    const receipts = await Promise.all((await readdir(join(ctx.project, "evidence"))).filter((name) => name.endsWith("-package-baseline.json")).map(async (name) => JSON.parse(await readFile(join(ctx.project, "evidence", name), "utf8"))));
    assert.equal(receipts.length, before + 1);
    assert.equal(receipts.filter((item) => item.status === "baselined").length, 2, "차단이면 기준 영수증(baselined)을 만들지 않는다 — 승인 사유가 있어도");
  } finally {
    await ctx.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 0.4.0 R5 — 돕는 것: 대안(순서대로)·배포형 안내. 하네스는 고르지 않는다.
// ---------------------------------------------------------------------------

test("차단 대안은 순서대로: ① 체커 권고 버전 ② 기관 대체 목록 ③ 패키지 없이 직접 구현 · 배포형(일렉트론)은 직접 구현만 허용", async () => {
  const ctx = await makeProject({ env: {
    GG_TEST_NPM_LOCK: lockWith([{ name: "left-pad", version: "1.3.0", direct: true }]),
    GG_TEST_GATE: JSON.stringify({ verdict: "blocked", blocked_dependency: true, reason: "배포 불가 — KEV(left-pad 1.3.0)", block_reasons: [{ package: "left-pad", version: "1.3.0", criteria: ["kev"], recommended_version: "1.3.1" }] })
  } });
  try {
    // 기관이 대체 목록을 둔 프로파일 — 사본과 lock 지문을 함께 바꾼다(기관 배포본이 그렇다고 가정).
    const policyPath = join(ctx.project, ".vibecode-harness", "policy", "package-policy.json");
    const policy = JSON.parse(await readFile(policyPath, "utf8"));
    policy.alternatives.npm["left-pad"] = { packages: ["string-pad-safe"], builtin: "String.prototype.padStart 로 됩니다.", note: "표준 기능으로 대체 가능" };
    await writeFile(policyPath, JSON.stringify(policy, null, 2));
    const lockPath = join(ctx.project, ".vibecode-harness", "harness.lock.json");
    const lock = JSON.parse(await readFile(lockPath, "utf8"));
    lock.package_policy_sha256 = sha(await readFile(policyPath));
    await writeFile(lockPath, JSON.stringify(lock, null, 2));
    for (const action of ["add", "check"]) {
      const run = await runGg(ctx.project, ["package", action, "--ecosystem", "npm", "--name", "left-pad", "--version", "1.3.0"], ctx.env);
      assert.equal(run.code, 20, run.stdout + run.stderr);
      const out = printed(run);
      assert.deepEqual(out.alternatives.map((item) => item.kind), ["safe_version", "institution_alternative", "builtin"], action);
      assert.equal(out.alternatives[0].to_version, "1.3.1");
      assert.equal(out.alternatives[1].alternative, "string-pad-safe");
      assert.match(out.alternatives[2].note, /padStart/);
    }
    const manifest = JSON.parse(await readFile(join(ctx.project, "package.json"), "utf8"));
    manifest.devDependencies = { electron: "33.0.0" };
    await writeFile(join(ctx.project, "package.json"), JSON.stringify(manifest, null, 2));
    for (const action of ["add", "check"]) {
      const run = await runGg(ctx.project, ["package", action, "--ecosystem", "npm", "--name", "left-pad", "--version", "1.3.0"], ctx.env);
      assert.equal(run.code, 20);
      assert.deepEqual(printed(run).alternatives.map(a => a.kind), ["builtin"]);
      assert.match(printed(run).advisories[0], /배포형 프로그램\(electron\)/);
    }
    const verify = await runGg(ctx.project, ["verify", "--no-tests"], ctx.env);
    assert.equal(verify.code, 10);
    assert.ok(printed(verify).advisories.some((line) => /배포형 프로그램\(electron\)/.test(line)));
  } finally {
    await ctx.cleanup();
  }
});
