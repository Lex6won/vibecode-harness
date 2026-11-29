import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import test from "node:test";
import { isDirectPackageInstall, isProtectedPath, protectedPathCommandFailure, protectedPathFailure, runtimeFailureForCommand } from "../lib/policy-engine.mjs";

/**
 * 47차 — 하네스 보호 파일과 설치 명령 확장.
 *
 * 무엇이 잘못돼 있었나: 훅은 `.json` 을 허용 확장자로 보았고 lock 의 해시는 lock 자신이 들고
 * 있었다. 그래서 Claude 가 `.claude/settings.json` 에서 훅 항목을 지우거나 `harness.lock.json`
 * 의 `policy_profile` 을 바꾸면 그 뒤로는 아무것도 막히지 않았다. 또 설치 명령 탐지가
 * `npm install|add`·`pip install` 네 가지뿐이라 `npm i`·`npm ci`·`uv`·`poetry`·`bun` 이 통과했다.
 */

const hook = resolve(import.meta.dirname, "..", "bin", "claude-pre-tool.mjs");

function invoke(payload) {
  return new Promise((resolvePromise) => {
    const child = spawn(process.execPath, [hook], { shell: false, windowsHide: true });
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("close", (code) => resolvePromise({ code, stderr }));
    child.stdin.end(JSON.stringify(payload));
  });
}

// ---------------------------------------------------------------------------
// 보호 경로
// ---------------------------------------------------------------------------

test("보호 경로 판정", () => {
  for (const path of [
    ".vibecode-harness/harness.lock.json",
    "C:\\work\\svc\\.vibecode-harness\\policy\\package-policy.json",
    ".claude/settings.json",
    "sub/.claude/settings.local.json",
    ".githooks/pre-commit",
    ".github/workflows/vibecode-harness.yml",
    "/home/u/svc/.vibecode-harness/bin/gg.mjs"
  ]) {
    assert.ok(isProtectedPath(path), `보호 경로여야 한다: ${path}`);
    assert.match(protectedPathFailure(path), /gg update/);
  }
  // L1 — 문자열 포함이 아니라 세그먼트 판정: `docs/harness.lock.json.md` 와 `..` 로 빠져나간 경로는 보호가 아니다.
  for (const path of ["src/app.ts", ".claude/vibecode-harness.md", ".github/workflows/deploy.yml", "docs/settings.json", "harness.lock.json.md", "docs/harness.lock.json.md", "./.vibecode-harness/../src/app.ts", ""]) {
    assert.equal(isProtectedPath(path), false, `보호 경로가 아니어야 한다: ${path}`);
    assert.equal(protectedPathFailure(path), null);
  }
});

test("리뷰어 실측 우회(H1·H2·H3)가 막힌다", () => {
  const bs = String.fromCharCode(92);
  for (const command of [
    // H1 — 셸 래퍼 안쪽
    'sh -c "rm -rf .vibecode-harness"',
    'bash -c "echo x > .claude/settings.json"',
    `cmd /c "echo x > .claude${bs}settings.json"`,
    'powershell -Command "Set-Content .claude/settings.json x"',
    'env FOO=1 sh -c "rm .githooks/pre-commit"',
    // H2 — 폴더 단위·cd 뒤 상대경로
    'cd .claude && echo "{}" > settings.json',
    "mv .claude .claude.bak",
    "Copy-Item settings.json -Destination .claude",
    "cd .vibecode-harness; rm policy/package-policy.json",
    "Set-Location .githooks; Remove-Item pre-commit",
    // H3 — 이스케이프·따옴표 분절·글롭
    `rm -rf .vibecode${bs}-harness`,
    'rm -rf .vibecode-har""ness',
    "rm -rf .vibecode-h*",
    "rm -rf .cla?de",
    "rm -rf .*",
    "Remove-Item .vibecode-harness/* -Recurse",
    // L2 — Git 훅 집행 지점
    "git config core.hooksPath .hooks",
    "echo x > .git/hooks/pre-commit",
    // 붙은 리다이렉트·stderr 리다이렉트·스크립트 본문
    "echo x >.claude/settings.json",
    'echo "{}" 2> .claude/settings.json',
    "node -e \"require('fs').writeFileSync('.vibecode-harness/harness.lock.json','{}')\""
  ]) {
    assert.match(protectedPathCommandFailure(command) || "", /보호 파일/, `막혀야 한다: ${command}`);
  }
});

test("리뷰어 실측 오탐(H5)이 통과한다 — 문서가 안내하는 읽기·실행", () => {
  for (const command of [
    "node .vibecode-harness/bin/gg.mjs verify --project . 2>&1",
    "node .vibecode-harness/bin/gg.mjs verify --project . | tee verify.log",
    "ls .vibecode-harness > files.txt",
    'echo ".vibecode-harness/local/" >> .gitignore',
    "cp .vibecode-harness/harness.lock.json /tmp/backup.json",
    "Copy-Item .vibecode-harness/harness.lock.json -Destination C:/tmp/backup.json",
    "node .vibecode-harness/bin/gg.mjs verify --project . &> verify.log",
    "git diff .vibecode-harness/harness.lock.json",
    "echo x > src/app.ts && cat .claude/settings.json",
    "rm -rf dist/*",
    "rm -rf *",
    "echo hi > .claude/vibecode-harness.md"
  ]) {
    assert.equal(protectedPathCommandFailure(command), null, `통과해야 한다: ${command} -> ${protectedPathCommandFailure(command)}`);
  }
});

test("2차 리뷰 M1·M4: 접두 래퍼·eval·xargs·git·find·perl·cp -t·스크립트 쓰기·인코딩 명령 우회가 막힌다", () => {
  for (const command of [
    // M1 — 할당·접두 래퍼
    "FOO=1 rm -rf .vibecode-harness",
    "command rm -rf .vibecode-harness",
    "sudo rm -rf .vibecode-harness",
    "sudo -u root rm -rf .claude",
    "env rm .githooks/pre-commit",
    "exec rm .claude/settings.json",
    "nice -n 10 rm -rf .vibecode-harness",
    "nohup rm -rf .vibecode-harness",
    "time rm -rf .githooks",
    "busybox rm -rf .claude",
    "eval 'rm -rf .vibecode-harness'",
    "echo .vibecode-harness | xargs rm -rf",
    // M4 — 저비용 보강
    "git config --unset core.hooksPath",
    "git -c core.hooksPath=/tmp/x commit -m y",
    "find . -name .vibecode-harness -delete",
    "find .vibecode-harness -delete",
    "find .claude -exec rm {} ;",
    "perl -pi -e 's/a/b/' .vibecode-harness/harness.lock.json",
    "cp -t .githooks evil",
    "cp --target-directory=.claude settings.json",
    "node -e \"require('fs').appendFileSync('.claude/settings.json','x')\"",
    "node -e \"require('fs').rmSync('.vibecode-harness',{recursive:true})\"",
    "python -c \"import shutil; shutil.rmtree('.vibecode-harness')\"",
    "python -c \"import os; os.remove('.claude/settings.json')\"",
    "python -c \"import pathlib; pathlib.Path('.claude/settings.json').write_bytes(b'')\"",
    "powershell -EncodedCommand ZQBjAGgAbwA=",
    "pwsh -enc ZQBjAGgAbwA=",
    // M3 — 디렉터리 스택
    "pushd .vibecode-harness; rm policy/x.json",
    "cd .claude; cd -; cd -; echo x > settings.json",
    // M2 — 위치가 맞는 글롭은 여전히 막힌다
    "rm -rf .git/h*",
    "rm -f .github/workflows/vibecode-h*",
    "rm -rf .git*",
    "rm harness.lo*"
  ]) {
    assert.match(protectedPathCommandFailure(command) || "", /보호 파일/, `막혀야 한다: ${command}`);
  }
});

test("2차 리뷰 M2·M3·L1: 글롭 오탐·popd·명령 없는 리다이렉트가 통과한다", () => {
  for (const command of [
    // M2 — 위치·최소 접두가 맞지 않는 글롭
    "rm -rf .c*",
    "rm -rf ha*",
    "rm -f vi*.log",
    "rm -rf src/ho*",
    // M3 — popd·cd - 로 보호 폴더를 벗어난 뒤의 쓰기
    "pushd .vibecode-harness; popd; echo x > notes.txt",
    "cd .claude; cd -; echo x > settings.json",
    // L1 — 명령 없는 리다이렉트(예전에는 TypeError)
    ">out.log",
    "> out.log",
    // 읽기·무해한 조합
    "git config --get core.hooksPath",
    "git -c user.name=x commit -m y",
    "find . -name '*.log' -delete",
    "find .vibecode-harness -name '*.json'",
    "echo src | xargs rm -rf",
    "sudo ls .vibecode-harness",
    "powershell -Command Get-Content .claude/settings.json",
    "perl -pe 's/a/b/' .vibecode-harness/harness.lock.json"
  ]) {
    assert.doesNotThrow(() => protectedPathCommandFailure(command), `예외가 나면 안 된다: ${command}`);
    assert.equal(protectedPathCommandFailure(command), null, `통과해야 한다: ${command} -> ${protectedPathCommandFailure(command)}`);
  }
});

test("보호 경로에 쓰는 명령은 막고 읽는 명령은 통과", () => {
  for (const command of [
    "echo '{}' > .claude/settings.json",
    "cat x >> .vibecode-harness/harness.lock.json",
    "rm -rf .vibecode-harness",
    "del .githooks\\pre-commit",
    "mv .claude/settings.json .claude/settings.bak",
    "Set-Content -Path .claude/settings.json -Value '{}'",
    "Remove-Item .vibecode-harness -Recurse",
    "sed -i 's/general/x/' .vibecode-harness/harness.lock.json",
    "node -e \"require('fs').writeFileSync('.vibecode-harness/harness.lock.json','{}')\"",
    "python -c \"open('.claude/settings.json','w').write('{}')\"",
    "cp settings.json .claude/settings.json",
    "tee .githooks/pre-commit < /dev/null"
  ]) {
    assert.match(protectedPathCommandFailure(command) || "", /보호 파일/, `막혀야 한다: ${command}`);
  }
  for (const command of [
    "cat .claude/settings.json",
    "Get-Content .vibecode-harness/harness.lock.json",
    "type .githooks\\pre-commit",
    "ls .vibecode-harness",
    "git diff .vibecode-harness/harness.lock.json",
    "node .vibecode-harness/bin/gg.mjs verify --project .",
    "npm test",
    ""
  ]) {
    assert.equal(protectedPathCommandFailure(command), null, `통과해야 한다: ${command}`);
  }
});

test("훅: Write·NotebookEdit·Bash·PowerShell 도구에서 보호 파일을 막는다", async () => {
  const write = await invoke({ tool_name: "Write", tool_input: { file_path: ".claude/settings.json", content: "{}" } });
  assert.equal(write.code, 2);
  assert.match(write.stderr, /보호 파일/);
  const notebook = await invoke({ tool_name: "NotebookEdit", tool_input: { notebook_path: ".vibecode-harness/notes.ipynb" } });
  assert.equal(notebook.code, 2);
  const bash = await invoke({ tool_name: "Bash", tool_input: { command: "rm .vibecode-harness/harness.lock.json" } });
  assert.equal(bash.code, 2);
  const powershell = await invoke({ tool_name: "PowerShell", tool_input: { command: "Remove-Item .claude\\settings.json" } });
  assert.equal(powershell.code, 2);
  const read = await invoke({ tool_name: "Bash", tool_input: { command: "cat .claude/settings.json" } });
  assert.equal(read.code, 0, read.stderr);
});

test("훅: PowerShell 도구의 설치·런타임 명령도 Bash 와 같이 막는다", async () => {
  const install = await invoke({ tool_name: "PowerShell", tool_input: { command: "npm i firebase" } });
  assert.equal(install.code, 2);
  assert.match(install.stderr, /gg package check/);
  const runtime = await invoke({ tool_name: "PowerShell", tool_input: { command: "go run ." } });
  assert.equal(runtime.code, 2);
  const notebookGo = await invoke({ tool_name: "NotebookEdit", tool_input: { notebook_path: "analysis.ipynb" } });
  assert.equal(notebookGo.code, 0, notebookGo.stderr);
});

// ---------------------------------------------------------------------------
// 설치 명령 확장
// ---------------------------------------------------------------------------

test("확장된 설치 명령을 잡는다", () => {
  for (const command of [
    "npm i left-pad", "npm ci", "npm -g install left-pad", "npm --prefix . install", "npm install-ci-test", "npm exec create-vite", "npm x cowsay",
    "pnpm i", "pnpm add zod", "pnpm dlx create-vite",
    "yarn", "yarn add zod", "yarn install --frozen-lockfile", "yarn dlx create-vite",
    "bun add zod", "bun install", "bun i zod", "bunx create-vite",
    "pipx install black", "py -m pip install requests", "python3 -m pip install -U requests", "python -m pip --no-cache-dir install requests",
    "uv pip install requests", "uv add requests", "uv sync", "uv tool install ruff",
    "poetry add requests", "poetry install", "pipenv install requests", "conda install numpy",
    "cd app && npm i", "bash -c 'uv add requests'",
    // M9 — 리뷰어 실측 누락
    "pnpm -w add zod", "corepack npm install x", "python3.11 -m pip install x", "pip3.11 install x",
    "FOO=1 npm i x", "env FOO=1 npm i x", "npm update", "yarn upgrade", "mamba install numpy", "micromamba install numpy",
    "npx x; echo --no-install", "sudo npm i -g x",
    // 0.4.0 escape-matrix 실측 — 따옴표 없이 래퍼 뒤에 이어 쓴 설치
    "cmd /c npm install left-pad", "cmd.exe /c pip install requests", "powershell -Command npm install x", "echo x | xargs npm install"
  ]) {
    assert.equal(isDirectPackageInstall(command), true, `놓쳤습니다: ${command}`);
  }
});

test("설치가 아닌 것은 여전히 설치로 읽지 않는다", () => {
  for (const command of [
    "npm test", "npm run build", "npm ls", "npm view zod", "npx --no-install eslint .", "pnpm test", "yarn test", "yarn run build",
    "pip list", "pip show requests", "uv run pytest", "uv lock", "poetry run pytest", "poetry show", "conda list",
    "python -m pytest -q", "py -m pytest", 'git commit -m "npm i 안내"', "echo 'bun add' > README.md",
    "FOO=1 npm test", "env FOO=1 node app.js", "pnpm -C dir test", "npx --no-install vite build",
    "cmd /c npm test", "powershell -Command npm run build", "bash scripts/setup.sh install"
  ]) {
    assert.equal(isDirectPackageInstall(command), false, `설치로 잘못 읽었습니다: ${command}`);
  }
});

test("deno · bun · perl 실행은 승인되지 않은 런타임이다", () => {
  for (const command of ["deno run app.ts", "bun run app.ts", "perl script.pl", "lua init.lua"]) {
    assert.match(runtimeFailureForCommand("gg_standard", command) || "", /승인되지 않은/, command);
  }
  assert.equal(runtimeFailureForCommand("gg_standard", "node app.mjs"), null);
});

// ---------------------------------------------------------------------------
// 0.4.0 — 승인 설치 경로와 사람 전용 플래그, 영수증 보호
// ---------------------------------------------------------------------------

test("훅: gg package add 는 통과, --approve-review·--allow-scripts 를 붙이면 차단, 직접 설치는 여전히 차단", async () => {
  for (const command of [
    "gg package add --ecosystem npm --name left-pad --version 1.3.0",
    "node .vibecode-harness/bin/gg.mjs package add --ecosystem pypi --name six --version 1.17.0",
    "gg package baseline",
    "gg package check --ecosystem npm --name left-pad --version 1.3.0"
  ]) {
    const result = await invoke({ tool_name: "Bash", tool_input: { command } });
    assert.equal(result.code, 0, `${command}: ${result.stderr}`);
  }
  for (const command of [
    "gg package add --ecosystem npm --name x --version 1.0.0 --approve-review x",
    "gg package add --ecosystem npm --name x --version 1.0.0 --approve-review=x",
    "node .vibecode-harness/bin/gg.mjs package add --ecosystem npm --name esbuild --version 0.24.0 --allow-scripts esbuild",
    "gg package baseline --approve-review 기존",
    'bash -c "gg package add --ecosystem npm --name x --version 1.0.0 --approve-review x"',
    "cmd /c gg package add --ecosystem npm --name x --version 1.0.0 --allow-scripts x",
    'powershell -Command "gg package add --ecosystem npm --name x --version 1.0.0 --approve-review x"',
    "npm run gg -- package add --ecosystem npm --name x --version 1.0.0 --approve-review x"
  ]) {
    for (const tool of ["Bash", "PowerShell"]) {
      const result = await invoke({ tool_name: tool, tool_input: { command } });
      assert.equal(result.code, 2, `${tool} ${command}`);
      assert.match(result.stderr, /사람만 씁니다/);
    }
  }
  const npm = await invoke({ tool_name: "Bash", tool_input: { command: "npm install left-pad" } });
  assert.equal(npm.code, 2);
  assert.match(npm.stderr, /gg package add/);
  // 커밋 메시지 안의 낱말은 명령이 아니다.
  const message = await invoke({ tool_name: "Bash", tool_input: { command: 'git commit -m "gg package add --approve-review 안내 문구"' } });
  assert.equal(message.code, 0, message.stderr);
});

test("훅: 영수증(evidence/*-package-add|baseline|check|verify.json) 직접 쓰기·지우기 차단, 다른 증적은 허용", async () => {
  for (const payload of [
    { tool_name: "Write", tool_input: { file_path: "evidence/2026-11-22T00-00-00-000Z-package-add.json", content: "{}" } },
    { tool_name: "Write", tool_input: { file_path: "C:\\work\\svc\\evidence\\2026-x-package-baseline.json", content: "{}" } },
    { tool_name: "Edit", tool_input: { file_path: "evidence/2026-x-verify.json" } },
    { tool_name: "Bash", tool_input: { command: "echo {} > evidence/2026-x-package-check.json" } },
    { tool_name: "Bash", tool_input: { command: "rm -rf evidence" } },
    { tool_name: "PowerShell", tool_input: { command: "Remove-Item evidence\\2026-x-dependency-notice.json" } },
    { tool_name: "Bash", tool_input: { command: "node -e \"require('fs').writeFileSync('evidence/1-package-add.json','{}')\"" } }
  ]) {
    const result = await invoke(payload);
    assert.equal(result.code, 2, JSON.stringify(payload));
    assert.match(result.stderr, /보호 파일/);
  }
  for (const payload of [
    { tool_name: "Write", tool_input: { file_path: "evidence/feature-brief.md", content: "x" } },
    { tool_name: "Write", tool_input: { file_path: "evidence/design/screen-map.md", content: "x" } },
    { tool_name: "Bash", tool_input: { command: "cat evidence/2026-x-package-add.json" } }
  ]) {
    const result = await invoke(payload);
    assert.equal(result.code, 0, `${JSON.stringify(payload)} ${result.stderr}`);
  }
});

test("0.4.0 1겹 보강: --no-verify 커밋과 npm 스크립트 안의 설치를 잡되, 평범한 명령은 통과", async () => {
  const { hookBypassFailure, npmScriptInstallFailure } = await import("../lib/policy-engine.mjs");
  for (const command of ['git commit --no-verify -m "x"', "git commit -n -m x", 'git commit -anm "x"', "git -C repo commit --no-verify", 'sh -c "git commit -n -m x"']) {
    assert.ok(hookBypassFailure(command), `막혀야 한다: ${command}`);
  }
  for (const command of ['git commit -m "fix -n option"', "git commit --amend --no-edit", "git log -n 5", "git commit -m x", 'git push origin main', 'echo "git commit --no-verify"']) {
    assert.equal(hookBypassFailure(command), null, `통과해야 한다: ${command}`);
  }
  const scripts = { setup: "npm install left-pad", build: "node build.mjs", all: "npm run setup && npm run build", pretest: "pip install pytest", test: "node --test", lint: "eslint ." };
  for (const command of ["npm run setup", "npm run-script setup", "pnpm run setup", "yarn setup", "yarn run setup", "npm run all", "npm test", "npm t", 'bash -c "npm run setup"']) {
    assert.match(npmScriptInstallFailure(command, scripts) || "", /gg package add/, `막혀야 한다: ${command}`);
  }
  for (const command of ["npm run build", "npm run lint", "yarn lint", "node app.js", "npm run unknown"]) {
    assert.equal(npmScriptInstallFailure(command, scripts), null, `통과해야 한다: ${command}`);
  }
  assert.equal(npmScriptInstallFailure("npm run setup", null), null, "package.json 을 못 읽으면 이 검사는 하지 않는다(2겹이 받는다)");
});
