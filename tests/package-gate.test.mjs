import assert from "node:assert/strict";
import test from "node:test";
import { CHECKER_STATUS_BY_VERDICT, PACKAGE_EXIT_BY_STATUS, PACKAGE_STATUS_BY_GATE, decidePackageGate, normalizePackageName } from "../lib/checker-evidence.mjs";

/**
 * 0.4.0 — 패키지 판정은 체커가 한다. 하네스는 gate 를 옮겨 적는다(대응표가 전부다).
 *
 * 아래 REAL_* 는 운영 체커 0.6.7 로 패키지만 든 임시 폴더를 실제로 검사한 결과에서 필요한 키만 남긴 것이다
 * (`gvskb scan <폴더> --format json --stdout --deps local --fail-on never --env E1`, 2026-11-22).
 */
const REAL_CLEAN = {"engine_version":"0.6.7","scanned_files":["package-lock.json"],"dependency_check":{"mode":"local"},"gate":{"verdict":"approved","complete":true,"blocked_dependency":false,"blocked_source":false,"dependency_unchecked":0,"dependency_vulnerable":0,"dependency_not_found":0,"intel_gap":"","conditional_criteria":[],"reason":"조치할 항목이 없습니다.","block_reasons":[]},"dependency_audit":{"audits":[{"checks":[{"name":"ms","version":"2.1.3","ecosystem":"npm","checked":true,"verdict":"checked_clean","vulnerability_count":0,"in_kev":false}]}]}};
const REAL_HIGH = {"engine_version":"0.6.7","scanned_files":["package-lock.json"],"dependency_check":{"mode":"local"},"gate":{"verdict":"conditional","complete":true,"blocked_dependency":false,"blocked_source":false,"dependency_unchecked":0,"dependency_vulnerable":1,"dependency_not_found":0,"intel_gap":"","conditional_criteria":["vulnerable"],"reason":"차단 사유는 없습니다. 확인이 필요한 항목이 있습니다(취약 패키지 1종). 해소하거나, 해소하지 않는 사유를 남긴 뒤 배포하세요.","block_reasons":[]},"dependency_audit":{"audits":[{"checks":[{"name":"ms","version":"2.1.3","ecosystem":"npm","checked":true,"verdict":"checked_clean","vulnerability_count":0,"in_kev":false},{"name":"lodash","version":"4.17.15","ecosystem":"npm","checked":true,"verdict":"vulnerable","vulnerability_count":5,"in_kev":false}]}]}};
const REAL_CRITICAL = {"engine_version":"0.6.7","scanned_files":["package-lock.json"],"dependency_check":{"mode":"local"},"gate":{"verdict":"blocked","complete":true,"blocked_dependency":true,"blocked_source":false,"dependency_unchecked":0,"dependency_vulnerable":2,"dependency_not_found":0,"intel_gap":"","conditional_criteria":["vulnerable"],"reason":"배포 불가 — CVSS CRITICAL 취약점에 해당하는 패키지가 있습니다(minimist 1.2.5). 사유 기록으로 넘길 수 없는 등급입니다.","block_reasons":[{"package":"minimist","version":"1.2.5","criteria":["critical"],"recommended_version":"1.2.6"}]},"dependency_audit":{"audits":[{"checks":[{"name":"ms","version":"2.1.3","ecosystem":"npm","checked":true,"verdict":"checked_clean","vulnerability_count":0,"in_kev":false},{"name":"lodash","version":"4.17.15","ecosystem":"npm","checked":true,"verdict":"vulnerable","vulnerability_count":5,"in_kev":false},{"name":"minimist","version":"1.2.5","ecosystem":"npm","checked":true,"verdict":"vulnerable","vulnerability_count":1,"in_kev":false}]}]}};
// PyPI 고정 목록만 든 폴더 — 패키지가 깨끗해도 체커는 '검사된 파일 0개'로 판정 불가를 낸다(0.6.7 실측).
const REAL_PYPI_CLEAN = {"engine_version":"0.6.7","scanned_files":[],"dependency_check":{"mode":"local"},"gate":{"verdict":"undetermined","complete":true,"blocked_dependency":false,"blocked_source":false,"dependency_unchecked":0,"dependency_vulnerable":0,"dependency_not_found":0,"intel_gap":"","conditional_criteria":[],"reason":"판정 불가 — 검사된 파일이 0개입니다. 경로·확장자를 확인하세요.","block_reasons":[]},"dependency_audit":{"audits":[{"checks":[{"name":"six","version":"1.17.0","ecosystem":"pypi","checked":true,"verdict":"checked_clean","vulnerability_count":0,"in_kev":false}]}]}};

const npm = (name, version) => ({ ecosystem: "npm", name, version });

test("대응표 — 이것이 전부다", () => {
  assert.deepEqual(PACKAGE_STATUS_BY_GATE, { blocked: "blocked", conditional: "review_required", approved: "passed", undetermined: "incomplete" });
  assert.deepEqual(PACKAGE_EXIT_BY_STATUS.check, { passed: 0, review_required: 0, blocked: 20, incomplete: 41 });
  assert.deepEqual(PACKAGE_EXIT_BY_STATUS.add, { passed: 0, review_required: 42, blocked: 20, incomplete: 41 });
  // verify 의 표(체커 저장소가 대조)는 그대로다.
  assert.deepEqual(CHECKER_STATUS_BY_VERDICT, { approved: "review_required", conditional: "review_required", blocked: "blocked", undetermined: "undetermined" });
});

test("실제 체커 출력: approved → passed, conditional(HIGH 취약) → review_required, blocked(CRITICAL) → blocked", () => {
  const clean = decidePackageGate({ report: REAL_CLEAN, exitCode: 0, expected: [npm("ms", "2.1.3")] });
  assert.equal(clean.status, "passed");
  const high = decidePackageGate({ report: REAL_HIGH, exitCode: 0, expected: [npm("ms", "2.1.3"), npm("lodash", "4.17.15")] });
  assert.equal(high.status, "review_required", "취약 1건이면 차단하던 0.3.0 기준은 없다 — 체커가 조건부로 낸다");
  assert.equal(high.packages.find((item) => item.name === "lodash").vulnerability_count, 5);
  const critical = decidePackageGate({ report: REAL_CRITICAL, exitCode: 0, expected: [npm("minimist", "1.2.5")] });
  assert.equal(critical.status, "blocked");
  assert.equal(critical.block_reasons[0].recommended_version, "1.2.6");
  assert.match(critical.reason, /minimist 1\.2\.5/);
});

test("실제 체커 출력: PyPI 만 든 폴더의 판정 불가는 incomplete 다(하네스가 통과로 바꾸지 않는다)", () => {
  const decision = decidePackageGate({ report: REAL_PYPI_CLEAN, exitCode: 0, expected: [{ ecosystem: "pypi", name: "six", version: "1.17.0" }] });
  assert.equal(decision.status, "incomplete");
  assert.match(decision.reason, /검사된 파일이 0개/);
});

test("맡긴 패키지가 결과에 없거나 판정 못 함이면 incomplete — 조용히 넘어가지 않는다", () => {
  const missing = decidePackageGate({ report: REAL_CLEAN, exitCode: 0, expected: [npm("ms", "2.1.3"), npm("left-pad", "1.3.0")] });
  assert.equal(missing.status, "incomplete");
  assert.deepEqual(missing.missing, ["left-pad@1.3.0"]);
  const report = structuredClone(REAL_CLEAN);
  report.dependency_audit.audits[0].checks[0].checked = false;
  assert.equal(decidePackageGate({ report, exitCode: 0, expected: [npm("ms", "2.1.3")] }).status, "incomplete");
});

test("표 밖은 전부 incomplete — JSON 아님·gate 없음·모르는 판정·범위 결손·mode off·종료코드 불일치", () => {
  assert.equal(decidePackageGate({ report: null, exitCode: 0 }).status, "incomplete");
  assert.equal(decidePackageGate({ report: { ...REAL_CLEAN, gate: undefined }, exitCode: 0 }).status, "incomplete");
  for (const patch of [{ verdict: "approved_with_notes" }, { complete: false }, { dependency_unchecked: undefined }, { dependency_unchecked: 2 }, { blocked_source: true }, { verdict: "blocked", blocked_dependency: false }]) {
    const report = structuredClone(REAL_CLEAN);
    Object.assign(report.gate, patch);
    assert.equal(decidePackageGate({ report, exitCode: 0, expected: [npm("ms", "2.1.3")] }).status, "incomplete", JSON.stringify(patch));
  }
  const off = structuredClone(REAL_CLEAN);
  off.dependency_check.mode = "off";
  assert.equal(decidePackageGate({ report: off, exitCode: 0 }).status, "incomplete");
  const conflict = decidePackageGate({ report: REAL_CLEAN, exitCode: 1, expected: [npm("ms", "2.1.3")] });
  assert.equal(conflict.status, "incomplete");
  assert.deepEqual(conflict.exit_conflict, { exit_code: 1, verdict: "approved" });
  // 차단은 종료코드·범위 결손보다 먼저다.
  const blocked = structuredClone(REAL_CRITICAL);
  blocked.gate.complete = false;
  assert.equal(decidePackageGate({ report: blocked, exitCode: 3 }).status, "blocked");
});

test("이름 비교 — PyPI 는 PEP 503, npm 은 소문자", () => {
  assert.equal(normalizePackageName("pypi", "Typing_Extensions"), "typing-extensions");
  assert.equal(normalizePackageName("pypi", "zope.interface"), "zope-interface");
  assert.equal(normalizePackageName("npm", "@Types/Node"), "@types/node");
});

test("노후 인텔·신규 버전 대기는 원 판정을 보존하고 일반 승인으로 설치할 수 없다", () => {
  for (const patch of [{ intel_gap: "stale" }, { intel_gap: "missing" }, { conditional_criteria: ["cooldown"] }, { conditional_criteria: ["intel_stale"] }]) {
    const report = structuredClone(REAL_HIGH);
    Object.assign(report.gate, patch);
    const decision = decidePackageGate({ report, exitCode: 0 });
    assert.equal(decision.gate.verdict, "conditional");
    assert.equal(decision.status, "incomplete");
    assert.equal(PACKAGE_EXIT_BY_STATUS.add[decision.status], 41);
  }
  assert.equal(decidePackageGate({ report: REAL_CLEAN, exitCode: null }).status, "incomplete");
});
