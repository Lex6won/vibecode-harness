#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { hookBypassFailure, humanOnlyFlagFailure, isDirectPackageInstall, languageFailureForPath, npmScriptInstallFailure, protectedPathCommandFailure, protectedPathFailure, resolvePolicyProfile, runtimeFailureForCommand } from "../lib/policy-engine.mjs";

function block(message) {
  process.stderr.write(`바이브코드 하네스 차단: ${message}\n`);
  process.exitCode = 2;
}

// 직접 설치를 막을 때의 안내 — 허용 경로는 gg 명령 하나다(체커 판정을 통과한 잠금 그대로, 설치 스크립트 끔).
const DIRECT_INSTALL_MESSAGE = "새 패키지는 직접 설치하지 않습니다. 먼저 gg package check로 체커 판정을 확인하고, 통과하면 gg package add --ecosystem <npm|pypi> --name <이름> --version <정확한 버전> 으로 설치합니다(검사한 잠금 그대로·설치 스크립트 끔). 막히면 대안을 사용자에게 보여 주고 고르게 하세요.";

/** 세션 작업 폴더의 package.json scripts — `npm run x` 안에 숨긴 설치를 보기 위해서다. 못 읽으면 null(2겹이 받는다). */
function sessionScripts(cwd) {
  try { return JSON.parse(readFileSync(join(resolve(cwd || process.cwd()), "package.json"), "utf8")).scripts || null; } catch { return null; }
}

let raw = "";
for await (const chunk of process.stdin) raw += chunk;
if (!raw.trim()) process.exit(0);

try {
  const event = JSON.parse(raw);
  const input = event.tool_input || event.toolInput || {};
  // Write·Edit·MultiEdit 은 file_path, NotebookEdit 은 notebook_path 를 쓴다(47차: NotebookEdit 추가).
  const filePath = String(input.file_path || input.notebook_path || input.path || input.file || "");
  const profile = resolvePolicyProfile({ filePath, cwd: event.cwd });
  // 보호 파일(정책·훅·lock·영수증)은 언어와 무관하게 먼저 막는다 — 집행 파일을 집행 대상이 고치면 집행이 아니다.
  const protectedFailure = protectedPathFailure(filePath);
  const languageFailure = protectedFailure || languageFailureForPath(profile, filePath);
  if (languageFailure) {
    block(languageFailure);
  } else {
    // Bash 와 PowerShell 도구 모두 command 필드를 쓴다(47차: PowerShell 도구 추가).
    const original = String(input.command || "");
    const command = original.replace(/\\/g, "/").toLowerCase();
    const runtimeFailure = runtimeFailureForCommand(profile, command);
    const protectedCommandFailure = protectedPathCommandFailure(original);
    // 0.4.0 — gg package add|baseline 의 사람 전용 플래그(--approve-review·--allow-scripts)는 AI 도구가 쓰지 않는다.
    const humanOnlyFailure = humanOnlyFlagFailure(original);
    // 0.4.0 — 커밋 훅을 건너뛰는 커밋, npm 스크립트 안에 숨긴 설치(04a 0-3 알려진 우회).
    const bypassFailure = hookBypassFailure(original);
    const scriptInstallFailure = original ? npmScriptInstallFailure(original, sessionScripts(event.cwd)) : null;
    if (protectedCommandFailure) {
      block(protectedCommandFailure);
    } else if (humanOnlyFailure) {
      block(humanOnlyFailure);
    } else if (bypassFailure) {
      block(bypassFailure);
    } else if (runtimeFailure) {
      block(runtimeFailure);
    } else if (isDirectPackageInstall(command)) {
      block(DIRECT_INSTALL_MESSAGE);
    } else if (scriptInstallFailure) {
      block(scriptInstallFailure);
    }
  }
} catch {
  // A malformed hook payload must not be treated as a safety approval.
  block("Claude Code 훅 입력을 읽을 수 없습니다. 도구 작업을 다시 시도하거나 Git 검증을 실행하세요.");
}
