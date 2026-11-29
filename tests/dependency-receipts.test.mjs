import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFile, link, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test, { after, before } from "node:test";

/**
 * 0.4.0 ④ — 커밋 전 검증이 의존성 파일을 승인 설치 영수증과 대조한다(04a 4절). 커밋 훅과 CI 가 같은
 * `gg verify` 를 돌리므로 Claude Code·Codex·사람 터미널 모두에게 똑같이 걸린다.
 */

const harnessRoot = resolve(import.meta.dirname, "..");
const gg = join(harnessRoot, "bin", "gg.mjs");
let appdata;

const FAKE_SCAN = `import("node:fs").then((fs) => {
  const dir = process.argv[2];
  const checks = [];
  if (fs.existsSync(dir + "/package-lock.json")) {
    const lock = JSON.parse(fs.readFileSync(dir + "/package-lock.json", "utf8"));
    for (const [key, entry] of Object.entries(lock.packages || {})) if (key) checks.push({ name: key.slice(key.lastIndexOf("node_modules/") + 13), version: entry.version, ecosystem: "npm", checked: true, verdict: "checked_clean" });
  }
  const gate = { verdict: "approved", reason: "", complete: true, blocked_dependency: false, blocked_source: false, block_reasons: [], conditional_criteria: [], dependency_unchecked: 0, ...JSON.parse(process.env.GG_TEST_GATE || "{}") };
  process.stdout.write(JSON.stringify({ engine_version: "0.6.7", scanned_files: ["package-lock.json"], dependency_check: { mode: "local" }, dependency_audit: { audits: [{ checks }] }, gate }) + "\\n");
});
`;

before(async () => {
  appdata = await mkdtemp(join(tmpdir(), "vibecode-harness-receipts-gvskb-"));
  const scripts = join(appdata, "Python", "Python313", "Scripts");
  await mkdir(scripts, { recursive: true });
  try { await link(process.execPath, join(scripts, "gvskb.exe")); } catch { await copyFile(process.execPath, join(scripts, "gvskb.exe")); }
});

after(async () => { if (appdata) await rm(appdata, { recursive: true, force: true }).catch(() => {}); });

function runGg(project, args, extraEnv = {}) {
  const env = { ...process.env, APPDATA: appdata, ...extraEnv };
  delete env.NODE_TEST_CONTEXT;
  return new Promise((resolvePromise) => {
    const child = spawn(process.execPath, [gg, ...args, "--project", project], { shell: false, windowsHide: true, env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("close", (code) => resolvePromise({ code, stdout, stderr }));
  });
}

const printed = (run) => JSON.parse(run.stdout.slice(run.stdout.indexOf("{")));

function lockText(packages) {
  const entries = { "": { name: "svc", version: "1.0.0", dependencies: Object.fromEntries(packages.map(([name, version]) => [name, version])) } };
  for (const [name, version] of packages) entries[`node_modules/${name}`] = { version, resolved: `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`, integrity: `sha512-${name}${version}` };
  return `${JSON.stringify({ name: "svc", version: "1.0.0", lockfileVersion: 3, requires: true, packages: entries }, null, 2)}\n`;
}

async function writeDependencies(project, packages, scripts = { test: "node --test" }) {
  await writeFile(join(project, "package.json"), `${JSON.stringify({ name: "svc", version: "1.0.0", private: true, type: "module", scripts, dependencies: Object.fromEntries(packages) }, null, 2)}\n`);
  await writeFile(join(project, "package-lock.json"), lockText(packages));
}

async function makeProject() {
  const project = await mkdtemp(join(tmpdir(), "vibecode-harness-receipts-"));
  const init = await runGg(project, ["init", "--tools", "codex", "--runtime", "typescript_web", "--level", "L1"]);
  assert.equal(init.code, 0, init.stdout + init.stderr);
  await writeFile(join(project, "app.ts"), "export const ok = true;\n");
  await writeFile(join(project, "scan"), FAKE_SCAN);
  await writeFile(join(project, "status"), "process.stdout.write(JSON.stringify({ version: '0.6.7', intel: { state: 'ok' } }) + '\\n');\n");
  await writeDependencies(project, [["left-pad", "1.3.0"], ["dep-a", "2.0.0"]]);
  return project;
}

test("영수증 없는 기존 프로젝트 — 처음 한 번은 안내만, 그다음은 막고(20), baseline 뒤에는 통과", async () => {
  const project = await makeProject();
  try {
    const first = await runGg(project, ["verify", "--no-tests"]);
    assert.equal(first.code, 0, first.stdout + first.stderr);
    const firstOut = printed(first);
    assert.equal(firstOut.dependency_receipts.status, "first_notice");
    assert.ok(firstOut.advisories.some((line) => /gg package baseline/.test(line)));
    const second = await runGg(project, ["verify", "--no-tests", "--hook"]);
    assert.equal(second.code, 20, second.stdout + second.stderr);
    assert.equal(printed(second).dependency_receipts.status, "missing_receipt");
    const baseline = await runGg(project, ["package", "baseline"]);
    assert.equal(baseline.code, 0, baseline.stdout + baseline.stderr);
    const third = await runGg(project, ["verify", "--no-tests", "--hook"]);
    assert.equal(third.code, 0, third.stdout + third.stderr);
    assert.equal(printed(third).dependency_receipts.status, "match");
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("영수증 없는 잠금 변경(손으로 고친 잠금) → 커밋 훅 exit 20, 지우기만 한 변경 → 통과, scripts 만 고친 것 → 통과", async () => {
  const project = await makeProject();
  try {
    assert.equal((await runGg(project, ["package", "baseline"])).code, 0);
    // 손으로 패키지를 더한다(gg package add 를 거치지 않음).
    await writeDependencies(project, [["left-pad", "1.3.0"], ["dep-a", "2.0.0"], ["evil-pkg", "0.0.1"]]);
    const changed = await runGg(project, ["verify", "--no-tests", "--hook"]);
    assert.equal(changed.code, 20, changed.stdout + changed.stderr);
    const out = printed(changed);
    assert.equal(out.dependency_receipts.status, "changed");
    assert.match(out.reason, /의존성 파일이 승인 설치 영수증과 다릅니다\. `gg package add`로 설치하세요/);
    assert.ok(out.dependency_receipts.added.some((item) => item.includes("evil-pkg")));
    // 버전만 바꿔도 걸린다.
    await writeDependencies(project, [["left-pad", "1.3.1"], ["dep-a", "2.0.0"]]);
    assert.equal((await runGg(project, ["verify", "--no-tests", "--hook"])).code, 20);
    // 지우기만 했다 — 통과.
    await writeDependencies(project, [["left-pad", "1.3.0"]]);
    const removed = await runGg(project, ["verify", "--no-tests", "--hook"]);
    assert.equal(removed.code, 0, removed.stdout + removed.stderr);
    assert.equal(printed(removed).dependency_receipts.status, "removal_only");
    // 의존성과 무관한 칸(scripts)만 고쳤다 — 막지 않는다.
    await writeDependencies(project, [["left-pad", "1.3.0"], ["dep-a", "2.0.0"]], { test: "node --test", build: "node build.mjs" });
    const scripts = await runGg(project, ["verify", "--no-tests", "--hook"]);
    assert.equal(scripts.code, 0, scripts.stdout + scripts.stderr);
    assert.equal(printed(scripts).dependency_receipts.status, "match");
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("영수증을 손으로 만들어도 잠금 지문이 실제 파일과 다르면 통과하지 못한다", async () => {
  const project = await makeProject();
  try {
    await mkdir(join(project, "evidence"), { recursive: true });
    await writeFile(join(project, "evidence", "2099-01-01T00-00-00-000Z-package-add.json"), JSON.stringify({ kind: "package_add", status: "installed", dependency_state: { files: { "package.json": "0".repeat(64), "package-lock.json": "0".repeat(64) }, packages: [], declared: [] } }));
    const run = await runGg(project, ["verify", "--no-tests", "--hook"]);
    assert.equal(run.code, 20, run.stdout + run.stderr);
    assert.equal(printed(run).dependency_receipts.status, "changed");
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("사람 승인(approvals)으로 만든 영수증은 gg verify 가 보고에 드러낸다", async () => {
  const project = await makeProject();
  try {
    const conditional = { GG_TEST_GATE: JSON.stringify({ verdict: "conditional", conditional_criteria: ["vulnerable"] }) };
    assert.equal((await runGg(project, ["package", "baseline"], conditional)).code, 42);
    assert.equal((await runGg(project, ["package", "baseline", "--approve-review", "기존 의존성, 권고 버전 없음"], conditional)).code, 0);
    const run = await runGg(project, ["verify", "--no-tests"]);
    assert.equal(run.code, 0, run.stdout + run.stderr);
    const out = printed(run);
    assert.equal(out.dependency_receipts.human_approvals.length, 1);
    assert.equal(out.dependency_receipts.human_approvals[0].reason, "기존 의존성, 권고 버전 없음");
    assert.ok(out.advisories.some((line) => /사람 승인/.test(line)));
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("의존성이 없는 프로젝트는 영수증을 요구하지 않는다", async () => {
  const project = await makeProject();
  try {
    await writeFile(join(project, "package.json"), JSON.stringify({ name: "svc", private: true, type: "module", scripts: { test: "node --test" } }));
    await rm(join(project, "package-lock.json"));
    for (let index = 0; index < 2; index += 1) {
      const run = await runGg(project, ["verify", "--no-tests", "--hook"]);
      assert.equal(run.code, 0, run.stdout + run.stderr);
      assert.equal(printed(run).dependency_receipts.status, "no_dependencies");
    }
    assert.deepEqual((await readdir(join(project, "evidence"))).filter((name) => name.endsWith("-dependency-notice.json")), []);
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});

test("깔린 판 알림 — verify·doctor 출력 맨 위에 판을 찍고, lock 이 옛 판이면 gg update 를 안내하며, update 가 판을 올린다", async () => {
  const pkg = JSON.parse(await readFile(join(harnessRoot, "package.json"), "utf8"));
  assert.match(await readFile(gg, "utf8"), new RegExp(`const HARNESS_VERSION = "${pkg.version.replaceAll(".", "\\.")}"`), "실행기의 판과 package.json 이 같아야 한다");
  const project = await makeProject();
  try {
    await writeFile(join(project, "package.json"), JSON.stringify({ name: "svc", private: true, type: "module", scripts: { test: "node --test" } }));
    await rm(join(project, "package-lock.json"));
    const verify = await runGg(project, ["verify", "--no-tests"]);
    assert.equal(Object.keys(printed(verify))[0], "harness_versions");
    assert.equal(printed(verify).harness_versions.installed, pkg.version);
    assert.equal(printed(verify).harness_versions.lock_harness_version, pkg.version);
    const doctor = await runGg(project, ["doctor"]);
    assert.equal(Object.keys(printed(doctor))[0], "harness_versions");
    const lockPath = join(project, ".vibecode-harness", "harness.lock.json");
    const lock = JSON.parse(await readFile(lockPath, "utf8"));
    lock.harness_version = "0.3.0";
    await writeFile(lockPath, JSON.stringify(lock, null, 2));
    const old = await runGg(project, ["verify", "--no-tests"]);
    assert.ok(printed(old).advisories.some((line) => /0\.3\.0 으로 깔렸고.*gg update/.test(line)), JSON.stringify(printed(old).advisories));
    // 지문 불일치 사유는 원인과 고치는 법을 함께 말한다.
    const runner = join(project, ".vibecode-harness", "bin", "gg.mjs");
    await writeFile(runner, `${await readFile(runner, "utf8")}\n// changed\n`);
    const tampered = await runGg(project, ["verify", "--no-tests"]);
    assert.equal(tampered.code, 10);
    assert.match(printed(tampered).policy_failures.join("\n"), /프로젝트 실행기 사본이 변경.*lock 의 harness_version: 0\.3\.0.*gg update --project/);
    const update = await runGg(project, ["update"]);
    assert.equal(update.code, 0, update.stdout + update.stderr);
    assert.equal(JSON.parse(await readFile(lockPath, "utf8")).harness_version, pkg.version);
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});
