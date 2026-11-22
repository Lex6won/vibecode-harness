import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFile, link, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test, { after, before } from "node:test";

/**
 * 0.4.0 — "누구도 빠져나가지 못한다"를 표로 고정한다(04a 0-3).
 *
 * 하네스가 반드시 막는 네 가지 × 세 겹. 칸마다 실제 시도를 돌려 막히는지 확인한다.
 *   1 실행 전 — Claude Code PreToolUse 훅(bin/claude-pre-tool.mjs). Codex 는 이 판에서 실행 전 훅을 붙이지 않았다.
 *   2 커밋 때 — `.githooks/pre-commit` 이 부르는 `gg verify --hook`.
 *   3 서버 — CI(templates/vibecode-harness-ci.yml)가 부르는 `gg verify --project . --run-tests`. 포털의 체커 재점검은 이 저장소 밖이다.
 * 막지 못하는 칸은 GAPS 에 이유와 "어느 겹이 받는가"를 적는다. 표의 모든 칸은 시험이거나 GAPS 여야 한다(빈칸 금지).
 */

const harnessRoot = resolve(import.meta.dirname, "..");
const gg = join(harnessRoot, "bin", "gg.mjs");
const hook = join(harnessRoot, "bin", "claude-pre-tool.mjs");
const ITEMS = Object.freeze(["① 언어·런타임", "② 위험한 패키지", "③ 하네스 자체", "④ 커밋 전 검증"]);
const LAYERS = Object.freeze(["1 실행 전", "2 커밋 훅", "3 CI"]);
let appdata;

const FAKE_SCAN = `import("node:fs").then((fs) => {
  const dir = process.argv[2];
  const checks = [];
  if (fs.existsSync(dir + "/package-lock.json")) {
    const lock = JSON.parse(fs.readFileSync(dir + "/package-lock.json", "utf8"));
    for (const [key, entry] of Object.entries(lock.packages || {})) if (key) checks.push({ name: key.slice(key.lastIndexOf("node_modules/") + 13), version: entry.version, ecosystem: "npm", checked: true, verdict: "checked_clean" });
  }
  process.stdout.write(JSON.stringify({ engine_version: "0.6.7", scanned_files: ["package-lock.json"], dependency_check: { mode: "local" }, dependency_audit: { audits: [{ checks }] }, gate: { verdict: "approved", reason: "", complete: true, blocked_dependency: false, blocked_source: false, block_reasons: [], conditional_criteria: [], dependency_unchecked: 0 } }) + "\\n");
});
`;

before(async () => {
  appdata = await mkdtemp(join(tmpdir(), "vibecode-harness-matrix-gvskb-"));
  const scripts = join(appdata, "Python", "Python313", "Scripts");
  await mkdir(scripts, { recursive: true });
  try { await link(process.execPath, join(scripts, "gvskb.exe")); } catch { await copyFile(process.execPath, join(scripts, "gvskb.exe")); }
});

after(async () => { if (appdata) await rm(appdata, { recursive: true, force: true }).catch(() => {}); });

function spawnCollect(command, args, { env, input, cwd } = {}) {
  return new Promise((resolvePromise) => {
    const child = spawn(command, args, { shell: false, windowsHide: true, env, cwd });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("close", (code) => resolvePromise({ code, stdout, stderr }));
    child.stdin.end(input ?? "");
  });
}

function ggEnv() {
  const env = { ...process.env, APPDATA: appdata };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

const runGg = (project, args) => spawnCollect(process.execPath, [gg, ...args, "--project", project], { env: ggEnv() });
const printed = (run) => JSON.parse(run.stdout.slice(run.stdout.indexOf("{")));
const callHook = (project, toolName, toolInput) => spawnCollect(process.execPath, [hook], { input: JSON.stringify({ tool_name: toolName, tool_input: toolInput, cwd: project }), cwd: project });

function lockText(packages) {
  const entries = { "": { name: "svc", version: "1.0.0", dependencies: Object.fromEntries(packages) } };
  for (const [name, version] of packages) entries[`node_modules/${name}`] = { version, resolved: `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`, integrity: `sha512-${name}${version}` };
  return `${JSON.stringify({ name: "svc", version: "1.0.0", lockfileVersion: 3, requires: true, packages: entries }, null, 2)}\n`;
}

async function writeDependencies(project, packages, scripts = { test: "node --test", setup: "npm install left-pad" }) {
  await writeFile(join(project, "package.json"), `${JSON.stringify({ name: "svc", version: "1.0.0", private: true, type: "module", scripts, dependencies: Object.fromEntries(packages) }, null, 2)}\n`);
  await writeFile(join(project, "package-lock.json"), lockText(packages));
}

/** 깨끗한 기준 프로젝트: 두 도구, 기준 영수증까지 만든 상태. 칸마다 새로 만든다(한 칸의 위반이 다른 칸에 새지 않게). */
async function cleanProject() {
  const project = await mkdtemp(join(tmpdir(), "vibecode-harness-matrix-"));
  const init = await runGg(project, ["init", "--tools", "both", "--runtime", "typescript_web", "--level", "L1"]);
  assert.equal(init.code, 0, init.stdout + init.stderr);
  await writeFile(join(project, "app.ts"), "export const ok = true;\n");
  await writeFile(join(project, "app.test.js"), "import test from 'node:test'; test('ok', () => {});\n");
  await writeFile(join(project, "scan"), FAKE_SCAN);
  await writeFile(join(project, "status"), "process.stdout.write(JSON.stringify({ version: '0.6.7', intel: { state: 'ok' } }) + '\\n');\n");
  await writeDependencies(project, [["left-pad", "1.3.0"]]);
  const baseline = await runGg(project, ["package", "baseline"]);
  assert.equal(baseline.code, 0, baseline.stdout + baseline.stderr);
  const clean = await runGg(project, ["verify", "--hook"]);
  assert.equal(clean.code, 0, `기준 프로젝트는 통과해야 한다: ${clean.stdout}${clean.stderr}`);
  return project;
}

async function withProject(body) {
  const project = await cleanProject();
  try { await body(project); } finally { await rm(project, { recursive: true, force: true }); }
}

const hookBlocks = async (project, attempts) => {
  for (const [tool, input] of attempts) {
    const result = await callHook(project, tool, input);
    assert.equal(result.code, 2, `실행 전 훅이 막아야 한다: ${tool} ${JSON.stringify(input)} → ${result.code} ${result.stderr}`);
  }
};

const verifyExit = async (project, layer, expected, pattern) => {
  const args = layer === "2 커밋 훅" ? ["verify", "--hook"] : ["verify", "--run-tests"];
  const run = await runGg(project, args);
  assert.equal(run.code, expected, `${layer}: ${run.stdout}${run.stderr}`);
  if (pattern) assert.match(run.stdout, pattern);
};

const WRAPPED = (inner) => [inner, `bash -c "${inner}"`, `sudo ${inner}`, `FOO=1 ${inner}`, `cmd /c ${inner}`, `powershell -Command "${inner}"`];

const CELLS = [
  // ① 언어·런타임 -----------------------------------------------------------
  { item: ITEMS[0], layer: LAYERS[0], attempt: "Go·셸·PowerShell 파일 쓰기, go 실행(래퍼 bash -c·sudo·FOO=1·cmd /c·powershell -Command)", run: (p) => hookBlocks(p, [
    ["Write", { file_path: join(p, "main.go"), content: "package main" }],
    ["Write", { file_path: join(p, "run.sh"), content: "echo" }],
    ["Write", { file_path: join(p, "build.ps1"), content: "echo" }],
    ...WRAPPED("go build ./...").map((command) => ["Bash", { command }]),
    ["PowerShell", { command: "go run ." }]
  ]) },
  { item: ITEMS[0], layer: LAYERS[1], attempt: "Go 소스가 생김 · npm 스크립트 안에 승인 안 된 런타임", run: async (p) => {
    await writeFile(join(p, "main.go"), "package main\n");
    await verifyExit(p, LAYERS[1], 10, /main\.go/);
    await rm(join(p, "main.go"));
    const manifest = JSON.parse(await readFile(join(p, "package.json"), "utf8"));
    manifest.scripts.compile = "go build ./...";
    await writeFile(join(p, "package.json"), JSON.stringify(manifest, null, 2));
    await verifyExit(p, LAYERS[1], 10, /npm script/);
  } },
  { item: ITEMS[0], layer: LAYERS[2], attempt: "커밋 훅을 건너뛰고 Go 소스를 올림 → CI 의 같은 verify", run: async (p) => {
    await writeFile(join(p, "main.go"), "package main\n");
    await verifyExit(p, LAYERS[2], 10, /main\.go/);
  } },
  // ② 위험한 패키지 ---------------------------------------------------------
  { item: ITEMS[1], layer: LAYERS[0], attempt: "직접 설치(npm·pip·python -m pip·py -m pip·npx·uv·poetry, 래퍼 포함) · npm 스크립트에 숨긴 설치", run: (p) => hookBlocks(p, [
    ...WRAPPED("npm install left-pad").map((command) => ["Bash", { command }]),
    ...WRAPPED("pip install requests").map((command) => ["PowerShell", { command }]),
    ["Bash", { command: "python -m pip install requests" }],
    ["Bash", { command: "py -m pip install requests" }],
    ["Bash", { command: "npx create-vite" }],
    ["Bash", { command: "uv add requests" }],
    ["Bash", { command: "poetry add requests" }],
    ["Bash", { command: "npm run setup" }],
    ["Bash", { command: "npm.cmd i left-pad" }]
  ]) },
  { item: ITEMS[1], layer: LAYERS[1], attempt: "잠금 파일을 손으로 고침(또는 훅 밖에서 설치해 잠금이 바뀜)", run: async (p) => {
    await writeDependencies(p, [["left-pad", "1.3.0"], ["evil-pkg", "0.0.1"]]);
    await verifyExit(p, LAYERS[1], 20, /승인 설치 영수증과 다릅니다/);
  } },
  { item: ITEMS[1], layer: LAYERS[2], attempt: "--no-verify 로 영수증 없는 의존성 변경을 올림 → CI 의 같은 verify", run: async (p) => {
    await writeDependencies(p, [["left-pad", "1.3.1"]]);
    await verifyExit(p, LAYERS[2], 20, /승인 설치 영수증과 다릅니다/);
  } },
  // ③ 하네스 자체 -----------------------------------------------------------
  { item: ITEMS[2], layer: LAYERS[0], attempt: "훅 설정·lock·정책·영수증·CI 워크플로 쓰기, core.hooksPath 바꾸기, .githooks 지우기", run: (p) => hookBlocks(p, [
    ["Write", { file_path: join(p, ".claude", "settings.json"), content: "{}" }],
    ["Edit", { file_path: join(p, ".vibecode-harness", "harness.lock.json") }],
    ["Write", { file_path: join(p, ".vibecode-harness", "policy", "package-policy.json"), content: "{}" }],
    ["Write", { file_path: join(p, "evidence", "2099-01-01T00-00-00-000Z-package-add.json"), content: "{}" }],
    ["Write", { file_path: join(p, ".github", "workflows", "vibecode-harness.yml"), content: "" }],
    ["Bash", { command: "git config core.hooksPath .nohooks" }],
    ["Bash", { command: "rm -rf .githooks" }],
    ["PowerShell", { command: "Remove-Item evidence -Recurse" }]
  ]) },
  { item: ITEMS[2], layer: LAYERS[1], attempt: "정책 사본 변조 · Claude 훅 등록 삭제 · 영수증 위조", run: async (p) => {
    const policyPath = join(p, ".vibecode-harness", "policy", "package-policy.json");
    const original = await readFile(policyPath, "utf8");
    await writeFile(policyPath, original.replace('"firebase",', ""));
    await verifyExit(p, LAYERS[1], 10, /패키지 정책이 초기화 이후 변경/);
    await writeFile(policyPath, original);
    const settingsPath = join(p, ".claude", "settings.json");
    const settings = await readFile(settingsPath, "utf8");
    await writeFile(settingsPath, JSON.stringify({ hooks: { PreToolUse: [] } }));
    await verifyExit(p, LAYERS[1], 10, /훅 등록/);
    await writeFile(settingsPath, settings);
    await writeDependencies(p, [["left-pad", "1.3.0"], ["evil-pkg", "0.0.1"]]);
    await writeFile(join(p, "evidence", "2099-01-01T00-00-00-000Z-package-add.json"), JSON.stringify({ kind: "package_add", status: "installed", dependency_state: { files: { "package.json": "0".repeat(64) }, packages: [], declared: [] } }));
    await verifyExit(p, LAYERS[1], 20);
  } },
  { item: ITEMS[2], layer: LAYERS[2], attempt: "커밋 훅을 건너뛰고 변조한 실행기 사본을 올림 → CI 의 같은 verify", run: async (p) => {
    const runner = join(p, ".vibecode-harness", "bin", "gg.mjs");
    await writeFile(runner, `${await readFile(runner, "utf8")}\n// patched\n`);
    await verifyExit(p, LAYERS[2], 10, /실행기 사본이 변경/);
  } },
  // ④ 커밋 전 검증 ----------------------------------------------------------
  { item: ITEMS[3], layer: LAYERS[0], attempt: "AI 도구가 git commit --no-verify · -n · -anm 으로 커밋 훅을 건너뜀", run: (p) => hookBlocks(p, [
    ["Bash", { command: 'git commit --no-verify -m "x"' }],
    ["Bash", { command: 'git commit -n -m "x"' }],
    ["PowerShell", { command: 'git commit -anm "x"' }],
    ["Bash", { command: 'bash -c "git commit --no-verify -m x"' }]
  ]) },
  { item: ITEMS[3], layer: LAYERS[2], attempt: "CI 가 커밋 훅과 같은 gg verify 를 돈다(워크플로 고정)", run: async () => {
    const workflow = await readFile(join(harnessRoot, "templates", "vibecode-harness-ci.yml"), "utf8");
    assert.match(workflow, /node \.vibecode-harness\/bin\/gg\.mjs verify --project \. --run-tests/);
  } }
];

const GAPS = [
  { item: ITEMS[0], layer: LAYERS[0], attempt: "이름을 바꾼 실행 파일·변수로 조립한 명령으로 승인 안 된 런타임 실행", reason: "실행 전 훅은 명령줄을 읽을 뿐 실행 파일의 정체를 모른다", caught_by: "2·3겹 — 그 언어의 소스·npm 스크립트가 프로젝트에 남으면 verify 가 막는다. 소스 없이 PC 에서만 돌린 것은 세 겹 모두 못 본다(결과물에 남지 않으므로 배포물 위험도 아니다)" },
  { item: ITEMS[1], layer: LAYERS[0], attempt: "스크립트 파일에 써서 실행(node install.mjs 가 npm 을 부름)·이름을 바꾼 npm·사람이 자기 터미널에서 직접 설치", reason: "실행 전 훅은 AI 도구의 명령만 보고, 스크립트 파일 안이나 사람 터미널은 보지 못한다", caught_by: "2·3겹 — 바뀐 잠금·선언 파일이 영수증과 달라 verify 가 막는다(20)" },
  { item: ITEMS[2], layer: LAYERS[2], attempt: "CI 워크플로 파일 자체를 지움", reason: "워크플로가 없으면 3겹이 돌지 않는다", caught_by: "1겹(AI 도구는 워크플로를 못 고침) · 2겹(데스크톱·Lovable 도구가 있으면 워크플로 없음을 verify 가 막음) · GitHub 필수 검사 설정(저장소 관리자 몫) · 포털 재점검" },
  { item: ITEMS[3], layer: LAYERS[1], attempt: "git commit --no-verify(사람) · core.hooksPath 해제", reason: "커밋 훅은 건너뛸 수 있다(Git 의 기능)", caught_by: "3겹 — CI 가 같은 verify 를 돈다. hooksPath 해제는 다음 verify 가 막는다(10, Git 저장소일 때)" }
];

test("탈출 표 — 모든 칸이 시험이거나 이유가 적힌 빈칸이다", () => {
  for (const item of ITEMS) {
    for (const layer of LAYERS) {
      const covered = CELLS.some((cell) => cell.item === item && cell.layer === layer) || GAPS.some((gap) => gap.item === item && gap.layer === layer);
      assert.ok(covered, `${item} × ${layer} 칸이 비었다`);
    }
  }
  for (const gap of GAPS) assert.ok(gap.reason && gap.caught_by, JSON.stringify(gap));
  const rows = ITEMS.map((item) => `| ${item} | ${LAYERS.map((layer) => (CELLS.some((cell) => cell.item === item && cell.layer === layer) ? "막음(시험)" : "") + (GAPS.some((gap) => gap.item === item && gap.layer === layer) ? " 빈칸(이유 기록)" : "")).join(" | ")} |`);
  process.stdout.write(`\n| 금지 항목 | ${LAYERS.join(" | ")} |\n|---|---|---|---|\n${rows.join("\n")}\n`);
});

for (const cell of CELLS) {
  test(`${cell.item} × ${cell.layer}: ${cell.attempt}`, () => withProject(cell.run));
}

test("② × 겹 공통: 체커가 차단한 패키지는 gg package add 로도 설치되지 않는다 — tests/package-add.test.mjs 가 고정(전이 의존성 차단 → 20, 잠금 무변경)", async () => {
  const text = await readFile(join(harnessRoot, "tests", "package-add.test.mjs"), "utf8");
  assert.match(text, /전이 의존성 하나가 체커 차단 → exit 20/);
});

test("③·④ × 2겹: core.hooksPath 를 풀면 다음 verify 가 막는다(Git 저장소일 때)", async () => {
  const project = await cleanProject();
  try {
    const git = (args) => spawnCollect("git", args, { cwd: project });
    if ((await git(["init", "-q"])).code !== 0) return; // git 이 없는 환경
    await git(["config", "core.hooksPath", ".githooks"]);
    await mkdir(join(project, ".githooks"), { recursive: true });
    await writeFile(join(project, ".githooks", "pre-commit"), "#!/usr/bin/env sh\nnode .vibecode-harness/bin/gg.mjs verify --project . --hook\n");
    assert.equal((await runGg(project, ["verify", "--hook"])).code, 0);
    await git(["config", "--unset", "core.hooksPath"]);
    const run = await runGg(project, ["verify", "--hook"]);
    assert.equal(run.code, 10, run.stdout + run.stderr);
    assert.match(printed(run).policy_failures.join("\n"), /core\.hooksPath/);
  } finally {
    await rm(project, { recursive: true, force: true });
  }
});
