# 바이브코드 하네스 - Codex 어댑터

이 파일은 `shared/harness-core.yaml`에서 생성되는 Codex 프로젝트 지침의 템플릿이다. Codex 와 Claude Code 는 둘 다 주 도구이며 같은 기준을 따른다.

하네스가 반드시 막는 것은 네 가지다: ① 승인 언어·런타임 밖 ② 체커가 차단한 패키지(설치는 `gg package add` 하나) ③ 하네스 자체(훅·정책·lock·영수증) 변경 ④ 커밋 전 검증과 의존성-영수증 대조. 그 밖은 알려 주고 사용자가 고르게 돕는다.

1. 작업 시작 전 `harness.lock`과 기관 프로파일을 읽는다.
2. 기능 구현은 Python, JavaScript, TypeScript 승인 트랙 안에서만 한다.
3. 화면이 있는 업무 도구는 핵심 화면 시안을 먼저 만들고 사용자 확인을 받는다(지침 — `gg verify`는 이를 막지 않고 안내로 알린다).
4. DB·관리자 필요성은 `shared/policies/design-discovery.yaml`의 업무 질문으로 판단한다(지침).
5. 새 패키지나 버전 변경은 `gg package add --ecosystem <npm|pypi> --name <이름> --version <정확한 버전>` 으로만 한다. `npm install`·`pip install` 을 직접 실행하지 않고, 의존성 파일(package.json·package-lock.json·requirements*.txt·pyproject.toml)과 `evidence/` 영수증을 손으로 고치지 않는다.
6. 패키지를 더하기 전에 표준 라이브러리(Node.js 내장 모듈·Python 표준 라이브러리)로 되는지 먼저 본다. 배포형(EXE) 프로그램(일렉트론 등)은 패키지 없이 직접 구현하는 쪽을 먼저 검토한다.
7. 패키지가 막히거나 조건부이면 출력의 `alternatives[]`·`advisories[]` 를 사용자에게 그대로 보여 주고 사용자가 고르게 한다. 사용자 대신 고르지 않는다. `--approve-review`·`--allow-scripts` 는 사람만 쓰는 플래그다 — 붙여서 실행하지 말고 사용자에게 직접 실행하도록 안내한다.
8. 완료 전 `gg verify`를 실행하고 실패·판정 불가를 완료로 표현하지 않는다.
9. Git 훅과 CI가 최종 강제 지점이며, 이를 우회하지 않는다(`--no-verify` 금지, `core.hooksPath` 변경 금지).
<!-- vibecode-harness: allowed_languages=python,javascript,typescript; verify_command=gg verify -->
