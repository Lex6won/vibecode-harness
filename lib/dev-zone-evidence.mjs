#!/usr/bin/env node
// Reads only the trusted worker store. Each service gets its own read-only mount.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

async function within(root, ...parts) {
  const target = await realpath(join(root, ...parts));
  const rel = relative(root, target);
  if (!rel || isAbsolute(rel) || rel === ".." || rel.startsWith(".." + sep)) throw new Error("근거 저장소 경계 불일치");
  return target;
}

export async function readEvidence(store, maxAgeSeconds, request, now = Date.now()) {
  if (!isAbsolute(store) || !Number.isSafeInteger(maxAgeSeconds) || maxAgeSeconds < 1 ||
      !/^[0-9a-f]{64}$/.test(request.policy_sha256) || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(request.tree) ||
      !["policy", "dependencies", "tests", "checker"].includes(request.axis)) throw new Error("검사 요청 형식 오류");
  const root = await realpath(store);
  const manifest = await within(root, request.policy_sha256, request.tree, request.axis + ".json");
  const record = JSON.parse(await readFile(manifest, "utf8"));
  for (const key of ["schema_version", "project_id", "policy_sha256", "tree", "axis"]) {
    if (record[key] !== request[key]) throw new Error("근거 대상 불일치");
  }
  const recorded = Date.parse(record.checked_at);
  const expires = Date.parse(record.expires_at);
  if (!Number.isFinite(recorded) || !Number.isFinite(expires) || recorded > now || now >= expires || now - recorded >= maxAgeSeconds * 1000) throw new Error("유효한 검사 시각 없음");
  if (typeof record.evidence_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(record.evidence_sha256)) throw new Error("원본 근거 지문 없음");
  const raw = await within(root, "objects", record.evidence_sha256);
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(raw)) digest.update(chunk);
  if (digest.digest("hex") !== record.evidence_sha256) throw new Error("원본 근거 지문 불일치");
  return { ...record, run_id: request.run_id };
}
