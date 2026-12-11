import assert from "node:assert/strict";
import { recordEvidence } from "../bin/dev-zone-record.mjs";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { existsSync } from "node:fs";
import test from "node:test";
import { checkCandidate } from "../bin/dev-zone-commit.mjs";
import { readEvidence } from "../lib/dev-zone-evidence.mjs";

const git = process.env.PATH.split(delimiter).map((dir) => join(dir, process.platform === "win32" ? "git.exe" : "git")).find(existsSync);
const checks = {
  policy: { complete: true },
  dependencies: { lock_complete: true, receipts_match: true, intel_current: true, cooldown_clear: true },
  tests: { passed_count: 1, failed_count: 0, required_suites_complete: true },
  checker: { exit_code: 0, verdict: "approved", complete: true, data_files_complete: true, secret_count: 0, privacy_count: 0 }
};

test("정본 후보 검사와 개발존 근거 보관 계약", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "harness-candidate-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = join(root, "project");
  const store = join(root, "proof");
  const audit = join(root, "audit");
  await Promise.all([mkdir(repo), mkdir(join(store, "objects"), { recursive: true }), mkdir(audit)]);
  const g = (...args) => execFileSync(git, ["-C", repo, ...args], { encoding: "utf8" }).trim();
  g("init", "--quiet");
  await writeFile(join(repo, "app.py"), "print(1)\n");
  await writeFile(join(repo, "example.csv"), "group,total\nA,3\n");
  g("add", "app.py", "example.csv");
  const tree = g("write-tree");
  const policy = "b".repeat(64);
  const dir = join(store, policy, tree);
  await mkdir(dir, { recursive: true });
  const config = { schema_version: 1, repository: repo, project_id: "pilot", policy_sha256: policy, git, evidence_directory: audit, actor_kind: "agent", proof_directory: store, max_age_seconds: 300 };
  const configPath = join(root, "config.json");
  const records = {};
  const save = (axis) => writeFile(join(dir, axis + ".json"), JSON.stringify(records[axis]));
  for (const [axis, fields] of Object.entries(checks)) {
    const raw = JSON.stringify(axis === "checker" ? {
      gate: { verdict: "approved", complete: true, blocked_source: false, blocked_dependency: false },
      findings: [], scanned_files: ["app.py", "example.csv"]
    } : fields);
    const rawPath = join(root, axis + ".raw");
    await writeFile(rawPath, raw);
    records[axis] = { schema_version: 1, project_id: "pilot", policy_sha256: policy, tree, axis, status: "passed",
      checked_at: new Date().toISOString(), expires_at: new Date(Date.now() + 300_000).toISOString(), ...fields };
    if (axis === "checker") records[axis].data_files_checked = [{ path: "example.csv", blob: g("rev-parse", ":example.csv") }];
    await assert.rejects(recordEvidence(config, tree, axis, { ...records[axis], tree: "0".repeat(40) }, rawPath), /대상 불일치/);
    await recordEvidence(config, tree, axis, records[axis], rawPath);
    records[axis] = JSON.parse(await readFile(join(dir, axis + ".json"), "utf8"));
  }
  await writeFile(configPath, JSON.stringify(config));
  const check = (commit) => checkCandidate(configPath, commit, repo);
  const success = await check();
  assert.equal(success.status, "passed");
  assert.deepEqual(JSON.parse(await readFile(join(audit, success.run_id + ".json"), "utf8")), success);
  g("-c", "user.name=Tester", "-c", "user.email=test@example.invalid", "commit", "-qm", "pilot", "-m", "Agent-Generated: true");
  assert.equal((await check(g("rev-parse", "HEAD"))).status, "passed");
  g("-c", "user.name=Tester", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-qm", "missing marker");
  await assert.rejects(check(g("rev-parse", "HEAD")), /표시/);
  await assert.rejects(checkCandidate(configPath, undefined, root));
  await writeFile(join(repo, "app.py"), "print(2)\n");
  g("add", "app.py");
  assert.equal((await check()).failed_axis, "policy");
  g("reset", "--quiet", "HEAD", "--", "app.py");
  for (const [axis, field, value] of [
    ["dependencies", "receipts_match", false], ["tests", "passed_count", 0], ["checker", "privacy_count", 1],
    ["checker", "secret_count", 1], ["checker", "data_files_checked", []], ["checker", "data_files_complete", false], ["checker", "verdict", "conditional"]
  ]) {
    const old = records[axis][field];
    records[axis][field] = value;
    await save(axis);
    const result = await check();
    assert.equal(result.status, "held");
    assert.equal(result.failed_axis, axis);
    if (field === "verdict") assert.equal(result.checks.checker.verdict, value);
    records[axis][field] = old;
    await save(axis);
  }
  for (const category of ["secret-scanning", "privacy-public-sector"]) {
    const rawPath = join(root, "checker.raw");
    const report = JSON.parse(await readFile(rawPath, "utf8"));
    report.findings = [{ category }];
    await writeFile(rawPath, JSON.stringify(report));
    await recordEvidence(config, tree, "checker", records.checker, rawPath);
    assert.equal((await check()).failed_axis, "checker");
  }
  const request = { ...records.policy, run_id: "test" };
  await assert.rejects(readEvidence(store, 300, request, Date.now() + 3600_000), /시각/);
  await writeFile(join(store, "objects", records.policy.evidence_sha256), "changed");
  assert.equal((await check()).failed_axis, "policy");
});
