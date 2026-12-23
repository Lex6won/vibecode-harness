import test from "node:test";
import assert from "node:assert/strict";
import { trialResult } from "../lib/test-results.mjs";
import { humanOnlyFlagFailure } from "../lib/policy-engine.mjs";
import { requirements } from "../lib/planning.mjs";
import { acceptEvidence } from "../bin/dev-zone-commit.mjs";

const trial = (runner, stdout, code = 0) => trialResult({stdout, code, stderr: ""}, "synthetic", runner);

test("알 수 없는 출력·취소·0건·부분 집계를 통과로 오인하지 않는다", () => {
  const summary = "# tests 2\n# suites 0\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 1\n# todo 0\n# duration_ms 1.2";
  for (const [runner, text] of [
    ["node", "# pass 10"], ["node", summary.replace("tests 2", "tests 1")],
    ["node", summary + "\nunknown"], ["python", "unknown 3 passed"], ["python", "0 passed in 0.1s"],
    ["python", "1 passed, invalid in 0.1s"], ["python", "1 passed in 0.1s\nextra"]
  ]) assert.equal(trial(runner, text).status, "unverified");
  assert.equal(trial("node", summary).status, "partial");
  assert.equal(trial("node", summary.replace("cancelled 0", "cancelled 1").replace("skipped 1", "skipped 0")).status, "unverified");
  assert.equal(trial("python", "1 passed, 1 skipped in 0.1s").status, "partial");
  assert.equal(trial("python", "2 passed, 1 warning in 0.01s").status, "passed");
  assert.equal(trial("python", "1 failed in 0.01s", 1).status, "failed");
  assert.equal(trial("python", "", null).status, "unverified");
  assert.equal(trial("python", "no tests ran in 0.01s", 5).status, "unverified");
});

test("정본 시험 근거는 실제 통과와 필수 범위 완료가 있어야 한다", () => {
  const request = {schema_version:1, run_id:"x", project_id:"synthetic", policy_sha256:"a".repeat(64), tree:"b".repeat(40), axis:"tests"};
  const good = {...request, evidence_sha256:"c".repeat(64), status:"passed", passed_count:1, required_suites_complete:true, failed_count:0};
  assert.doesNotThrow(() => acceptEvidence("tests", good, request));
  for (const change of [{status:"skipped"}, {passed_count:0}, {required_suites_complete:false}, {failed_count:1}, {tree:"other"}]) {
    assert.throws(() => acceptEvidence("tests", {...good, ...change}, request));
  }
});

test("모호할 때는 한 질문만 안내하고 모른다는 답을 보존한다", () => {
  const simple = requirements("공개 목록 두 개를 비교해 누락된 항목만 출력해 줘");
  assert.equal(simple.report.next_question, null);
  assert.equal(requirements("집계").report.next_question, "어떤 자료를 넣나요?");
  const unknown = requirements("- 업무 목적: 정리\n- 입력: 잘 모르겠어요\n- 출력: \n- 완료 기준: ");
  assert.equal(unknown.values.input, "잘 모르겠어요");
  assert.deepEqual(unknown.report.unresolved, ["입력"]);
  assert.equal(unknown.report.next_question, null);
  assert.equal(requirements("- 업무 목적: 정리\n- 입력: \n- 출력: ").report.next_question, "어떤 자료를 넣나요?");
});

test("실행환경 오류의 원문을 전달하지 않고 진단을 유지한다", () => {
  for (const runner of ["node", "python"]) {
    const marker = "SYNTHETIC_LOG_TEXT";
    const result = trialResult({ code: null, stderr: marker, stdout: marker, error: new Error(marker) }, "synthetic", runner);
    assert.equal(result.status, "environment_error");
    assert.ok(result.reason);
    assert.equal(JSON.stringify(result).includes(marker), false);
  }
});

test("담당자 시안 확인은 AI 훅에서 차단하고 수정 의견은 허용한다", () => {
  assert.match(humanOnlyFlagFailure("gg design --confirm"), /담당자/);
  assert.match(humanOnlyFlagFailure("node bin/gg.mjs design --project . --confirm"), /담당자/);
  assert.equal(humanOnlyFlagFailure("gg design --request-changes '합계 먼저'"), null);
});

test("원인 근거 없는 비정상 종료는 환경 오류나 통과로 추정하지 않는다", () => {
  for (const runner of ["node", "python"]) {
    for (const code of [1, 2, 17, null]) {
      const value = trial(runner, "SYNTHETIC_UNKNOWN", code);
      assert.equal(value.status, "unverified");
      assert.match(value.reason, /원인 미확인/);
      assert.equal(value.code, code);
      assert.doesNotMatch(JSON.stringify(value), /SYNTHETIC_UNKNOWN/);
    }
  }
  assert.equal(trial("python", "1 passed in 0.10s", 17).status, "unverified");
  assert.equal(trial("python", "1 error in 0.10s", 2).status, "unverified");
});
