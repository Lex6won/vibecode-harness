import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pcPolicy } from "../lib/pc-policy.mjs";

const root = resolve(import.meta.dirname, "..");
function fixture(t) {
  const project = mkdtempSync(join(tmpdir(), "gg-pc-synthetic-"));
  t.after(() => rmSync(project, {recursive:true,force:true,maxRetries:4}));
  const put = (name, body) => {
    const path = join(project,name);
    mkdirSync(dirname(path), {recursive:true});
    writeFileSync(path, body);
  };
  const run = (...args) => {
    const r = spawnSync(process.execPath,[join(root,"bin/gg.mjs"),...args,"--project",project],
      {cwd:project,encoding:"utf8",windowsHide:true});
    return { code:r.status, out:r.stdout ? JSON.parse(r.stdout) : {}, err:r.stderr };
  };
  const hook = input => spawnSync(process.execPath,[join(project,".vibecode-harness/bin/claude-pre-tool.mjs")],
    {cwd:project,encoding:"utf8",windowsHide:true,input:JSON.stringify({cwd:project,tool_name:input.command?"Bash":"Write",tool_input:input})});
  return {project,put,run,hook};
}
const pc = {delivery_target:"pc"};

test("PC 기본 기능·자체 코드와 일반 데이터·문서 URL은 허용", t => {
  const {project,put} = fixture(t);
  put("main.py","from pathlib import Path\nimport csv, json\nimport helper\nfrom . import local\n");
  put("helper.py","import tkinter\n");
  put("main.ts", 'import { join } from "node:path"; import * as vscode from "vscode"; import "./local.js";');
  put("local.js", 'const path = require("path"); fetch("https://data.invalid/api"); // normal endpoint');
  put("index.html",'<style>body{color:black}</style><a href="https://docs.invalid">도움말</a><script src="./local.js"></script>');
  put("manifest.json", '{"manifest_version":3,"name":"합성","permissions":["storage"],"host_permissions":["https://data.invalid/*"]}');
  put("README.md", '<script src="https://cdn.invalid/example.js"></script>');
  assert.deepEqual(pcPolicy(project,{}).failures,[]);
  assert.deepEqual(pcPolicy(project,pc).failures,[]);
});

test("단말용 외부 코드·패키지 선언과 생성 폴더의 CDN을 차단하고 원문은 남기지 않는다", t => {
  const {project,put} = fixture(t);
  const cases = [
    ["a.py","import json, requests as client"], ["b.py","from pandas.io import excel"],
    ["c.py",'import importlib\np=importlib.import_module("external")'],
    ["a.js",'import {sum} from "external";'], ["b.ts",'const x = require("external");'],
    ["c.js",'await import("https://cdn.invalid/a.js");'], ["d.js",'importScripts("//cdn.invalid/x.js")'],
    ["e.js",'import "../elsewhere.js"'], ["x.css",'@import url("https://cdn.invalid/a.css");'],
    ["build/client.html",'<script\n src = "//cdn.invalid/a.js?SYNTHETIC_PRIVATE"></script>'],
    ["dist/a.html",'<LINK href=https://cdn.invalid/a.css rel=stylesheet>'],
    ["dist/b.html",'<script type="module">import "https://cdn.invalid/x";</script>'],
    ["manifest.json",'{"manifest_version":3,"content_scripts":[{"js":["https://cdn.invalid/a.js"]}]}'],
    ["vendor/dep.js","/* synthetic */"], ["package.json",'{"devDependencies":{"other":"1"}}'],
    ["package-lock.json",'{"packages":{"node_modules/a":{}}}'],["requirements-test.txt","external==1.0"],
    ["pyproject.toml",'[project]\ndependencies = ["other"]']
  ];
  for (const [name,text] of cases) put(name,text);
  const {failures} = pcPolicy(project,pc);
  for(const [name] of cases) assert.ok(failures.some(x=>x.endsWith(name.replaceAll("/",process.platform==="win32"?"\\":"/"))),name);
  assert.doesNotMatch(JSON.stringify(failures), /SYNTHETIC_PRIVATE|cdn.invalid/);
});

test("자동 인식은 일반 웹과 설치형 결과물을 구분한다", t => {
  const {project,put} = fixture(t);
  put("index.html",'<script src="https://cdn.invalid/x.js"></script>');
  put("manifest.json",'{"name":"가상 웹","display":"browser"}');
  assert.equal(pcPolicy(project,{}),null);
  for(const [name,body] of [
    ["package.json",'{"engines":{"vscode":"^1.0.0"}}'],
    ["manifest.json",'{"manifest_version":3}'], ["config.webmanifest",'{"start_url":"/","display":"standalone"}'],
    ["manifest.xml",'<OfficeApp xmlns="urn:synthetic"/>'], ["requirements.txt","PyInstaller==6.0.0"],
    ["pyproject.toml",'[project]\ndependencies=["nuitka"]'],
    ["package.json",'{"scripts":{"bundle":"electron-builder --win"}}'],
    ["evidence/feature-brief.md","가상 부서 비교 크롬 확장 프로그램"],
    ...["exe","msi","msix","crx","xpi","vsix","appimage","dmg"].map(ext=>["dist/example."+ext,"synthetic"])
  ]){
    put(name,body);
    assert.ok(pcPolicy(project,{})?.failures.some(f=>f.includes("index.html")),name);
    rmSync(join(project,name));
  }
});

test("PC 지정은 갱신에도 유지되며 승인 옵션과 무관하게 설치·기준 등록 전에 거부한다", t => {
  const {project,run,put,hook} = fixture(t);
  assert.equal(run("init","--target","pc").code,0);
  put("main.py","import csv\n");
  assert.equal(run("build").code,0);
  assert.equal(run("verify","--hook").code,0);
  assert.equal(run("update").code,0);
  const lock = JSON.parse(readFileSync(join(project,".vibecode-harness/harness.lock.json")));
  assert.equal(lock.delivery_target,"pc");
  assert.match(lock.pc_policy_sha256,/^[a-f0-9]{64}$/);
  assert.notEqual(run("configure","--target","auto").code,0);
  for (const eco of ["npm","pypi"]) {
    for(const action of ["check","add"]) {
      const r = run("package",action,"--ecosystem",eco,"--name","synthetic-lib","--version","1.0.0","--approve-review","합성 사유");
      assert.equal(r.code,20,JSON.stringify(r));
      assert.equal(r.out.installed,false);
      assert.equal(r.out.status,"blocked");
      assert.match(r.out.reason,/직접 구현/);
    }
  }
  assert.equal(run("package","baseline").code,20);
  assert.equal(existsSync(join(project,"node_modules")),false);
  assert.equal(existsSync(join(project,"package.json")),false);
  assert.equal(hook({file_path:"main.py",content:"import json"}).status,0);
  assert.equal(hook({file_path:"main.py",content:"import external"}).status,2);
  assert.equal(hook({file_path:"panel.html",content:'<script src="//cdn.invalid/a.js"></script>'}).status,2);
  assert.equal(hook({file_path:"main.py",old_string:"import csv",new_string:"import requests"}).status,2);
  put("main.py","import external\n");
  assert.equal(hook({command:"python -m PyInstaller main.py"}).status,2);
  assert.equal(run("build").code,10);
  const r = run("verify","--run-tests");
  assert.equal(r.code,10);
  assert.equal(r.out.status,"blocked");
  assert.equal(r.out.test,undefined);
  assert.match(readFileSync(r.out.receipt,"utf8"),/PC 배포 정책/);
  put("main.py","import csv\n");
  put(".vibecode-harness/lib/pc-policy.mjs","// changed");
  assert.equal(run("verify").code,10);
});

test("기존 프로젝트 PC 전환과 자동 감지, 기존 정책의 우선순위", t => {
  const {run,put} = fixture(t);
  assert.equal(run("init","--runtime","typescript_web").code,0);
  put("app.ts","export const status = 1;");
  put("index.html",'<script src="https://cdn.invalid/test.js"></script>');
  assert.equal(run("build").code,0);
  put("manifest.json",'{"manifest_version":3}');
  assert.equal(run("build").code,10);
  put("manifest.json","{}");
  assert.equal(run("configure","--target","pc").code,0);
  assert.equal(run("verify","--hook").code,10);
  put("index.html","<main>합성</main>");
  assert.equal(run("verify","--hook").code,0);
  put("bad.go","package synthetic");
  assert.equal(run("build").code,10);
});

test("합성 요구와 일반 프로젝트 구분, 기존 project의 패키지 선언·링크 확인", t => {
  const {run,project,put} = fixture(t);
  assert.equal(run("init").code,0);
  put("dist/helper.wasm","synthetic");
  put("server.dll","synthetic");
  assert.equal(run("build").code,0);
  const start = run("start","--brief","개인 PC에 설치할 부서 집계 도구");
  assert.equal(start.out.delivery_target,"pc");
  assert.match(start.out.advisories[0],/외부 패키지/);
  assert.equal(run("verify","--hook").code,10);
  rmSync(join(project,"dist/helper.wasm"));
  rmSync(join(project,"server.dll"));
  put("pyproject.toml",'[tool.poetry.dependencies]\npython = ">=3.11"\nfoo = "2.0"');
  assert.equal(run("build").code,10);
  put("pyproject.toml",'[project]\nname = "synthetic"\ndependencies = []');
  assert.equal(run("build").code,0);
  put("panel.js",'const s = document.createElement("script"); s.src = "https://cdn.invalid/vendor";');
  assert.equal(run("build").code,10);
});

test("자동 감지 전환 시 기존 외부 의존성 차단, 합성 PC 프로젝트에서 외부 코드 없는 수정 허용", t => {
  const {run,put,hook} = fixture(t);
  assert.equal(run("init").code,0);
  put("app.ts",'import x from "foreign";');
  const manifest = {file_path:"manifest.json",content:'{"manifest_version":3}'};
  assert.equal(hook(manifest).status,2);
  put("app.ts",'import {join} from "node:path";');
  assert.equal(hook(manifest).status,0);
  put("manifest.json",manifest.content);
  assert.equal(hook({file_path:"page.js",content:"import 'third-party';"}).status,2);
  assert.equal(hook({file_path:"page.js",content:"const hello = 1;"}).status,0);
  assert.equal(hook({file_path:"dist/tool.vsix",content:"synthetic"}).status,2);
});

test("공백 없는 모듈 구문과 import map의 외부 주소도 확인한다", t => {
  const {project,put} = fixture(t);
  put("main.ts",'import{sum}from"synthetic-lib";');
  put("popup.html",'<script type="importmap">{"imports":{"lib":"https://cdn.invalid/a.js"}}</script>');
  assert.equal(pcPolicy(project,pc).failures.length,2);
  put("main.ts",'import{sum}from"./calc.js";');
  put("calc.js",'export const sum = (a,b) => a + b;');
  put("popup.html",'<script type="importmap">{"imports":{"lib":"./calc.js"}}</script>');
  assert.deepEqual(pcPolicy(project,pc).failures,[]);
});


test("외부 의존성이 없는 PC용 Python 설정은 반복 검증해도 영수증을 요구하지 않는다", t => {
  const {run,put} = fixture(t);
  assert.equal(run("init","--target","pc","--runtime","python_internal").code,0);
  put("app.py","import csv\n");
  put("pyproject.toml",'[project]\nname = "synthetic"\ndependencies = [\n  # no dependencies\n]\n[project.optional-dependencies]\ntests = []');
  for (let i=0;i<2;i++) {
    const result = run("verify","--hook");
    assert.equal(result.code,0,JSON.stringify(result));
    assert.equal(result.out.dependency_receipts.status,"no_dependencies");
  }
  put("pyproject.toml",'[project]\ndependencies = ["synthetic-external==1.0"]');
  assert.equal(run("verify","--hook").code,10);
});

test("배포물 확인은 소스 개발에서 안내하고 커밋 검증에서 차단한다", t => {
  const {run,put} = fixture(t);
  assert.equal(run("init","--target","pc").code,0);
  put("app.py","import csv\n");
  put("dist/synthetic.exe","synthetic binary placeholder");
  const build = run("build");
  assert.equal(build.code,0,JSON.stringify(build));
  assert.deepEqual(build.out.artifact_review,{status:"unverified",count:1});
  assert.equal(run("verify","--hook").code,10);
  put("dist/helper.dll","synthetic binary placeholder");
  assert.equal(run("build").code,10);
  put("app.py","import requests\n");
  assert.equal(run("build").code,10);
});

test("단순 웹 기능 확장 및 실행 파일 목록 요청은 PC 설치 정책으로 오인하지 않는다", t => {
  const {project,put} = fixture(t);
  for (const brief of ["일반 서버형 웹의 확장 기능을 추가", "EXE 파일 목록을 집계하는 서버형 웹", "EXE 파일을 분석하는 웹 서비스"]) {
    put("evidence/feature-brief.md",brief);
    assert.equal(pcPolicy(project,{}),null,brief);
  }
  for (const brief of ["EXE로 만들어 줘", "크롬 확장 프로그램 개발", "개인 PC용 프로그램", "EXE 배포"]) {
    put("evidence/feature-brief.md",brief);
    assert.ok(pcPolicy(project,{}),brief);
  }
});

test("일반 이미지·글꼴 URL과 동일한 로컬 복사본을 구분하되 외부 코드와 미확인 압축본은 차단한다", t => {
  const {project,put} = fixture(t);
  put("app.css",'main { background-image:url(https://data.invalid/bg.png) }');
  put("page.html",'<link rel="preload" as="font" href="https://data.invalid/font.woff2"><script src="./own.min.js"></script>');
  put("own.js","const result = 1;");
  put("own.min.js","const result = 1;");
  assert.deepEqual(pcPolicy(project,pc).failures,[]);
  put("own.min.js","const result=1;");
  assert.ok(pcPolicy(project,pc).failures.some(f=>f.includes("own.min.js")));
  put("own.min.js","const result = 1;");
  put("app.css",'@import url("https://cdn.invalid/external.css?x=image.png");');
  assert.ok(pcPolicy(project,pc).failures.some(f=>f.includes("app.css")));
  put("app.css",'main { background-image:url(https://data.invalid/code.js?x=img.png) }');
  assert.ok(pcPolicy(project,pc).failures.some(f=>f.includes("app.css")));
  put("app.css",'main { background-image:url(https://data.invalid/img.png) }');
  put("page.html",'<link rel="preload" as="script" href="https://cdn.invalid/code.js?x=img.png">');
  assert.ok(pcPolicy(project,pc).failures.some(f=>f.includes("page.html")));
});
