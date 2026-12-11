#!/usr/bin/env node
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";

function checkerFacts(summary, report) {
  const gate = report?.gate;
  const findings = report?.findings;
  const countsKnown = Array.isArray(findings) && findings.every((item) => typeof item?.category === "string");
  function count(category, supplemental) {
    if (!countsKnown || !Number.isSafeInteger(supplemental) || supplemental < 0) return null;
    return Math.max(supplemental, findings.filter((item) => item.category === category).length);
  }
  return {
    verdict: gate?.verdict ?? null,
    complete: summary.complete === true && summary.exit_code === 0 && gate?.complete === true &&
      gate.blocked_source === false && gate.blocked_dependency === false &&
      !report.profile_fallback && Array.isArray(report.scanned_files) && report.scanned_files.length > 0,
    secret_count: count("secret-scanning", summary.secret_count),
    privacy_count: count("privacy-public-sector", summary.privacy_count)
  };
}

// Called by the isolated control-plane collector after authenticating the job.
// The project and its test process must have no access to this write identity.
export async function recordEvidence(config, tree, axis, facts, rawPath) {
  if (config.schema_version !== 1 || !config.project_id || !isAbsolute(config.proof_directory) ||
      !/^[a-f0-9]{64}$/.test(config.policy_sha256) || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(tree) ||
      !["policy", "dependencies", "tests", "checker"].includes(axis) ||
      !Number.isSafeInteger(config.max_age_seconds) || config.max_age_seconds <= 0) throw new Error("등록 정보 오류");
  if (!["passed", "held", "failed"].includes(facts.status) || !isAbsolute(rawPath)) throw new Error("검사 결과 오류");
  if (facts.schema_version !== 1 || facts.project_id !== config.project_id || facts.tree !== tree ||
      facts.axis !== axis || facts.policy_sha256 !== config.policy_sha256) throw new Error("검사 작업과 발행 대상 불일치");
  const checked = Date.parse(facts.checked_at);
  const expires = Date.parse(facts.expires_at);
  if (!Number.isFinite(checked) || !Number.isFinite(expires) || checked > Date.now() || expires <= checked) throw new Error("검사 유효기간 오류");
  const dir = join(config.proof_directory, config.policy_sha256, tree);
  const objects = join(config.proof_directory, "objects");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await mkdir(objects, { recursive: true, mode: 0o700 });
  const id = randomUUID();
  const tempRaw = join(objects, "." + id);
  const tempRecord = join(dir, "." + id);
  try {
    await copyFile(rawPath, tempRaw);
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(tempRaw)) hash.update(chunk);
    const digest = hash.digest("hex");
    const checker = axis === "checker" ? checkerFacts(facts, JSON.parse(await readFile(tempRaw, "utf8"))) : {};
    await rename(tempRaw, join(objects, digest));
    const record = { ...facts, ...checker, schema_version: 1, project_id: config.project_id, tree, axis,
      policy_sha256: config.policy_sha256, evidence_sha256: digest,
      expires_at: new Date(Math.min(expires, checked + config.max_age_seconds * 1000)).toISOString() };
    await writeFile(tempRecord, JSON.stringify(record) + "\n", { flag: "wx", mode: 0o600 });
    await rename(tempRecord, join(dir, axis + ".json"));
    return digest;
  } finally {
    await Promise.all([rm(tempRaw, { force: true }), rm(tempRecord, { force: true })]);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  try {
    const [configPath, tree, axis, summaryPath, rawPath] = process.argv.slice(2);
    const config = JSON.parse(await readFile(configPath, "utf8"));
    const summary = JSON.parse(await readFile(summaryPath, "utf8"));
    console.log(await recordEvidence(config, tree, axis, summary, rawPath));
  } catch {
    console.error("검사 근거 발행 실패");
    process.exitCode = 41;
  }
}
