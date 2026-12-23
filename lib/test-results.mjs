// Only the runner's complete final summary can establish a positive count.
// Process errors and unreadable reports must not become successful business tests.
function nodeCounts(text) {
  const match = text.match(/(?:^|\n)# tests (\d+)\n# suites (\d+)\n# pass (\d+)\n# fail (\d+)\n# cancelled (\d+)\n# skipped (\d+)\n# todo (\d+)\n# duration_ms [\d.]+$/);
  if (!match) return null;
  const [total, , passed, failed, cancelled, skipped, todo] = match.slice(1).map(Number);
  if (!Number.isSafeInteger(total) || total !== passed + failed + cancelled + skipped + todo) return null;
  return { passed, failed, skipped: skipped + todo, errors: cancelled };
}

function pythonCounts(text) {
  const last = text.split("\n").at(-1);
  const match = last.match(/^(?:=+ )?(.+?) in \d+(?:\.\d+)?s(?: \([\d:]+\))?(?: =+)?$/);
  if (!match) return null;
  const counts = { passed: 0, failed: 0, skipped: 0, errors: 0 };
  const seen = new Set();
  for (const token of match[1].split(", ")) {
    const row = token.match(/^(\d+) (passed|failed|errors?|skipped|xfailed|xpassed|deselected|warnings?|rerun)$/);
    if (!row || seen.has(row[2]) || !Number.isSafeInteger(Number(row[1]))) return null;
    seen.add(row[2]);
    const category = row[2];
    if (category.startsWith("warning")) continue;
    const key = category.startsWith("error") ? "errors" : category in counts ? category : "skipped";
    counts[key] += Number(row[1]);
  }
  return counts;
}

export function trialResult(result, command, runner) {
  const text = result.stdout.replace(/\x1b\[[0-9;]*m/g, "").replaceAll("\r\n", "\n").trim();
  const counts = runner === "node" ? nodeCounts(text) : pythonCounts(text);
  const { code } = result;
  let status = "unverified";
  let reason;
  if (result.error && code === null) {
    status = "environment_error";
    reason = "시험 프로세스를 시작하지 못했습니다.";
  } else if (runner === "python" && code === 5 && /(?:^|\n)(?:=+ )?no tests ran in [\d.]+s(?: =+)?$/.test(text)) {
    reason = "pytest가 실행할 시험을 수집하지 못했습니다.";
  } else if (counts?.failed) {
    status = "failed";
  } else if (counts?.errors) {
    reason = "집계에 오류 또는 취소가 있습니다. 원인 미확인입니다.";
  } else if (code !== 0) {
    reason = "시험 프로세스가 비정상 종료되었습니다. 원인 미확인입니다.";
  } else if (counts?.skipped) {
    status = counts.passed ? "partial" : "skipped";
  } else if (counts?.passed) {
    status = "passed";
  } else reason = "시험이 0건이거나 결과 형식을 확인할 수 없습니다.";
  // This object goes to both verify JSON and the receipt. Never include runner
  // streams, exception messages or assertion text, even when the command fails.
  if (status === "failed") reason = "업무 시험에 실패했습니다. 해당 프로젝트에서 실패한 시험을 확인하세요.";
  return { status, command, code, counts, reason };
}
