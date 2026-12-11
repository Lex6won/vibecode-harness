#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { realpath, readFile, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { readEvidence } from "../lib/dev-zone-evidence.mjs";
import { languageFailureForPath } from "../lib/policy-engine.mjs";

const axes = ["policy", "dependencies", "tests", "checker"];
const sha256 = /^[0-9a-f]{64}$/;
const objectId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const cleanEnvironment = () => Object.fromEntries(["PATH", "SystemRoot", "TEMP", "TMP", "TMPDIR", "LANG"]
  .filter((key) => process.env[key]).map((key) => [key, process.env[key]]));

function execute(command, args, options) {
  const result = spawnSync(command, args, {
    encoding: "utf8", windowsHide: true, timeout: 120_000, maxBuffer: 1024 * 1024,
    env: cleanEnvironment(), ...options
  });
  if (result.error || result.status !== 0) throw new Error("실행 실패 또는 시간 초과");
  return result.stdout.trim();
}

async function externalPath(path, repo) {
  if (typeof path !== "string" || !isAbsolute(path)) throw new Error("관리 경로는 절대경로여야 합니다.");
  const canonical = await realpath(path);
  const rel = relative(repo, canonical);
  if (!(rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel))) throw new Error("관리 경로가 프로젝트 안에 있습니다.");
  return canonical;
}

export function acceptEvidence(axis, result, request, dataFiles = []) {
  for (const field of ["schema_version", "run_id", "project_id", "policy_sha256", "tree", "axis"]) {
    if (result?.[field] !== request[field]) throw new Error("검사 대상 또는 응답 버전 불일치");
  }
  if (result.status !== "passed" || typeof result.evidence_sha256 !== "string" || !sha256.test(result.evidence_sha256)) throw new Error("통과 근거 없음");
  if (axis === "policy" && result.complete !== true) throw new Error("정책 검사 미완료");
  if (axis === "dependencies" && !(result.lock_complete === true && result.receipts_match === true && result.intel_current === true && result.cooldown_clear === true)) {
    throw new Error("잠금·영수증·위협정보·대기기간 미확인");
  }
  if (axis === "tests" && !(Number.isSafeInteger(result.passed_count) && result.passed_count > 0 && result.required_suites_complete === true && result.failed_count === 0)) {
    throw new Error("필수 테스트 미실행 또는 실패");
  }
  if (axis === "checker" && !(result.verdict === "approved" && result.complete === true && result.data_files_complete === true && result.secret_count === 0 && result.privacy_count === 0)) {
    throw new Error("체커 판정 또는 자료·비밀값 검사 미충족");
  }
  if (axis === "checker" && dataFiles.length) {
    const checked = new Map((result.data_files_checked ?? []).map((item) => [item.path, item.blob]));
    if (!dataFiles.every((file) => checked.get(file.path) === file.blob)) throw new Error("후보 자료 파일의 개별 검사 근거 누락");
  }
}

function inspectTree(listing) {
  const dataFiles = [];
  for (const row of listing.split("\0").filter(Boolean)) {
    const end = row.indexOf("\t");
    const [mode, type, blob] = row.slice(0, end).split(" ");
    const path = row.slice(end + 1);
    if (end < 0 || type !== "blob" || !["100644", "100755"].includes(mode) || !objectId.test(blob)) throw new Error("별도 반입 검토가 필요한 링크 또는 하위 저장소");
    if (languageFailureForPath("gg_standard", path)) throw new Error("기관 표준 밖의 구현 언어");
    if (/\.(?:csv|tsv|xlsx?|xlsm|xlsb|ods|db|sqlite[23]?|mdb|accdb)$/i.test(path)) dataFiles.push({ path, blob });
  }
  return dataFiles;
}

// The control plane supplies the config and invokes this installed binary, including on merge.
// A worker receives an immutable Git tree ID. Its launcher owns checkout isolation and the raw evidence.
export async function checkCandidate(configPath, commit, project = process.cwd()) {
  const repo = await realpath(project);
  const config = JSON.parse(await readFile(await externalPath(configPath, repo), "utf8"));
  if (config.schema_version !== 1 || await realpath(config.repository) !== repo || !isAbsolute(config.repository) ||
      typeof config.project_id !== "string" || !config.project_id.trim() || !sha256.test(config.policy_sha256) ||
      !["agent", "human"].includes(config.actor_kind)) throw new Error("프로젝트 등록 정보 불일치");
  const gitPath = await externalPath(config.git, repo);
  const gitEnv = { ...cleanEnvironment(), GIT_NO_REPLACE_OBJECTS: "1" };
  // Git sets an alternate index for partial commits. The server owns this invocation.
  for (const key of ["GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES"]) {
    if (process.env[key]) gitEnv[key] = process.env[key];
  }
  const git = (...args) => execute(gitPath, ["-C", repo, ...args], { env: gitEnv });
  if (commit !== undefined && (typeof commit !== "string" || !objectId.test(commit))) throw new Error("커밋 전체 ID가 필요합니다.");
  const bare = git("rev-parse", "--is-bare-repository") === "true";
  if (await realpath(git("rev-parse", bare ? "--absolute-git-dir" : "--show-toplevel")) !== repo) throw new Error("정본 루트 불일치");
  if (commit && git("cat-file", "-t", commit) !== "commit") throw new Error("커밋 객체가 아닙니다.");
  const candidate = () => commit ? git("rev-parse", commit + "^{tree}") : git("write-tree");
  const tree = candidate();
  if (!objectId.test(tree)) throw new Error("후보 트리를 확인할 수 없습니다.");
  if (commit && config.actor_kind === "agent" && git("show", "-s", "--format=%(trailers:key=Agent-Generated,valueonly)", commit) !== "true") {
    throw new Error("에이전트 커밋 표시 누락");
  }
  const audit = await externalPath(config.evidence_directory, repo);
  const proofs = await externalPath(config.proof_directory, repo);
  const run = { schema_version: 1, run_id: randomUUID(), project_id: config.project_id, tree, policy_sha256: config.policy_sha256,
    actor_kind: config.actor_kind, commit: commit ?? null, checked_at: new Date().toISOString(), status: "held", checks: {} };
  let axis = "configuration";
  try {
    axis = "policy";
    const dataFiles = inspectTree(git("ls-tree", "-r", "-z", tree));
    let validUntil = Infinity;
    for (axis of axes) {
      const request = { schema_version: 1, run_id: run.run_id, project_id: run.project_id, policy_sha256: run.policy_sha256, tree, axis, repository: repo };
      const evidence = await readEvidence(proofs, config.max_age_seconds, request);
      validUntil = Math.min(validUntil, Date.parse(evidence.expires_at), Date.parse(evidence.checked_at) + config.max_age_seconds * 1000);
      // Preserve the machine verdict even when the commit has to be held.
      run.checks[axis] = { evidence_sha256: sha256.test(evidence?.evidence_sha256) ? evidence.evidence_sha256 : null };
      if (axis === "checker") run.checks[axis].verdict = ["approved", "conditional", "blocked", "undetermined"].includes(evidence?.verdict) ? evidence.verdict : null;
      acceptEvidence(axis, evidence, request, dataFiles);
      run.checks[axis].status = "passed";
    }
    axis = "candidate";
    if (candidate() !== tree || Date.now() >= validUntil) throw new Error("검사 도중 후보가 바뀌었거나 근거가 만료됐습니다.");
    run.status = "passed";
  } catch (error) {
    run.failed_axis = axis;
    // Diagnostics must not leak worker output or raw project data.
    run.reason = error.code ? "검사 실행기 또는 근거 파일을 열 수 없습니다." : error.message;
  }
  await writeFile(join(audit, run.run_id + ".json"), JSON.stringify(run) + "\n", { flag: "wx", mode: 0o600 });
  return run;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  try {
    const [, , config, commit, ...extra] = process.argv;
    if (!config || extra.length) throw new Error("dev-zone-commit <절대 설정 경로> [커밋 전체 ID]");
    const run = await checkCandidate(config, commit);
    console.log(JSON.stringify(run));
    if (run.status !== "passed") process.exitCode = 41;
  } catch {
    console.error("개발존 커밋 보류 — 프로젝트 등록·후보·커밋 표시·감사 기록 경로를 확인하세요.");
    process.exitCode = 41;
  }
}
