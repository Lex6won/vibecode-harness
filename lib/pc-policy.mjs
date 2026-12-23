// Source policy for locally installed/portable software. No project code is
// imported or evaluated, and no registry or CDN is contacted.
import { pyprojectDependencyLines, pyprojectPackageLines } from "./dependency-state.mjs";
import { isBuiltin } from "node:module";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";

export const PC_RULE = "개인 PC용 도구는 언어·실행 환경의 기본 기능과 직접 작성한 로컬 코드만 사용합니다. 외부 패키지·CDN·복사한 라이브러리를 제거하고 필요한 기능을 직접 구현하세요.";
const packagers = new Set([
  "electron", "electron-builder", "electron-forge", "@electron-forge/cli", "pkg", "@yao-pkg/pkg", "nexe",
  "@tauri-apps/cli", "@tauri-apps/api", "nw", "nw-builder", "pyinstaller", "cx-freeze", "nuitka",
  "py2exe", "briefcase", "py2app", "vsce", "@vscode/vsce", "web-ext", "wxt", "plasmo"
]);
const source = /\.(?:[cm]?[jt]sx?|pyw?|html?|css|scss|vue|svelte|xhtml|svg)$/i;
const artifact = /\.(?:exe|msi|msix(?:bundle)?|appx(?:bundle)?|dmg|pkg|appimage|deb|rpm|vsix|crx|xpi|xlam|ppam|vsto|xll|com|scr|appinstaller|msixupload|appref-ms)$/i;
const embedded = /\.(?:jar|whl|pyd|dll|wasm|so|dylib)$/i;
const metadata = /^(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|requirements[^/]*\.txt|pyproject\.toml|pipfile(?:\.lock)?|setup\.cfg|(?:poetry|yarn|uv|bun)\.lock|pnpm-lock\.yaml|manifest\.(?:json|xml)|[^/]+\.webmanifest)$/i;
const excluded = new Set([".git", ".githooks", ".vibecode-harness", "node_modules", ".venv", "venv", ".check-reports", "coverage", "evidence", "__pycache__"]);
const groups = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies", "bundledDependencies", "bundleDependencies", "overrides"];
const maxBytes = 4 * 1024 * 1024;
const toolCommand = /(?:^|[\s"'\\/;&|])(?:pyinstaller|nuitka|py2exe|cx[_-]freeze|electron-builder|electron-forge|vsce\s+package|web-ext\s+build|tauri\s+build|makensis|iscc)(?:\.exe)?(?=$|[\s"';|&])/i;
const remote = /^(?:[a-z][\w+.-]*:|[\\/]{2})/i;
function passiveResource(ref) {
  try {
    const url = new URL(ref, "https://local.invalid/");
    return ["http:", "https:"].includes(url.protocol) && /\.(?:png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf)$/i.test(url.pathname);
  } catch { return false; }
}
const libraryPath = /(?:^|[\\/])(?:node_modules|site-packages|vendor|third[_-]party|cdn)(?:[\\/]|$)/i;
const minPath = /\.min\.(?:js|css)(?:[?#]|$)/i;

export function pcIntent(text) {
  const request = text.replace(/(?:exe|설치형|확장\s*프로그램)(?:는|를|을|은)?\s*(?:제외|없이|금지|아니|만들지|사용하지)/gi, "");
  const explicitType = /(?:\b(?:desktop app|browser extension|chrome extension|vs code extension)\b|확장\s*프로그램|(?:브라우저|크롬|엣지|VS\s*Code|엑셀|오피스)\s*(?:확장|추가\s*기능|플러그인)|(?:개인\s*)?PC\s*(?:용|에\s*설치)|설치형|포터블|데스크톱\s*앱|독립형\s*HTML|로컬\s*HTML|윈도우\s*(?:앱|프로그램)|설치\s*프로그램|데스크탑\s*앱)/i;
  // An executable name can be an input to a report or inventory. Require a
  // delivery verb or an explicit artifact request when no app type is given.
  const executable = /(?:\b(?:exe|msi|msix|vsix|crx|xpi)\b)(?:\s*(?:파일|형식|프로그램))?\s*(?:로|으로|를|을)?\s*(?:만들|제작|생성|빌드|패키징|배포|개발|설치할|변환)|(?:만들|제작|생성|빌드|패키징|배포|개발)[^\n]{0,24}\b(?:exe|msi|msix|vsix|crx|xpi)\b/i;
  const inputOnly = request.replace(/\b(?:exe|msi|msix|vsix|crx|xpi)\b(?:\s*파일)?\s*(?:의|을|를)?\s*(?:목록|현황|분석|검사|검색|확장자|개수|이름|입력|인벤토리)/gi, "");
  return explicitType.test(inputOnly) || executable.test(inputOnly) || /\b(?:exe|msi|msix|vsix|crx|xpi)\b/i.test(inputOnly);
}

function fileSignal(file) {
  const name = basename(file);
  if (artifact.test(name)) return "설치·배포 파일";
  if (/\.(?:iss|nsi|wxs|appxmanifest|pyw|desktop)$/i.test(name) ||
      /^(?:tauri\.conf\.json|electron-builder\.(?:ya?ml|json)|forge\.config\.[cm]?[jt]s)$/i.test(name)) return "PC 앱 설정";
  return null;
}

function signal(file, text) {
  const name = basename(file).toLowerCase();
  if (name === "package.json") {
    try {
      const pkg = JSON.parse(text);
      if (pkg.engines?.vscode || pkg.activationEvents || pkg.extensionKind || pkg.contributes?.commands) return "VS Code 확장";
      if (Object.values(pkg.scripts || {}).some(cmd => toolCommand.test(cmd))) return "패키징 명령";
      for (const group of groups) {
        const hit = Object.keys(pkg[group] || {}).find(key => packagers.has(key.toLowerCase()));
        if (hit) return hit.toLowerCase();
      }
    } catch { if (/"(?:vscode|activationEvents)"\s*:/.test(text)) return "확장 설정"; }
  }
  if (name === "manifest.json" || name.endsWith(".webmanifest")) {
    if (/"manifest_version"\s*:/.test(text)) return "브라우저 확장";
    if (/"start_url"\s*:/.test(text) && /"display"\s*:\s*"(?:standalone|fullscreen|minimal-ui|window-controls-overlay)"/.test(text)) return "설치형 웹 앱";
  }
  if (name === "manifest.xml" && /<OfficeApp\b/i.test(text)) return "Office 추가 기능";
  if (/^(?:requirements.*\.txt|pyproject\.toml|pipfile|setup\.cfg)$/.test(name) &&
      /(?:^|["'\s])(?:pyinstaller|cx[-_.]?freeze|nuitka|py2exe|briefcase|py2app)(?=["'\s=<>!~;\[]|$)/im.test(text.replace(/^\s*#.*$/gm, ""))) return "Python 패키징";
  return null;
}

// Keep this list aligned with the supported Python baseline. Do not resolve
// imports by running an interpreter or importing files in the user's project.
// Python 3.11 sys.stdlib_module_names, frozen at development time.
const stdlib = new Set([
  "__future__ _abc _aix_support _ast _asyncio _bisect _blake2 _bootsubprocess _bz2",
  "_codecs _codecs_cn _codecs_hk _codecs_iso2022 _codecs_jp _codecs_kr _codecs_tw _collections _collections_abc",
  "_compat_pickle _compression _contextvars _crypt _csv _ctypes _curses _curses_panel _datetime",
  "_dbm _decimal _elementtree _frozen_importlib _frozen_importlib_external _functools _gdbm _hashlib _heapq",
  "_imp _io _json _locale _lsprof _lzma _markupbase _md5 _msi",
  "_multibytecodec _multiprocessing _opcode _operator _osx_support _overlapped _pickle _posixshmem _posixsubprocess",
  "_py_abc _pydecimal _pyio _queue _random _scproxy _sha1 _sha256 _sha3",
  "_sha512 _signal _sitebuiltins _socket _sqlite3 _sre _ssl _stat _statistics",
  "_string _strptime _struct _symtable _thread _threading_local _tkinter _tokenize _tracemalloc",
  "_typing _uuid _warnings _weakref _weakrefset _winapi _zoneinfo abc aifc",
  "antigravity argparse array ast asynchat asyncio asyncore atexit audioop",
  "base64 bdb binascii bisect builtins bz2 cProfile calendar cgi",
  "cgitb chunk cmath cmd code codecs codeop collections colorsys",
  "compileall concurrent configparser contextlib contextvars copy copyreg crypt csv",
  "ctypes curses dataclasses datetime dbm decimal difflib dis distutils",
  "doctest email encodings ensurepip enum errno faulthandler fcntl filecmp",
  "fileinput fnmatch fractions ftplib functools gc genericpath getopt getpass",
  "gettext glob graphlib grp gzip hashlib heapq hmac html",
  "http idlelib imaplib imghdr imp importlib inspect io ipaddress",
  "itertools json keyword lib2to3 linecache locale logging lzma mailbox",
  "mailcap marshal math mimetypes mmap modulefinder msilib msvcrt multiprocessing",
  "netrc nis nntplib nt ntpath nturl2path numbers opcode operator",
  "optparse os ossaudiodev pathlib pdb pickle pickletools pipes pkgutil",
  "platform plistlib poplib posix posixpath pprint profile pstats pty",
  "pwd py_compile pyclbr pydoc pydoc_data pyexpat queue quopri random",
  "re readline reprlib resource rlcompleter runpy sched secrets select",
  "selectors shelve shlex shutil signal site smtpd smtplib sndhdr",
  "socket socketserver spwd sqlite3 sre_compile sre_constants sre_parse ssl stat",
  "statistics string stringprep struct subprocess sunau symtable sys sysconfig",
  "syslog tabnanny tarfile telnetlib tempfile termios textwrap this threading",
  "time timeit tkinter token tokenize tomllib trace traceback tracemalloc",
  "tty turtle turtledemo types typing unicodedata unittest urllib uu",
  "uuid venv warnings wave weakref webbrowser winreg winsound wsgiref",
  "xdrlib xml xmlrpc zipapp zipfile zipimport zlib zoneinfo",
].join(" ").split(" "));

function localPython(root, file, name) {
  const key = name.split(".")[0];
  if (stdlib.has(key)) return true;
  return [dirname(file), root, join(root, "src")].some(dir =>
    [join(dir, key + ".py"), join(dir, key, "__init__.py")].some(path => {
      try { return lstatSync(path).isFile(); } catch { return false; }
    }));
}

function pythonViolation(root, file, text) {
  // Ignore stand-alone comments and docstrings. Dynamic import targets which
  // cannot be determined statically need review.
  const lines = text.replace(/\\\r?\n/g, " ").replace(/^\s*(?:"""[\s\S]*?"""|'{3}[\s\S]*?'{3})/gm, "");
  for (const line of lines.split(/\r?\n/)) {
    const code = line.replace(/#.*$/, "");
    for (const m of code.matchAll(/(?:^|[;:])\s*(?:from\s+([\w.]+)\s+import\b|import\s+([^;]+))/g)) {
      for (const item of (m[1] || m[2]).split(",")) {
        const name = item.trim().split(/\s/)[0];
        if (name && !name.startsWith(".") && !localPython(root, file, name)) return "외부 Python 모듈";
      }
    }
    for (const m of code.matchAll(/\b(?:__import__|import_module)\s*\(\s*(?:["']([\w.]+)["'])?/g)) {
      if (!m[1] || !localPython(root, file, m[1])) return "외부 또는 미확인 동적 모듈";
    }
  }
  return null;
}

function localCodeReference(root, file, ref) {
  if (libraryPath.test(ref)) return false;
  if (!minPath.test(ref)) return true;
  const target = resolve(dirname(file), ref.split(/[?#]/)[0]);
  const rel = relative(root, target);
  if (rel === ".." || rel.startsWith(".." + sep)) return false;
  try { return sameLocalSource(target, readText(target)); } catch { return false; }
}

function sameLocalSource(file, text) {
  const original = file.replace(/\.min\.(js|css)$/i, ".$1");
  if (original === file || libraryPath.test(original)) return false;
  try { return readText(original) === text; } catch { return false; }
}

function scriptViolation(root, file, text) {
  const code = text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/^\s*\/\/.*$/gm, "");
  for (const match of code.matchAll(/(?:\b(?:import|export)\s*(?:[^;"'{}]*\{[^}]*\}\s*|[^;"']{0,300}?\s+)?from\s*|\bimport\s*(?=["'\x60])|\b(?:import|require(?:\.resolve)?|importScripts|new\s+(?:Shared)?Worker)\s*\(\s*)(?:["'\x60]([^"'\x60]*)["'\x60])?/g)) {
    const id = match[1];
    if (!id || id.includes("\x24{")) return "미확인 동적 코드 로딩";
    if (isBuiltin(id) || id === "vscode") continue;
    if (!/^\.\.?\//.test(id) || !localCodeReference(root, file, id)) return "외부 JS·TS 모듈";
    const rel = relative(root, resolve(dirname(file), id));
    if (rel === ".." || rel.startsWith(".." + sep)) return "프로젝트 밖의 모듈";
  }
  if (/\b(?:importScripts|import|require)\s*\([^)]*["'\x60](?:https?:)?\/\//i.test(code) ||
      /\b(?:src|href)\s*=\s*["'\x60](?:https?:)?\/\/(?:cdn\.|cdnjs\.|unpkg\.|esm\.|ajax\.googleapis\.)/i.test(code)) return "외부 코드 로딩";
  if (/\b(?:src|href)\s*=\s*["'\x60](?:https?:)?\/\/[^"'\x60]*\.(?:[cm]?js|css|wasm)\b/i.test(code) ||
      /\b(?:fetch|importScripts)\s*\([^)]*(?:https?:)?\/\/[^)]*\.(?:[cm]?js|css|wasm)\b/i.test(code)) return "외부 실행 코드 로딩";
  return null;
}

function sourceViolation(root, file, text) {
  if (/\.pyw?$/i.test(file)) return pythonViolation(root, file, text);
  if (/^(?:jquery|react(?:-dom)?|bootstrap|lodash|vue(?:\.global)?|axios|chart|xlsx|moment|d3)(?:[.-](?:v?\d[\w.-]*|bundle|full))?\.(?:js|css)$/i.test(basename(file))) return "제3자 라이브러리로 보이는 파일";
  if (libraryPath.test(relative(root, file))) return "외부 라이브러리 경로";
  if (minPath.test(file) && !sameLocalSource(file, text)) return "출처 확인이 필요한 압축 파일";
  const body = text.replace(/<!--[\s\S]*?-->/g, "");
  if (/\.(?:html?|vue|svelte|xhtml|svg)$/i.test(file)) {
    for (const [tag] of body.matchAll(/<(?:script|link)\b[^>]*>/gi)) {
      if (/^<link\b/i.test(tag) && !/\b(?:stylesheet|modulepreload|preload)\b/i.test(tag)) continue;
      if (/^<link\b/i.test(tag) && /\brel\s*=\s*["']?preload\b/i.test(tag) &&
          !/\b(?:stylesheet|modulepreload)\b/i.test(tag) && /\bas\s*=\s*["']?(?:image|font)\b/i.test(tag)) {
        const resource = /\bhref\s*=\s*["']?([^"'\s>]+)/i.exec(tag)?.[1];
        if (resource && passiveResource(resource)) continue;
      }
      const ref = /\b(?:src|href)\s*=\s*["']?([^"'\s>]+)/i.exec(tag)?.[1];
      if (ref && (remote.test(ref) || !localCodeReference(root, file, ref) || ref.includes("&#"))) return "외부 스크립트·스타일";
    }
    for (const [, attrs, script] of body.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
      if (/\btype\s*=\s*["']?importmap\b/i.test(attrs)) {
        try {
          const map = JSON.parse(script);
          for (const table of [map.imports || {}, ...Object.values(map.scopes || {})]) {
            if (Object.values(table).some(ref => typeof ref !== "string" || remote.test(ref) || !localCodeReference(root, file, ref))) return "외부 import map";
          }
        } catch { return "import map 확인 불가"; }
        continue;
      }
      const issue = scriptViolation(root, file, script);
      if (issue) return issue;
    }
  }
  if (/\.(?:css|scss|html?|vue|svelte|xhtml|svg)$/i.test(file)) {
    const css = body.replace(/\/\*[\s\S]*?\*\//g, "");
    if (/@import\s+(?:url\(\s*)?["']?(?:https?:)?\/\//i.test(css)) return "외부 CSS";
    for (const match of css.matchAll(/url\(\s*["']?((?:https?:)?\/\/[^"'\s)]+)/gi)) {
      if (!passiveResource(match[1])) return "외부 코드 또는 확인할 수 없는 CSS 리소스";
    }
    return null;
  }
  return scriptViolation(root, file, text);
}

function dependencyViolation(file, text) {
  const name = basename(file).toLowerCase();
  if (name === "package.json") {
    let pkg;
    try { pkg = JSON.parse(text); } catch { return "패키지 선언 확인 불가"; }
    if (groups.some(key => Object.keys(pkg[key] || {}).length)) return "외부 npm 패키지 선언";
    if (Object.values(pkg.scripts || {}).some(cmd => /\b(?:npx|bunx|pip3?\s+install|npm\s+(?:exec|install|i))\b/i.test(cmd))) return "외부 패키지 실행 명령";
  } else if (["package-lock.json", "npm-shrinkwrap.json"].includes(name)) {
    try {
      const lock = JSON.parse(text);
      if (Object.keys(lock.packages || {}).some(key => key) || Object.keys(lock.dependencies || {}).length) return "외부 npm 잠금 항목";
    } catch { return "잠금 확인 불가"; }
  } else if (/^requirements.*\.txt$/.test(name)) {
    if (text.split(/\r?\n/).some(row => row.trim() && !row.trim().startsWith("#"))) return "외부 Python 의존성";
  } else if (/^(?:pyproject\.toml|setup\.cfg|pipfile)$/.test(name)) {
    if (name === "pyproject.toml") {
      const lines = pyprojectPackageLines(pyprojectDependencyLines(text));
      if (!lines || lines.length) return "Python 의존성 설정";
      return null;
    }
    const cleaned = text.replace(/^\s*#.*$/gm, "");
    if (/^\s*(?:dependencies|requires|install_requires)\s*=\s*(?!\s*\[\s*\])\S/im.test(cleaned) ||
        /^\s*\[(?:.*dependencies|dependency-groups|packages|dev-packages|options\.extras_require)\]\s*\n\s*(?!python\s*=)[\w"'-]+\s*=/im.test(cleaned)) return "Python 의존성 설정";
  } else if (/^(?:pipfile\.lock|(?:yarn|poetry|uv|bun)\.lock|pnpm-lock\.yaml)$/.test(name) && text.trim()) return "외부 패키지 잠금 파일";
  if (/^(?:manifest\.json|manifest\.xml)$/.test(name) &&
      /(?:["'](?:https?:)?\/\/[^"']+\.(?:[cm]?js|css|wasm)\b|<SourceLocation\b[^>]*https?:\/\/)/i.test(text)) return "확장 프로그램 외부 코드";
  return null;
}

function readText(path) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size > maxBytes) throw new Error("검사 범위 초과");
  const data = readFileSync(path);
  if (data.length > maxBytes || data.includes(0)) throw new Error("텍스트 확인 불가");
  return new TextDecoder("utf-8", { fatal: true }).decode(data);
}

// Include build and dist, unlike the language scan. Never follow links.
function inventory(root, errors) {
  const paths = [];
  function visit(dir) {
    for (const entry of readdirSync(dir, {withFileTypes:true})) {
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink()) { errors.push([path, "링크 대상 확인 불가"]); continue; }
      if (entry.isDirectory()) {
        if (entry.name.endsWith(".app")) paths.push(path);
        if (!excluded.has(entry.name.toLowerCase())) visit(path);
      } else if (entry.isFile()) paths.push(path);
    }
  }
  visit(root);
  return paths;
}

export function pcPolicy(project, lock, { requested = [], command = "", identifyOnly = false, sourceOnly = false } = {}) {
  const root = resolve(project);
  const tool = requested.find(item => packagers.has(item.name.toLowerCase().replace(/_/g, "-")));
  let target = lock.delivery_target === "pc" ? "PC 직접 지정" : tool?.name;
  if (!target && toolCommand.test(command)) target = "패키징 명령";
  const issues = [];
  const paths = inventory(root, issues);
  const brief = join(root, "evidence", "feature-brief.md");
  if (!target && lstatSync(join(root, "evidence"), {throwIfNoEntry:false})?.isDirectory() &&
      lstatSync(brief, {throwIfNoEntry:false})?.isFile()) {
    try { if (pcIntent(readText(brief))) target = "PC용 업무 설명"; } catch { /* not a delivery manifest */ }
  }
  const binaries = [];
  const declarations = [];
  for (const path of paths) {
    if (path.endsWith(".app")) target ||= "데스크톱 앱";
    target ||= fileSignal(path);
    if (artifact.test(path) || embedded.test(path)) binaries.push(path);
    if (!metadata.test(basename(path))) continue;
    try {
      const text = readText(path);
      target ||= signal(path, text);
      declarations.push([path, text]);
    } catch { issues.push([path, "선언 파일 확인 불가"]); }
  }
  if (!target) return null;
  if (identifyOnly) return {target};
  for (const [path, text] of declarations) {
    const issue = dependencyViolation(path, text);
    if (issue) issues.push([path, issue]);
  }
  for (const path of paths) {
    if (!source.test(path)) continue;
    try {
      const issue = sourceViolation(root, path, readText(path));
      if (issue) issues.push([path, issue]);
    } catch { issues.push([path, "소스 확인 불가 또는 4 MiB 초과"]); }
  }
  const deferred = sourceOnly ? binaries.filter(path => artifact.test(path)) : [];
  const opaque = binaries.filter(path => !deferred.includes(path));
  if (opaque.length) issues.push([opaque[0], "완성 파일의 내부 구성은 소스 검사로 확인할 수 없습니다. 소스와 분리해 별도 반입 검토가 필요합니다"]);
  const failures = issues.slice(0, 20).map(([path, reason]) => "PC 배포 정책 · " + reason + " · " + relative(root,path));
  return { target, failures, advisory: "배포형 프로그램(" + target + ") · " + PC_RULE,
    ...(deferred.length ? { pending_artifacts: deferred.map(path => relative(root,path)) } : {}) };
}

// PreToolUse is an early warning for supported events only. Full checks are
// repeated on disk at build/verify. Never execute a packaging command here.
export function pcHookFailure(project, input, file, command) {
  if (!project) return null;
  const lock = JSON.parse(readText(join(project, ".vibecode-harness", "harness.lock.json")));
  if (command) {
    if (!toolCommand.test(command) && !/\bgg(?:\.mjs)?\s+package\s+(?:add|baseline)\b/i.test(command)) return null;
    const report = pcPolicy(project, lock, { command });
    if (report && (report.failures.length || /\bpackage\s+(?:add|baseline)\b/i.test(command))) return PC_RULE;
    return null;
  }
  if (!file || (!embedded.test(file) && !source.test(file) && !metadata.test(basename(file)) && !fileSignal(file))) return null;
  if (artifact.test(file)) return PC_RULE;
  if (embedded.test(file)) return lock.delivery_target === "pc" || pcPolicy(project, lock, {identifyOnly:true}) ? PC_RULE : null;
  let text = input.content;
  if (typeof text !== "string") {
    const edits = input.edits || [input];
    if (!edits.some(e => typeof e.new_string === "string")) return null;
    try { text = readText(file); } catch { return "기존 파일을 확인할 수 없습니다. " + PC_RULE; }
    for (const edit of edits) {
      if (typeof edit.new_string !== "string") continue;
      text = edit.old_string && text.includes(edit.old_string)
        ? text.replaceAll(edit.old_string, () => edit.new_string) : text + "\n" + edit.new_string;
    }
  }
  const issue = source.test(file) ? sourceViolation(project, file, text) : dependencyViolation(file, text);
  const newTarget = fileSignal(file) || signal(file, text);
  if (!issue && !newTarget) return null;
  if (issue && (newTarget || lock.delivery_target === "pc" || pcPolicy(project, lock, {identifyOnly:true}))) return PC_RULE;
  // A new manifest can turn an ordinary project into a PC project.
  if (newTarget && !issue && lock.delivery_target !== "pc" && !pcPolicy(project, lock, {identifyOnly:true}) &&
      pcPolicy(project, {delivery_target:"pc"}).failures.length) return PC_RULE;
  return null;
}
