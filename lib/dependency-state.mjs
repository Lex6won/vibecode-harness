/**
 * 의존성 상태 — `gg package add`·`gg package baseline` 이 영수증에 남기고, `gg verify`(커밋 훅·CI)가 대조한다(0.4.0).
 *
 * 왜 파일 해시가 아니라 "의존성 지문"인가: package.json 은 scripts·version 처럼 의존성과 무관한 칸도 담는다.
 * 파일 전체 해시를 대조하면 시험 명령 한 줄을 고칠 때마다 커밋이 막혀, 사람들은 영수증을 다시 만드는 법이 아니라
 * 검사를 끄는 법을 배운다. 그래서 파일마다 **의존성에 해당하는 부분만** 정규화해 해시한다.
 *   - package.json: dependencies·devDependencies·optionalDependencies·peerDependencies·overrides·bundleDependencies
 *   - package-lock.json: packages 전체(루트 항목 제외 — 루트는 package.json 을 옮겨 적은 것) + lockfileVersion
 *   - requirements*.txt: 주석·빈 줄을 뺀 줄 전체(줄 이음 `\` 을 풀어서)
 *   - pyproject.toml: 의존성 표·배열(`[project] dependencies`, 이름에 dependencies 가 든 표, `[build-system]`, `[dependency-groups]`).
 *     형식을 읽지 못하면 파일 전체를 지문으로 쓴다 — 못 읽은 것을 비었다고 하지 않는다.
 *
 * 의존성 없음과 비교 불가는 다르다. 선언·잠금이 모두 비어 있으면 present=false — 지킬 것이 없다.
 */
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

export const NPM_DECLARED_GROUPS = Object.freeze(["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]);
export const DEFAULT_APPROVED_REGISTRIES = Object.freeze({ npm: Object.freeze(["https://registry.npmjs.org/"]), pypi: Object.freeze(["https://files.pythonhosted.org/"]) });
/** 커밋 훅이 대조하는 파일 — 프로젝트 루트만 본다. */
export const DEPENDENCY_FILE_PATTERN = /^(?:package\.json|package-lock\.json|requirements[^/\\]*\.txt|pyproject\.toml)$/i;

function sha256Text(text) {
  return createHash("sha256").update(String(text), "utf8").digest("hex");
}

/** 키를 정렬한 JSON — 같은 내용이면 같은 문자열. */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  return JSON.stringify(value ?? null);
}

export function normalizePypiName(name) {
  return String(name || "").trim().toLowerCase().replace(/[-_.]+/g, "-");
}

// ---------------------------------------------------------------------------
// npm
// ---------------------------------------------------------------------------

/** 잠금 파일(v2·v3)의 packages 를 항목 배열로. 루트("")는 뺀다. 형식이 아니면 null. */
export function npmLockEntries(lock) {
  if (!lock || typeof lock !== "object" || !lock.packages || typeof lock.packages !== "object" || Number(lock.lockfileVersion) < 2) return null;
  const entries = [];
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (path === "" || !entry || typeof entry !== "object") continue;
    const marker = path.lastIndexOf("node_modules/");
    const workspace = marker === -1;
    const name = workspace ? String(entry.name || path) : path.slice(marker + "node_modules/".length);
    entries.push({
      path, name, version: typeof entry.version === "string" ? entry.version : null,
      integrity: typeof entry.integrity === "string" ? entry.integrity : null,
      resolved: typeof entry.resolved === "string" ? entry.resolved : null,
      has_install_script: Boolean(entry.hasInstallScript),
      dev: Boolean(entry.dev), optional: Boolean(entry.optional),
      link: Boolean(entry.link), in_bundle: Boolean(entry.inBundle), workspace
    });
  }
  return entries;
}

/** 새로 들어오거나 버전·무결성이 바뀐 항목. `before` 가 없으면 전부 새것이다. */
export function npmChangedEntries(beforeLock, afterLock) {
  const after = npmLockEntries(afterLock) || [];
  const before = new Map((npmLockEntries(beforeLock) || []).map((entry) => [entry.path, entry]));
  return after.filter((entry) => {
    const previous = before.get(entry.path);
    return !previous || previous.version !== entry.version || previous.integrity !== entry.integrity;
  });
}

/**
 * 승인 레지스트리 밖에서 오는 항목. 하네스의 '판정'이 아니라 '검사할 수 있는 입력인가'의 확인이다 —
 * git 주소·임의 URL·로컬 링크는 체커가 이름·버전으로 조회한 것과 다른 내용일 수 있다.
 */
export function npmSourceFailures(entries, approved = DEFAULT_APPROVED_REGISTRIES.npm) {
  const failures = [];
  for (const entry of entries) {
    const label = `${entry.name}${entry.version ? `@${entry.version}` : ""}`;
    if (entry.workspace) failures.push(`${label}: 작업공간(로컬 폴더) 항목은 자동 설치 대상이 아닙니다.`);
    else if (entry.link) failures.push(`${label}: 로컬 링크 항목은 자동 설치 대상이 아닙니다.`);
    else if (entry.in_bundle) failures.push(`${label}: 다른 패키지에 묶여 들어오는 항목은 출처를 확인할 수 없습니다.`);
    else if (!entry.version) failures.push(`${label}: 버전이 없습니다.`);
    else if (!entry.resolved) failures.push(`${label}: 받는 주소(resolved)가 없습니다.`);
    else if (!entry.integrity) failures.push(`${label}: 무결성 해시(integrity)가 없습니다.`);
    else if (!approved.some((prefix) => entry.resolved.startsWith(prefix))) failures.push(`${label}: 승인 레지스트리가 아닌 곳에서 받습니다(${entry.resolved}).`);
  }
  return failures;
}

// ---------------------------------------------------------------------------
// PyPI
// ---------------------------------------------------------------------------

/** requirements 형식 줄들 — 줄 이음을 풀고 주석·빈 줄을 뺀다. */
export function requirementLines(text) {
  const joined = String(text || "").replace(/\\\r?\n/g, " ");
  return joined.split(/\r?\n/).map((line) => line.replace(/(^|\s)#.*$/, "").trim().replace(/\s+/g, " ")).filter(Boolean);
}

/** requirements 줄 → { name, version(== 고정일 때만), spec, hashes[] }. 옵션 줄(-r, --index-url …)은 option 으로. */
export function parseRequirements(text) {
  const out = [];
  for (const line of requirementLines(text)) {
    if (line.startsWith("-")) { out.push({ option: line }); continue; }
    const hashes = [...line.matchAll(/--hash[= ]sha256:([0-9a-f]{64})/gi)].map((match) => match[1].toLowerCase());
    const requirement = line.replace(/\s--hash[= ]\S+/gi, "").trim();
    const match = requirement.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?\s*(.*)$/);
    if (!match) { out.push({ option: line }); continue; }
    const spec = match[3].replace(/\s+/g, "");
    const pinned = spec.match(/^===?([^,;\s]+)$/);
    out.push({ name: match[1], normalized: normalizePypiName(match[1]), version: pinned ? pinned[1] : null, spec, hashes });
  }
  return out;
}

/**
 * `pip install --dry-run --report` 결과 → 설치될 배포본. 휠·sha256·승인 레지스트리가 아니면 failures 에 남긴다.
 * (`--only-binary :all:` 로 풀었으므로 소스 배포본은 원래 나오지 않아야 한다 — 나오면 멈춘다.)
 */
export function pipReportPackages(report, approved = DEFAULT_APPROVED_REGISTRIES.pypi) {
  const failures = [];
  const packages = [];
  const items = Array.isArray(report?.install) ? report.install : null;
  if (!items) return { packages, failures: ["pip 보고서에 install 목록이 없습니다."] };
  for (const item of items) {
    const name = item?.metadata?.name;
    const version = item?.metadata?.version;
    const url = item?.download_info?.url;
    const archive = item?.download_info?.archive_info || {};
    const sha256 = archive.hashes?.sha256 || (typeof archive.hash === "string" && archive.hash.startsWith("sha256=") ? archive.hash.slice(7) : null);
    const label = `${name || "?"}${version ? `==${version}` : ""}`;
    if (!name || !version) { failures.push(`${label}: 이름·버전을 읽을 수 없습니다.`); continue; }
    if (!url) failures.push(`${label}: 받는 주소가 없습니다.`);
    else if (!/\.whl(?:$|[?#])/i.test(url)) failures.push(`${label}: 휠이 없어 자동 설치하지 않습니다(소스 배포본은 설치할 때 코드를 실행합니다).`);
    else if (!approved.some((prefix) => url.startsWith(prefix))) failures.push(`${label}: 승인 레지스트리가 아닌 곳에서 받습니다(${url}).`);
    if (!sha256 || !/^[0-9a-f]{64}$/i.test(sha256)) failures.push(`${label}: sha256 해시가 없습니다.`);
    packages.push({ name, normalized: normalizePypiName(name), version, url: url || null, sha256: sha256 ? sha256.toLowerCase() : null, requested: Boolean(item?.requested) });
  }
  return { packages, failures };
}

/** 해시가 붙은 고정 목록 — `pip install --require-hashes --no-deps -r` 이 이것 그대로만 설치한다. */
export function hashedRequirementsText(packages) {
  return `${packages.slice().sort((a, b) => a.normalized.localeCompare(b.normalized)).map((item) => `${item.name}==${item.version} \\\n    --hash=sha256:${item.sha256}`).join("\n")}\n`;
}

/** requirements.txt 에 `<이름>==<버전>` 을 넣는다 — 같은 이름 줄이 있으면 바꾼다. 줄 이음이 있는 파일은 끝에 덧붙인다. */
export function upsertRequirement(text, name, version) {
  const original = String(text || "");
  const lines = original.length ? original.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n") : [];
  const target = normalizePypiName(name);
  let replaced = false;
  if (!/\\\s*$/m.test(original)) {
    for (let index = 0; index < lines.length; index += 1) {
      const parsed = parseRequirements(lines[index])[0];
      if (parsed?.normalized === target) { lines[index] = `${name}==${version}`; replaced = true; }
    }
  }
  if (!replaced) lines.push(`${name}==${version}`);
  return `${lines.join("\n")}\n`;
}

// ---------------------------------------------------------------------------
// pyproject.toml — 의존성 부분만
// ---------------------------------------------------------------------------

export function pyprojectDependencyLines(text) {
  const lines = String(text || "").split(/\r?\n/);
  const out = [];
  let table = "";
  let depth = 0;
  let capturing = false;
  for (const raw of lines) {
    const line = raw.replace(/(^|\s)#.*$/, "").trim();
    if (!line) continue;
    if (depth === 0) {
      const header = line.match(/^\[\[?([^\]]+)\]\]?$/);
      if (header) { table = header[1].trim().toLowerCase(); capturing = false; continue; }
    }
    const tableIsDependency = /dependencies|dependency-groups|^build-system$/.test(table);
    if (depth === 0 && !tableIsDependency && table === "project" && /^(dependencies|optional-dependencies)\s*=/.test(line)) capturing = true;
    if (tableIsDependency || capturing) out.push(`${table}|${line.replace(/\s+/g, " ")}`);
    for (const character of line.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, "")) {
      if (character === "[" || character === "{") depth += 1;
      if (character === "]" || character === "}") depth = Math.max(0, depth - 1);
    }
    if (capturing && depth === 0) capturing = false;
  }
  if (depth !== 0) return null; // 괄호가 닫히지 않았다 — 읽지 못함
  return out;
}

// Empty dependency declarations are settings, not packages. Keep their
// fingerprints for comparison, but do not require an installation receipt.
function pyprojectEmptyDependencyLine(row) {
  const [table, ...parts] = row.split("|");
  const value = parts.join("|");
  return (table === "project" && /^dependencies\s*=\s*\[\s*\]$/.test(value)) ||
    (table === "build-system" && /^requires\s*=\s*\[\s*\]$/.test(value)) ||
    (/^(?:project\.optional-dependencies|dependency-groups)$/.test(table) && /^[\w.-]+\s*=\s*\[\s*\]$/.test(value)) ||
    (table === "tool.poetry.dependencies" && /^python\s*=\s*["'][^"']+["']$/.test(value));
}

export function pyprojectPackageLines(lines) {
  if (lines === null) return null;
  const result = [];
  for (let index = 0; index < lines.length; index++) {
    const row = lines[index];
    if (pyprojectEmptyDependencyLine(row)) continue;
    const table = row.split("|")[0];
    if (row.endsWith("[") && lines[index + 1] === `${table}|]` && pyprojectEmptyDependencyLine(row + "]")) {
      index++;
      continue;
    }
    result.push(row);
  }
  return result;
}

// ---------------------------------------------------------------------------
// 프로젝트 의존성 상태
// ---------------------------------------------------------------------------

async function readText(path) {
  try { return await readFile(path, "utf8"); } catch { return null; }
}

/**
 * 프로젝트 루트의 의존성 상태.
 * 반환 `{ present, files: {이름: 지문}, packages: [정렬된 "생태계:이름@버전"], declared: [정렬된 선언 항목], unreadable: [이름] }`.
 */
export async function dependencyState(project) {
  const files = {};
  const packages = new Set();
  const declared = new Set();
  const unreadable = [];
  let names = [];
  try { names = (await readdir(project, { withFileTypes: true })).filter((entry) => entry.isFile() && DEPENDENCY_FILE_PATTERN.test(entry.name)).map((entry) => entry.name).sort(); } catch { names = []; }
  for (const name of names) {
    const text = await readText(join(project, name));
    if (text === null) { unreadable.push(name); continue; }
    const lower = name.toLowerCase();
    if (lower === "package.json") {
      let manifest;
      try { manifest = JSON.parse(text); } catch { unreadable.push(name); files[name] = sha256Text(text); continue; }
      const subset = {};
      for (const group of [...NPM_DECLARED_GROUPS, "overrides", "bundleDependencies", "bundledDependencies"]) if (manifest[group] !== undefined) subset[group] = manifest[group];
      files[name] = sha256Text(canonicalJson(subset));
      for (const group of NPM_DECLARED_GROUPS) for (const [dep, spec] of Object.entries(manifest[group] || {})) declared.add(`npm:${group}:${dep}=${spec}`);
      for (const group of ["overrides", "bundleDependencies", "bundledDependencies"]) if (manifest[group] !== undefined && (typeof manifest[group] !== "object" || manifest[group] === null || Object.keys(manifest[group]).length)) declared.add(`npm:${group}=${canonicalJson(manifest[group])}`);
    } else if (lower === "package-lock.json") {
      let lock;
      try { lock = JSON.parse(text); } catch { unreadable.push(name); files[name] = sha256Text(text); continue; }
      const entries = npmLockEntries(lock);
      if (!entries) { unreadable.push(name); files[name] = sha256Text(text); continue; }
      const rest = { ...lock.packages };
      delete rest[""];
      files[name] = sha256Text(canonicalJson({ lockfileVersion: lock.lockfileVersion, packages: rest }));
      for (const entry of entries) packages.add(`npm:${entry.path}@${entry.version}#${entry.integrity || ""}`);
    } else if (lower === "pyproject.toml") {
      const lines = pyprojectDependencyLines(text);
      if (lines === null) { unreadable.push(name); files[name] = sha256Text(text); declared.add(`pyproject:file=${sha256Text(text)}`); continue; }
      files[name] = sha256Text(lines.join("\n"));
      for (const line of pyprojectPackageLines(lines)) declared.add(`pyproject:${line}`);
    } else {
      const lines = requirementLines(text);
      files[name] = sha256Text(lines.join("\n"));
      for (const item of parseRequirements(text)) {
        if (item.option) declared.add(`pypi:${name}:option=${item.option}`);
        else {
          declared.add(`pypi:${name}:${item.normalized}${item.spec}`);
          if (item.version) packages.add(`pypi:${name}:${item.normalized}@${item.version}#${item.hashes.slice().sort().join(",")}`);
        }
      }
    }
  }
  return { present: packages.size > 0 || declared.size > 0 || unreadable.length > 0, files, packages: [...packages].sort(), declared: [...declared].sort(), unreadable };
}

/**
 * 현재 상태를 영수증의 상태와 대조한다.
 * - match: 의존성 지문이 모두 같다
 * - removal_only: 지문은 다르지만 지금의 잠금·선언이 영수증의 부분집합이다(지우기만 했다)
 * - changed: 영수증에 없는 잠금·선언 항목이 있다(또는 읽지 못하는 파일이 있다)
 */
export function compareDependencyState(current, recorded) {
  const files = recorded?.files && typeof recorded.files === "object" ? recorded.files : {};
  const sameFiles = Object.keys(current.files).length === Object.keys(files).length && Object.entries(current.files).every(([name, digest]) => files[name] === digest);
  if (sameFiles && !current.unreadable.length) return { status: "match", added: [] };
  if (current.unreadable.length) return { status: "changed", added: current.unreadable.map((name) => `읽을 수 없는 파일: ${name}`) };
  const recordedPackages = new Set(Array.isArray(recorded?.packages) ? recorded.packages : []);
  const recordedDeclared = new Set(Array.isArray(recorded?.declared) ? recorded.declared : []);
  const added = [...current.packages.filter((item) => !recordedPackages.has(item)), ...current.declared.filter((item) => !recordedDeclared.has(item))];
  return added.length ? { status: "changed", added } : { status: "removal_only", added: [] };
}
