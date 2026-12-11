# 바이브코드 하네스

> 공무원이 Codex, Claude Code와 데스크톱·GitHub 연동 도구로 업무 도구를 만들 때, 기획·화면 설계·구현·테스트·보안 점검을 같은 순서로 진행하도록 돕는 실행형 개발 하네스입니다.

바이브코드 하네스의 목표는 “앱을 빨리 만드는 것”에서 끝나지 않습니다. AI로 만든 결과물이 나중에 검증되고, 보완되고, 운영으로 갈 수 있도록 처음부터 공통 개발 약속과 증적을 남기게 합니다.

![Windows](https://img.shields.io/badge/Windows-supported-blue.svg)
![Node](https://img.shields.io/badge/Node.js-22+-green.svg)
![Languages](https://img.shields.io/badge/languages-Python%20%7C%20JavaScript%20%7C%20TypeScript-orange.svg)
![Checker](https://img.shields.io/badge/vibecode--checker-integrated-informational.svg)
![Evidence](https://img.shields.io/badge/evidence-local%20only-success.svg)

개발존 서버에 적용할 때는 서비스별 정본 경로, 권한, 커밋 검사, 실증·운영 인수 절차를 먼저 설정하세요. [개발존 서버 반영 안내](installer/dev-zone.md)

## 이 도구가 하는 일

1. **시작** — 만들 업무를 개인정보 없이 정리하고, AI 코딩 도구가 읽을 프로젝트 지침을 만듭니다.
2. **설계(안내)** — 화면, 기능, DB, 관리자 화면, 외부 API가 필요한지 먼저 확인하도록 안내합니다. 막지는 않습니다.
3. **집행** — 개발 언어를 **Python, JavaScript, TypeScript**로 제한하고, 허용되지 않은 언어·런타임·정책 변경을 막습니다.
4. **승인 설치** — 새 npm·PyPI 패키지는 `gg package add` 로만 설치합니다. 임시 폴더에서 딸려 오는 것까지 풀고, `vibecode-checker` 가 전부 검사해 차단이 아닐 때만 검사한 그대로(설치 스크립트 끔) 설치합니다.
5. **검증** — 개발 중에는 `gg verify --run-tests`로 시험합니다. 개발존의 관리 실행기는 커밋 후보와 정책·의존성·테스트·체커 근거를 대조합니다.
6. **증적** — 설치·검증·체커 결과를 프로젝트의 `evidence/` 폴더에 영수증으로 남깁니다.

하네스는 보안 승인 도구가 아닙니다. 보안 위험을 직접 판정하는 주체도 아닙니다(판정은 체커가 합니다). 하네스는 **막고, 넘기고, 남깁니다** — 정해진 네 가지는 막고, 판정은 체커에 넘기고, 결과를 영수증으로 남깁니다. 그 밖의 것은 알려 주고 사용자가 고르게 돕습니다.

## 하네스가 반드시 막는 것 — 네 가지뿐

| | 무엇 | 누가 판단하나 |
|---|---|---|
| ① | 승인 언어(Python·JavaScript·TypeScript) 밖의 소스·런타임 | 하네스(기관 정책) |
| ② | 체커 게이트가 **차단**으로 판정한 패키지(악성·레지스트리에 없는 이름·실제 악용 중·치명). 설치 경로는 `gg package add` 하나입니다 | 체커 |
| ③ | 하네스 자체(훅·정책·lock·영수증)를 고치거나 끄는 일 | 하네스 |
| ④ | 커밋 전 검증 실행 — 검증을 돌렸는지, 의존성이 설치 영수증과 맞는지 | 하네스(실행) · 체커(판정) |

이 넷 말고 `gg verify` 가 차단으로 돌려주는 것은 테스트 **실패**뿐입니다(품질 확인 — 유지 여부는 사용자 결정 대기). 기획·설계 기록, 화면 시안 확인, 테스트 미구성·미실행은 출력의 `advisories[]` 로 알리기만 합니다.

### 세 겹으로 겁니다

| 겹 | 어디서 | 누구에게 |
|---|---|---|
| 1 실행 전 | AI 도구의 실행 전 훅 | Claude Code(PreToolUse). Codex 는 이 판에서 붙이지 않았습니다(아래 참고) |
| 2 커밋 때 | `.githooks/pre-commit` → `gg verify --hook` | 도구와 사람 모두 |
| 3 서버 | CI(`templates/vibecode-harness-ci.yml`)의 같은 `gg verify`, 포털의 체커 재점검 | 커밋 훅을 끈(`--no-verify`) 경우까지 |

**한계를 숨기지 않습니다.** 사람이 자기 터미널에서 `pip install`·`npm install` 을 직접 치는 것은 PC 안에서는 막을 수 없습니다. AI 도구의 실행 전 훅은 AI 도구가 실행하는 명령만 봅니다. 그렇게 바뀐 의존성은 2겹(커밋 훅의 영수증 대조)과 3겹(CI·포털)에서 걸립니다. 커밋 훅도 `--no-verify` 로 건너뛸 수 있으므로 3겹(CI·포털)이 마지막 강제 지점입니다.

네 가지 × 세 겹의 칸마다 실제 우회 시도(래퍼 `bash -c`·`sudo`·`FOO=1`·`cmd /c`·`powershell -Command`, `python -m pip`, npm 스크립트에 숨긴 설치, 영수증 직접 쓰기, 잠금 손으로 고치기, 훅 설정 고치기, `core.hooksPath` 바꾸기, `--no-verify` 커밋)를 `tests/escape-matrix.test.mjs` 가 시험으로 고정합니다. 막지 못하는 칸은 그 시험 안에 이유와 "어느 겹이 받는가"를 적어 두었습니다.

### 그 밖은 돕습니다 — 알려 주고 고르게 합니다

| 상황 | 하네스가 하는 일 |
|---|---|
| 패키지가 차단됐다 | 설치하지 않고 대안을 순서대로 보여 줍니다(`alternatives[]`): ① 체커가 권고한 안전한 버전 ② 기관 대체 목록(`package-policy.json` 의 `alternatives`, 기관이 채움) ③ 패키지 없이 직접 구현(표준 라이브러리). 고르는 것은 사용자입니다 |
| 패키지가 조건부다 | 무엇이 왜 걸렸는지와 권고 버전을 알리고, 사람이 사유를 적어 승인하면 설치합니다 |
| 패키지를 더하려 한다 | 설치 전에 딸려 오는 것(직접 1개 + 전이 n개, 설치 스크립트가 있는 패키지)을 알립니다(`incoming`) |
| 배포형(EXE) 프로그램 — 일렉트론·pkg·nexe·tauri·pyinstaller 등 | 배포 파일에 패키지가 통째로 들어가므로 가능하면 패키지 없이 직접 구현하라고 안내합니다(`advisories[]`). 판단은 사용자가 합니다 |
| 기획·설계·화면 시안 | `gg start`·`gg design` 으로 도울 수 있고, 안 써도 막지 않습니다 |

Codex 의 실행 전 훅: Codex 는 공식 문서에 PreToolUse 훅을 제공하지만 "완전한 강제 경계가 아니라 유용한 보호 장치로 다루라(Treat tool hooks as a useful guardrail, not a complete enforcement boundary)"고 적고 있고, 실패 시 동작과 파일 수정(apply_patch) 입력 형식이 문서에 정해져 있지 않아 이 판에서는 붙이지 않았습니다. Codex 에는 2겹·3겹이 똑같이 걸립니다.

## 왜 필요한가

바이브코딩은 구현 속도를 크게 높였습니다. 하지만 정식 운영까지 가려면 소스, 패키지, 테스트, 보안 점검, DB 변경, 운영 책임, 유지보수 계획이 함께 준비되어야 합니다. 이 경로가 없으면 개인 PC, 임시 서버, 외부 서비스에 결과물이 흩어지고 작은 문제가 바이브코딩 전체의 신뢰를 흔들 수 있습니다.

하네스는 이 문제를 “금지”로 풀지 않습니다. 개발자는 빠르게 만들되, 운영 후보가 될 수 있도록 처음부터 다음 약속을 남기게 합니다.

- 허가된 개발 언어와 런타임 안에서 시작합니다.
- 실제 개인정보·비밀값을 프롬프트나 증적에 넣지 않습니다.
- 화면과 기능을 먼저 확인하고 구현합니다.
- 새 패키지는 설치 전에 확인합니다.
- 테스트와 보안 점검을 건너뛰지 않습니다.
- 검증 결과를 사람이 다시 볼 수 있게 남깁니다.

## 하네스·체커·관리 포털의 역할

발표자료의 3자 구조를 하네스 기준으로 정리하면 다음과 같습니다.

| 도구 | 역할 | 하지 않는 일 |
|---|---|---|
| **하네스** | 개발 현장에서 언어·설계·패키지·테스트·보안 점검 순서를 집행합니다. | 취약점 자체 판정, 운영 승인, 관리 포털 직접 조회 |
| **vibecode-checker** | 코드, 의존성, 패키지 위험을 검사하고 한국어 보고서와 결과를 만듭니다. | 기관의 승인·예외·운영 인수 결정 |
| **관리 포털** | 프로젝트, 승격 신청, 증적 메타, 승인·예외·운영 책임을 기록합니다. | 원본 소스 보관, 비밀값 보관, 자동 운영 승인 |

하네스는 체커를 호출해 사실을 확인합니다. 관리 포털은 별도 서비스에서 결과 메타와 승인 흐름을 관리합니다. 하네스가 관리 포털을 직접 신뢰해 로컬 검사를 건너뛰는 구조는 목표가 아닙니다.

## 운영으로 가는 3존 흐름

하네스는 3존 거버넌스 중 **개발존**에서 쓰는 도구입니다.

| 구역 | 목적 | 하네스와의 관계 |
|---|---|---|
| **개발존** | 공무원이 빠르게 만들고 확인하는 곳 | 하네스가 프로젝트 시작, 설계, 구현, 테스트, 체커 점검을 돕습니다. |
| **검증존** | 운영과 같은 조건에서 다시 빌드·테스트·검증하는 곳 | 하네스 증적, 테스트 결과, 체커 결과를 검증 자료로 사용합니다. |
| **운영존** | 실제 사용자에게 안정적으로 서비스하는 곳 | 하네스 통과만으로 운영하지 않고, 사람의 승인과 운영 인수를 거칩니다. |

운영으로 가는 대상은 개발 PC의 임시 실행 상태가 아닙니다. 특정 커밋, 의존성 잠금파일, 테스트 결과, 체커 결과, 필요한 경우 DB migration과 배포 산출물이 함께 검증되어야 합니다.

## 3단계로 시작하기

### 1. 설치하기

현재 설치 스크립트는 **Windows**에서 사용할 수 있습니다. Git을 설치하지 않아도 됩니다.

1. 이 저장소에서 **Code > Download ZIP**을 선택합니다.
2. 받은 ZIP 파일을 모두 풉니다.
3. 압축을 푼 폴더에서 PowerShell을 열고 아래 명령을 실행합니다.

```powershell
Unblock-File .\install.ps1
.\install.ps1 -InstallPrerequisites -AllowGitHubPilotSource
```

설치 과정에서 필요한 경우 Windows가 Node.js LTS와 Python 3.13 설치를 안내합니다. 설치 창의 승인 여부는 사용자가 직접 결정합니다. 설치가 끝나면 하네스와 보안 체커 상태를 자동으로 확인합니다.

설치 파일은 다음 위치에 만들어집니다.

```text
%LOCALAPPDATA%\Gyeonggi\VibeCodeHarness\github-pilot
```

이미 설치한 경우에도 새 ZIP을 다시 받은 뒤 같은 명령을 실행하면, 기존 설치를 백업한 후 새 파일로 교체합니다.

### AI 코딩 도구에게 설치를 맡기는 경우

터미널을 사용할 수 있는 Codex 또는 Claude Code라면 다음처럼 요청해도 됩니다.

```text
https://github.com/Lex6won/vibecode-harness 저장소를 받아서 README에 따라 Windows용 하네스를 설치하고,
설치 후 gg doctor로 상태를 확인해줘. 기존 프로젝트 파일은 덮어쓰지 말고, 결과를 요약해줘.
```

다만 설치 중 Node.js나 Python 설치 창이 뜨면 사용자가 직접 승인해야 합니다.

### 2. 프로젝트에 적용하기

PowerShell에서 아래처럼 하네스 명령 위치를 변수로 지정합니다. 예시는 TypeScript 기반 내부 업무 도구에 Codex와 Claude Code를 함께 적용하는 경우입니다.

```powershell
$gg = "$env:LOCALAPPDATA\Gyeonggi\VibeCodeHarness\github-pilot\gg.cmd"

& $gg init --project C:\work\my-service --tools all --runtime typescript_postgres --level L2
& $gg doctor --project C:\work\my-service
```

`init`은 프로젝트 안에 정책과 실행기를 복사하고, 선택한 AI 도구의 지침과 훅을 적용합니다. 이미 있는 `AGENTS.md`, `CLAUDE.md`, Claude 설정, Git Hook은 덮어쓰지 않습니다. 터미널에서 질문에 답하며 시작하려면 `& $gg init --interactive`를 실행합니다.

| 항목 | 선택 값 | 언제 선택하나요 |
|---|---|---|
| AI 도구 | `codex`, `claude`, `claude-desktop`, `chatgpt-desktop`, `lovable`, `both`, `all` | 하나만 또는 여러 도구를 같은 프로젝트에 적용할 때. `both`는 Codex+Claude Code, `all`은 지원하는 다섯 도구 전체입니다. 기본값은 Python·JavaScript·TypeScript를 동등하게 허용하는 `gg_standard`이며, Lovable은 이 안에서 TypeScript 작업을 만듭니다. |
| 개발 방식 | `python_internal` | 내부 업무 처리·데이터 처리 중심 도구 |
|  | `node_web` | JavaScript 기반 웹 도구 |
|  | `typescript_web` | TypeScript 기반 웹 도구, 일반적인 웹 업무 도구에 권장 |
| 점검 수준 | `L1` | 아이디어 또는 간단한 시제품 |
|  | `L2` | 내부 업무 도구, 테스트와 보안 점검을 함께 수행 |
|  | `L3` | 이관·배포 전 더 엄격한 점검이 필요한 경우 |
| 범위 보호 | `--allow-broad-scope` | `init`은 드라이브 루트, 홈 디렉터리, 하위 저장소·프로젝트 선언이 2개 이상인 폴더를 거부하고 하위 프로젝트 하나를 고르라고 안내합니다. 그 폴더 전체가 한 프로젝트인 것이 확실할 때만 이 플래그로 승인하며, 승인 사실은 lock에 남습니다. |

### 3. 순서대로 개발하기

```powershell
# 1) 만들 업무를 개인정보 없이 짧게 설명합니다.
& $gg start --project C:\work\my-service --brief "민원 처리 현황을 확인하는 내부 웹 도구"

# 2) 화면, DB, 관리자 기능이 필요한지 정리합니다(안내 — 건너뛰어도 막지 않습니다).
& $gg design --project C:\work\my-service --database no --admin no --external-api no --confirm

# 3) 새 패키지는 승인 설치로만 넣습니다(판정만 보려면 package check).
& $gg package check --project C:\work\my-service --ecosystem npm --name example-package --version 1.2.3
& $gg package add --project C:\work\my-service --ecosystem npm --name example-package --version 1.2.3

# 4) 구현한 뒤 정책과 실행 환경을 확인합니다.
& $gg build --project C:\work\my-service

# 5) 테스트와 보안 점검을 실행합니다.
& $gg verify --project C:\work\my-service --run-tests

# 6) 이관 또는 배포 전에 검토 자료를 만듭니다.
& $gg release --project C:\work\my-service
```

## 하네스가 프로젝트에 만드는 것

| 파일·폴더 | 용도 |
|---|---|
| `AGENTS.md` | Codex가 읽는 프로젝트 작업 지침 |
| `.codex/vibecode-harness.md` | Codex에 하네스 사용을 명시하는 보조 지침 |
| `CLAUDE.md` | Claude Code가 읽는 프로젝트 작업 지침 |
| `.claude/settings.json` | Claude Code 작업 전 Hook 설정 |
| `.vibecode-harness/` | 프로젝트에 고정된 하네스 실행기, 정책, lock 파일 |
| `.githooks/pre-commit` | 가능한 경우 커밋 전 `gg verify --hook` 실행 |
| `evidence/` | 기획, 설계, 검증, 체커 증적 저장 |

## AI 코딩 도구 연결

| 도구 | 하네스 적용 방식 |
|---|---|
| Codex (주 도구) | 프로젝트의 `AGENTS.md`와 `.codex/vibecode-harness.md`를 적용합니다. 강제 지점은 커밋 훅과 CI 입니다. |
| Claude Code (주 도구) | 프로젝트의 `CLAUDE.md`와 작업 전 Hook을 적용합니다. 승인되지 않은 언어 파일 생성, 직접 패키지 설치, 하네스 보호 파일·영수증 직접 쓰기, 사람 전용 플래그(`--approve-review`·`--allow-scripts`)는 Hook이 막습니다. 커밋 훅과 CI 도 똑같이 걸립니다. |
| Claude Desktop | 프로젝트 정책 안내를 적용하고 Git 게이트에서 언어·런타임을 강제합니다. 일반 파일 작업을 가로채는 훅을 보장하지 않습니다. |
| ChatGPT/Codex Desktop | 로컬 체크아웃의 `AGENTS.md`와 프로젝트 정책, Git 게이트를 사용합니다. 로그인 정보·토큰은 읽지 않습니다. |
| Lovable + GitHub | JavaScript·TypeScript·PostgreSQL 공통 프로필과 전용 동기화 브랜치·GitHub PR 게이트를 적용합니다. Supabase는 PostgreSQL 기반의 선택 가능한 연동이며, Lovable 내부 지침은 안내이고 PR 게이트가 강제 지점입니다. |

Git 저장소이고 기존 Hook 설정과 충돌하지 않는 경우에는 커밋 전에 `gg verify --hook`을 실행하는 Hook도 적용합니다. 기존 Hook이 있으면 덮어쓰지 않고 수동 확인이 필요하다고 알려줍니다.

## 패키지와 보안 점검

### 승인 설치 `gg package add`

```powershell
& $gg package add --project C:\work\my-service --ecosystem npm --name example-package --version 1.2.3 [--dev]
```

1. **풀기** — 프로젝트를 건드리지 않고 임시 폴더에서 잠금 파일만 만듭니다(npm `--package-lock-only --ignore-scripts`, PyPI `pip --dry-run --only-binary :all: --report`). 코드를 실행하지 않습니다. 이때 **무엇이 딸려 오는지**(직접 1개 + 전이 n개, 설치 스크립트가 있는 패키지)를 알려 줍니다.
2. **전수 검사** — 풀린 잠금 전체를 체커로 검사합니다(`gvskb scan <임시 폴더> --deps local --fail-on never`). 판정은 체커의 배포 게이트(`gate`)를 그대로 옮겨 적습니다.

   | 체커 판정 | 결과 | 종료코드 |
   |---|---|---|
   | 차단(의존성 사유) | 설치하지 않음 — 누구도 예외 없음 | 20 |
   | 판정 불가·검사 범위 결손·확인 못 한 패키지·승인 레지스트리 밖 출처·휠 없음 | 설치하지 않음 | 41 |
   | 조건부(취약점은 있으나 차단 기준은 아님) | 설치하지 않음. 사람이 사유를 적어 `--approve-review "<사유>"` 를 붙이면 설치 | 42 |
   | 승인 | 설치 | 0 |

3. **설치** — 검사한 잠금 **그대로**만 설치합니다(npm `ci --ignore-scripts`, PyPI `--require-hashes --no-deps`). 설치 스크립트는 끕니다. 필요하면 사람이 `--allow-scripts <이름>` 으로 허용합니다. 실패하면 의존성 파일을 설치 전 내용으로 되돌립니다(70).
4. **영수증** — `evidence/<시각>-package-add.json` 에 요청·풀린 목록(해시·출처·판정)·잠금 해시·체커 판·설치 명령·사람 승인을 남깁니다. 사용자 이름·메일·PC 이름은 넣지 않습니다.

- PyPI 는 프로젝트 가상환경(`.venv`)이 있을 때만 설치합니다. PC 전체의 Python 에는 설치하지 않습니다.
- `gg package check` 는 같은 판정을 설치 없이 보여 줍니다(조건부·승인 0, 차단 20, 판정 불가 41).
- 영수증이 없는 기존 프로젝트는 `gg package baseline` 으로 지금의 잠금 상태를 전수 검사해 기준 영수증을 만듭니다(차단이면 만들지 않고, 조건부는 사람 승인이 필요합니다). 그 뒤 커밋 훅은 의존성 파일이 마지막 영수증과 다르면 막습니다(20). 패키지를 **지우기만** 한 변경은 통과합니다.
- 알려진 제약: 체커 0.6.7 은 PyPI 고정 목록만 든 폴더에서 패키지가 깨끗해도 "검사된 파일 0개"로 판정 불가를 냅니다. 그래서 지금은 PyPI 패키지가 깨끗하면 41(설치 안 함)로 끝납니다 — 체커 쪽 수정 또는 사용자 결정이 필요합니다.

### `gg verify`

`gg verify --run-tests`는 다음을 순서대로 확인합니다.

1. 허용 언어, 런타임 위반, 하네스 정책 파일·훅 등록의 무결성(막음, 10)
2. 의존성 파일과 설치 영수증의 일치(막음, 20)
3. 프로젝트의 테스트 명령(실패하면 막음, 30)
4. (`--local-checker` 를 붙인 경우) `vibecode-checker` 0.6.0 이상의 코드·패키지 점검 — 패키지 점검은 체커 기본(이 PC 의 위협정보와 대조, 네트워크 없음)

출력 맨 위의 `harness_versions` 는 실행 중인 하네스 판, lock 을 만든 판, (번들이면) 승인 번들 판입니다. 둘이 다르면 `gg update` 를 안내합니다. 기획·설계 기록, 화면 시안 확인, 테스트 미구성·미실행, 승인 런타임이 PC 에 없는 것은 `advisories[]` 로 알립니다. 체커가 없거나 0.6.0 보다 오래됐거나 검사 범위·의존성 점검이 불완전하면 성공으로 처리하지 않고 `incomplete`로 표시합니다. 체커 판정은 다음과 같이 옮겨 적습니다 — 차단(`blocked`)은 검증 중단, 판정 불가(`undetermined`, 예: 위협정보가 없어 패키지를 보지 못함)는 `incomplete`(차단이 아니라 '검사 못 함'), 승인·조건부는 `review_required`. 자세한 표는 `shared/policies/checker-contract.yaml` 에 있습니다.

체커 보고서를 별도로 만들려면 다음처럼 실행합니다(패키지 점검은 기본으로 포함됩니다).

```powershell
gvskb scan C:\work\my-service -o 보안점검.md
```

체커는 `보안점검.md`와 인쇄용 `보안점검.html`을 함께 만듭니다. 보고서에는 발견 항목, 이유, 수정 방향, 의존성 점검 결과가 한국어로 정리됩니다.

## 결과 읽는 법

| 결과 | 뜻 | 다음 행동 |
|---|---|---|
| `ready` | 언어·런타임·정책·설계 조건을 통과했습니다. | 구현 또는 다음 점검으로 진행합니다. |
| `blocked` | 정책, 테스트 또는 체커 차단 조건에 문제가 있습니다. | 표시된 문제를 고친 뒤 다시 실행합니다. |
| `incomplete` | 체커, 검사 대상, 의존성 점검 등 일부 확인을 마치지 못했습니다. | 누락된 항목을 확인한 뒤 다시 실행합니다. |
| `review_required` | 자동 점검은 끝났지만 이관·배포 전 사람 검토가 필요합니다. | 최신 보안 점검 결과와 미해결 항목을 확인합니다. |

`review_required`는 실패가 아닙니다. 하네스와 체커가 만든 증적을 사람이 확인하고, 운영 승격 여부를 별도 절차에서 결정해야 한다는 뜻입니다.

## 개인정보와 파일 처리

- 하네스가 만드는 기획·설계·검증 증적과 체커 보고서는 사용자의 프로젝트 폴더 또는 사용자가 지정한 PC 위치에 저장됩니다.
- 하네스는 프로젝트 원본 소스나 보고서 본문을 자체 서버로 전송하지 않습니다.
- 온라인 의존성 점검을 사용할 때는 체커가 취약점 정보를 확인하기 위해 **패키지 이름과 버전**을 조회할 수 있습니다. 원본 소스와 보고서 본문은 전송하지 않습니다.
- Codex, Claude Code 등 AI 도구에 직접 입력하는 내용은 각 도구의 처리 정책을 따릅니다. 개인정보, 비밀번호, 인증정보, 실제 API 키를 입력하지 마세요.

## 자주 묻는 문제

### `gvskb` 또는 체커를 찾을 수 없다고 나옵니다

하네스 설치 폴더에서 설치 명령을 다시 실행합니다.

```powershell
.\install.ps1 -InstallPrerequisites -AllowGitHubPilotSource
```

그 뒤 프로젝트에서 `& $gg doctor --project C:\work\my-service`를 실행해 상태를 확인합니다.

### 이전 설치 정리 — `VibeCodeHarness\gg.cmd` 가 남아 있습니다

0.3.0 부터 기본 설치 경로가 `%LOCALAPPDATA%\Gyeonggi\VibeCodeHarness\github-pilot` 입니다(이전 스크립트는 상위 폴더 `…\VibeCodeHarness` 에 바로 풀었습니다). 설치 스크립트는 옛 위치에 `gg.cmd` 가 있으면 `gg.cmd.superseded-<번호>` 로 이름을 바꾸고 경고를 띄웁니다 — 두 벌이 공존해 옛 런처가 계속 쓰이는 일을 막기 위해서입니다. 다음을 손으로 마무리하세요.

1. 사용자 PATH 에 `…\Gyeonggi\VibeCodeHarness` 가 등록돼 있으면 `…\VibeCodeHarness\github-pilot` 으로 바꿉니다(`-AddToUserPath` 로 다시 설치하면 새 경로가 추가됩니다).
2. 옛 폴더의 `bin\`, `lib\`, `shared\` 는 더 이상 쓰이지 않습니다. 확인 후 지워도 됩니다(설치 영수증 `.vibecode-harness-install.json` 의 `retired_legacy_launcher` 에 바꾼 파일이 적혀 있습니다).
3. 기존 프로젝트는 새 설치본으로 `gg update --project <폴더>` 를 한 번 실행합니다 — 0.3.0 은 lock 지문 전수 검사와 훅 등록 검사를 하므로, 이것 없이 `gg verify` 를 돌리면 "lock 이 구버전입니다" 로 막힙니다.

### 0.4.0 으로 올렸더니 `gg verify` 가 막힙니다

0.4.0 은 정책 파일과 실행기가 바뀌어 lock 지문이 달라집니다. 기존 프로젝트는 새 설치본으로 `gg update --project <폴더>` 를 한 번 실행합니다(보호 경로를 쓰므로 사람이 직접 실행합니다). 그다음 의존성이 있는 프로젝트는 `gg package baseline` 으로 기준 영수증을 만듭니다(조건부가 있으면 `--approve-review "<사유>"`). 첫 `gg verify` 는 영수증이 없어도 한 번은 안내만 하고, 그 뒤에는 막습니다.

### PowerShell이 `install.ps1` 실행을 막습니다

다운로드한 파일의 차단 표시를 해제한 뒤 다시 실행합니다.

```powershell
Unblock-File .\install.ps1
```

### 테스트가 실행되지 않습니다

테스트는 프로젝트 코드를 실행하므로 `--run-tests` 를 붙여야 돕니다. 붙이지 않았거나 테스트 명령이 없으면 막지 않고 `advisories[]` 로 알립니다. `package.json`의 `scripts.test`(`node --test`) 또는 Python 프로젝트의 테스트 환경을 준비한 뒤 `gg verify --run-tests`를 다시 실행하세요.

### 운영 배포까지 자동으로 해 주나요?

아닙니다. 하네스는 개발존에서 운영 후보가 될 수 있는 증적을 만드는 도구입니다. 실제 운영 승격은 검증존, 관리 포털, 서비스 오너, 보안·AX·운영 담당자의 승인 절차가 필요합니다.

## 더 알아보기

- 보안 체커: [Lex6won/vibecode-checker](https://github.com/Lex6won/vibecode-checker)
- 체커의 MCP 연결과 보고서 읽는 법: 체커 저장소 README
