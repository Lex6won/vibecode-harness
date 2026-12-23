import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const fields = [
  ["brief", "업무 목적", "어떤 일을 끝내고 싶으세요?"],
  ["input", "입력", "어떤 자료를 넣나요?"],
  ["output", "출력", "어떤 결과를 보거나 내려받나요?"],
  ["criteria", "완료 기준", "어떤 예시에서 어떤 결과가 나오면 맞나요?"],
  ["security", "보안 조건", "민감한 자료, 저장, 공유 또는 외부 전송이 필요한가요?"]
];

const examples = {
  compare: {
    name: "목록 대조", pattern: /대조|비교|미제출|중복|누락/,
    input: "대상 가·나·다팀 / 제출 가·가·나팀", action: "중복을 빼고 대조",
    output: "미제출 1곳 · 다팀", exception: "대상에 없는 팀은 별도 확인 목록에 표시"
  },
  convert: {
    name: "파일 변환", pattern: /변환|정제|정리|병합/,
    input: "분류, 수량 · 자료 2행과 빈 행 1개", action: "빈 행을 제외하고 변환",
    output: "변환 2행 · 제외 1행", exception: "필수 열이 없으면 열 이름과 수정 방법 안내"
  },
  review: {
    name: "검토·승인", pattern: /검토|심사|승인|결재|반려/,
    input: "가상 신청 3건 · 검토 완료 1건", action: "검토 대기 목록 보기",
    output: "대기 2건 · 완료 1건", exception: "열람 권한이 없으면 상세 내용 숨김"
  },
  summary: {
    name: "현황 집계", pattern: /집계|통계|현황|보고서|합계/,
    input: "가팀 3건 · 나팀 2건", action: "팀별로 집계",
    output: "합계 5건 · 2개 팀", exception: "빈 목록에는 집계할 자료가 없음을 표시"
  },
  general: {
    name: "업무 처리", pattern: /.*/,
    input: "합성 항목 가·나", action: "입력 확인",
    output: "확인 대상 2건", exception: "입력이 없으면 필요한 자료 안내"
  }
};

function checkText(value, sensitive, free = false) {
  if (typeof value !== "string" || !value.trim() || value.length > (free ? 8000 : 500) ||
      (free ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u : /[\u0000-\u001f\u007f]/u).test(value)) {
    throw new Error(free ? "업무 설명은 1~8000자로 작성하세요." : "각 항목은 한 줄로 1~500자까지 작성하세요.");
  }
  if (sensitive(value).length) throw new Error("개인정보 또는 비밀값이 의심됩니다. 합성 예시와 자료 범주만 적으세요.");
  return value;
}

// Quote free text verbatim. Lines resembling fields in the description are not answers.
export function newBrief(options, sensitive) {
  const description = checkText(options.brief, sensitive, true);
  const lines = ["# 업무 기능 요약", "", ...description.split(/\r?\n/).map(line => "> " + line), ""];
  for (const [key, label] of fields.slice(1)) {
    if (options[key] !== undefined) lines.push("- " + label + ": " + checkText(options[key], sensitive));
  }
  return lines.join("\n") + "\n";
}

const uncertain = /미정|미확인|미입력|잘\s*모르|모르겠|모름|확인\s*필요|결정\s*전|\b(?:TBD|TODO|unknown|unsure)\b|^(?:\?|-)$/i;

export function requirements(text) {
  const lines = text.split(/\r?\n/);
  const values = {};
  const missing = [], unresolved = [];
  let question = null;
  const quoted = lines.filter(line => line.startsWith("> ")).map(line => line.slice(2)).join("\n");
  for (const [key, label, prompt] of fields) {
    const prefix = "- " + label + ":";
    const rows = lines.filter(line => line.startsWith(prefix));
    let value = rows.length === 1 ? rows[0].slice(prefix.length).trim() : "";
    if (key === "brief" && !rows.length) {
      // Original v1 used an unlabelled first paragraph. Plain VS Code notes also work.
      const body = lines[0]?.includes("업무 기능 요약") ? lines.slice(2) : lines;
      value = quoted || body.join("\n").split(/\n(?:## |-[^:]*:)/)[0].trim();
    }
    if (value) values[key] = value;
    if (rows.length > 1 || uncertain.test(value)) {
      unresolved.push(label);
      continue; // Do not repeat a question that the user could not answer.
    }
    if (!value) {
      missing.push(label);
      if (key === "brief" || rows.length) question ??= prompt;
    }
  }
  // This is a note, not a completeness or risk assessment. Never fill missing facts by keyword.
  if (!question && !values.input && /^(?:업무|도구|자동화|현황|정리|변환|대조|집계|보고서)(?: 만들기)?$/.test(values.brief?.trim())) {
    question = fields[1][2];
  }
  if (unresolved.length) question = null;
  return { values, report: {
    status: unresolved.length ? "uncertain" : question ? "needs_input" : missing.length ? "free_text" : "recorded",
    missing, unresolved, next_question: question
  } };
}

function html(value) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function prototype(values, example, decision) {
  const cards = [
    ["입력 예시", example.input], ["처리", example.action], ["기대 결과", example.output],
    ["예외 처리", example.exception]
  ];
  if (decision.admin === "yes") cards.push(["관리 화면", "담당 범위의 처리 현황과 오류 이력 확인"]);
  return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${example.name} 시안</title>
<style>
body{margin:0;background:#f2f5f7;color:#183039;font:16px/1.65 system-ui,sans-serif}
main{max-width:52rem;margin:3rem auto;padding:0 1.2rem;overflow-wrap:anywhere}
small{color:#08604e;font-weight:700}h1{font-size:1.65rem;line-height:1.4}
section{background:white;border:1px solid #d7e2e2;border-radius:12px;padding:1.4rem;margin:1rem 0}
dl{margin:0}dt{font-weight:700;color:#285258}dd{margin:.2rem 0 1rem}dd:last-child{margin-bottom:0}
strong{font-size:1.35rem;color:#075744}h2{font-size:1.1rem;margin-top:0}
</style></head>
<body><main><small>합성 예시 · ${example.name} · 정적 시안</small>
<h1>${html(values.brief || example.name)}</h1>
<section><h2>업무 흐름 예시</h2><dl>
${cards.map(([key, value]) => `<dt>${key}</dt><dd>${key === "기대 결과" ? "<strong>" + value + "</strong>" : value}</dd>`).join("\n")}
</dl></section>
<section><h2>담당자가 확인할 내용</h2><dl>
${fields.slice(1).map(([key, label]) => `<dt>${label}</dt><dd>${html(values[key] || "확인 필요")}</dd>`).join("\n")}
</dl></section><p>예시의 처리 방식과 결과가 업무 기준에 맞는지 확인하세요. 입력과 저장은 시안에서 실행되지 않습니다.</p>
</main></body></html>\n`;
}

function digest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function info(path) {
  const entry = await lstat(path).catch(error => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (entry?.isSymbolicLink()) throw new Error("업무 기록에는 링크를 사용할 수 없습니다.");
  return entry;
}

async function readOptional(path) {
  const entry = await info(path);
  if (!entry) return null;
  if (!entry.isFile() || entry.nlink > 1) throw new Error("업무 기록 파일 형식을 확인하세요.");
  return readFile(path, "utf8");
}

async function createOnce(path, content) {
  if (await info(path)) return false;
  await writeFile(path, content, { flag: "wx" });
  return true;
}

// Keep the previous version when an explicit decision replaces it.
async function saveRecord(path, value, previous) {
  const content = JSON.stringify(value, null, 2) + "\n";
  if (previous === null) return writeFile(path, content, { flag: "wx" });
  if (previous === content) return;
  const temporary = path + "." + randomUUID() + ".tmp";
  await writeFile(temporary, content, { flag: "wx" });
  try {
    if (await readOptional(path) !== previous) throw new Error("기록이 변경됐습니다. 다시 확인하세요.");
    await writeFile(path + "." + randomUUID() + ".bak", previous, { flag: "wx" });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function startBrief(project, options, sensitive) {
  const dir = join(project, "evidence");
  await info(dir);
  const path = join(dir, "feature-brief.md");
  const existing = await readOptional(path);
  if (options.check && existing === null) throw new Error("먼저 gg start --brief 로 업무 목적을 적으세요.");
  if (existing !== null && !options.check) throw new Error("이미 feature-brief.md가 있습니다. VS Code에서 수정 후 gg start --check로 확인하세요.");
  if (options.check !== undefined && (options.check !== true || fields.some(([key]) => options[key] !== undefined))) {
    throw new Error("--check는 읽기 전용입니다. 업무 설명은 VS Code에서 기존 파일을 수정하세요.");
  }
  const text = existing ?? newBrief(options, sensitive);
  if (sensitive(text).length) throw new Error("개인정보 또는 비밀값이 의심됩니다. 합성 자료로 수정하세요.");
  if (existing === null) {
    await mkdir(dir, { recursive: true });
    await writeFile(path, text, { flag: "wx" });
  }
  const { report } = requirements(text);
  return { status: existing === null ? "created" : "checked", artifact: path, requirements: report,
    next: report.next_question || (report.unresolved.length
      ? "미확인은 그대로 두고 공개·합성 자료로만 예시를 준비하세요. 필요한 사항은 담당자에게 확인하세요."
      : "결과가 분명하면 합성 예시로 시험하세요. 화면이 필요하면 gg design, 입출력 예시는 gg design --no-ui를 사용하세요.") };
}

function artifactName(decision) {
  return decision.visual_interface === "no_visual_interface" ? "input-output.md" : "screen-prototype.html";
}

function decisionDigest(decision) {
  return digest(JSON.stringify([decision.visual_interface, decision.type, decision.database, decision.admin, decision.external_api]));
}

function validChoices(decision) {
  return Object.hasOwn(examples, decision.type) &&
    ["database", "admin", "external_api"].every(key => ["yes", "no", "undecided"].includes(decision[key]));
}

function reviewKind(decision) {
  return decision.visual_interface === "no_visual_interface" ? "cli_io_example" : "html_prototype";
}

function matchesPreview(snapshot, decision, brief, content) {
  return snapshot?.brief_sha256 === digest(brief) &&
    snapshot.decision_sha256 === decisionDigest(decision) && snapshot.artifact_sha256 === digest(content);
}

function reviewState(receipt, decision, brief, content, projectId) {
  if (!receipt) return "unconfirmed";
  if (receipt.project_id && receipt.project_id !== projectId) return "invalid";
  // Older receipts have neither a complete binding nor an explicit local confirmation.
  if (receipt.schema_version === 1 && receipt.prototype) return "legacy";
  if (receipt.schema_version === "1.0") return "legacy";
  if (receipt.schema_version !== "1.1" || receipt.project_id !== projectId ||
      !Number.isFinite(Date.parse(receipt.reviewed_at)) ||
      !Array.isArray(receipt.open_questions) || !Array.isArray(receipt.reviewed_screens) ||
      (receipt.outcome === "confirmed" && receipt.open_questions.length > 0) ||
      (receipt.outcome === "changes_requested" && !receipt.decision_summary?.trim()) ||
      !receipt.decisions || !validChoices(receipt.decisions) ||
      !["confirmed", "changes_requested"].includes(receipt.outcome)) return "invalid";
  if (receipt.review_kind !== reviewKind(decision) ||
      receipt.artifact?.relative_path !== "evidence/design/" + artifactName(decision) ||
      !matchesPreview({ ...receipt, artifact_sha256: receipt.artifact.sha256 }, decision, brief, content) ||
      !matchesPreview(decision.preview, decision, brief, content) ||
      decisionDigest(receipt.decisions) !== decisionDigest(decision) ||
      JSON.stringify(receipt.reviewed_screens) !== JSON.stringify(
        receipt.outcome === "confirmed" && reviewKind(decision) === "html_prototype" ? [artifactName(decision)] : []
      )) return "stale";
  return receipt.outcome;
}

export async function planningStatus(project, lock) {
  const root = join(project, "evidence");
  const dir = join(root, "design");
  try {
    await info(root);
    await info(dir);
    const brief = await readOptional(join(root, "feature-brief.md"));
    const report = requirements(brief ?? "").report;
    const raw = await readOptional(join(dir, "design-decision.json"));
    const decision = raw && JSON.parse(raw);
    const state = { requirements: report, review: "unconfirmed", has_brief: Boolean(brief), has_decision: Boolean(decision) };
    if (!decision) return state;
    if (decision.project_id !== lock.project_id || !["html_prototype", "no_visual_interface"].includes(decision.visual_interface)) {
      return { ...state, has_decision: false, review: "invalid" };
    }
    const content = await readOptional(join(dir, artifactName(decision)));
    const review = await readOptional(join(dir, "visual-review-receipt.json"));
    state.no_ui = decision.visual_interface === "no_visual_interface";
    state.undecided = ["database", "admin", "external_api"].filter(key => !["yes", "no"].includes(decision[key]));
    const receipt = review && JSON.parse(review);
    state.pending_changes = receipt?.outcome === "changes_requested";
    state.review = !content?.trim() || !brief ? "missing_artifact" : reviewState(receipt, decision, brief, content, lock.project_id);
    if (state.review === "confirmed" && (report.unresolved.length || report.next_question)) state.review = "stale";
    if (state.review === "unconfirmed" && content && brief && decision.preview &&
        !matchesPreview(decision.preview, decision, brief, content)) state.review = "stale";
    return state;
  } catch {
    return { review: "invalid", requirements: { status: "unknown" } };
  }
}

export async function prepareDesign(project, lock, options, sensitive, yesNo) {
  const root = join(project, "evidence");
  const dir = join(root, "design");
  await info(root);
  await info(dir);
  const brief = await readOptional(join(root, "feature-brief.md"));
  if (!brief?.trim()) throw new Error("먼저 gg start로 업무 설명을 기록하세요.");
  if (sensitive(brief).length) throw new Error("업무 설명에 개인정보 또는 비밀값이 의심됩니다.");
  const { values, report } = requirements(brief);
  const decisionPath = join(dir, "design-decision.json");
  const raw = await readOptional(decisionPath);
  const previous = raw === null ? {} : JSON.parse(raw);
  if (!previous || Array.isArray(previous) || typeof previous !== "object" || (previous.project_id && previous.project_id !== lock.project_id)) {
    throw new Error("기존 설계 기록의 프로젝트와 형식을 확인하세요.");
  }
  if (options.confirm !== undefined && options.confirm !== true) throw new Error("--confirm은 값 없이 사용하세요.");
  if (options.confirm && options["request-changes"] !== undefined) throw new Error("확인과 수정 요청 중 하나를 선택하세요.");
  const note = options["request-changes"] === undefined ? null : checkText(options["request-changes"], sensitive);
  const type = options.type ?? previous.type ?? Object.keys(examples).find(key => examples[key].pattern.test(values.brief || ""));
  if (!Object.hasOwn(examples, type)) throw new Error("--type은 compare, convert, review, summary, general 중에서 선택하세요.");
  const example = examples[type];
  const choice = (key, option) => options[option] === undefined ? previous[key] ?? "undecided" : yesNo(options, option);
  if (["no-ui", "ui"].some(key => options[key] !== undefined && options[key] !== true) || (options.ui && options["no-ui"])) {
    throw new Error("화면 여부는 --ui 또는 --no-ui 중 하나로 선택하세요.");
  }
  const noUi = options["no-ui"] || (!options.ui && (previous.visual_interface === "no_visual_interface" ||
    (!previous.visual_interface && /화면\s*없|(?:^|\s)CLI\b/i.test(values.brief || ""))));
  const decision = {
    ...previous, schema_version: 1, project_id: lock.project_id, created_at: previous.created_at ?? new Date().toISOString(),
    type, database: choice("database", "database"), admin: choice("admin", "admin"), external_api: choice("external_api", "external-api"),
    visual_interface: noUi ? "no_visual_interface" : "html_prototype"
  };
  if (!validChoices(decision)) throw new Error("설계 선택값을 확인하세요. 기존 기록을 유지했습니다.");
  const target = join(dir, artifactName(decision));
  const reviewPath = join(dir, "visual-review-receipt.json");
  const current = await readOptional(target);
  const oldReview = await readOptional(reviewPath);
  const old = oldReview === null ? null : JSON.parse(oldReview);
  if (oldReview !== null && (!old || typeof old !== "object" || Array.isArray(old) || ![1, "1.0", "1.1"].includes(old.schema_version) ||
      (old.project_id && old.project_id !== lock.project_id))) {
    throw new Error("기존 확인 기록을 보존했습니다. 프로젝트와 형식을 확인하세요.");
  }
  const recording = options.confirm || note;
  if (recording && current && sensitive(current).length) throw new Error("시안에서 개인정보 또는 비밀값을 제거하세요.");
  if (current !== null && !current.trim()) throw new Error("빈 시안입니다. 내용을 작성한 뒤 확인하세요.");
  if (!note && current && previous.type && previous.type !== type && decision.visual_interface === previous.visual_interface) {
    throw new Error("기존 시안을 보존했습니다. 유형 변경 전 시안을 별도 이름으로 보관하세요.");
  }
  const artifacts = { decision: decisionPath, visual_review: reviewPath };
  await mkdir(dir, { recursive: true });
  if (noUi) {
    artifacts.scenario = target;
    await createOnce(target, ["# 업무 입출력 예시", "", "합성 입력 예시 — " + example.input, "기대 결과 예시 — " + example.output,
      "오류 처리 예시 — " + example.exception, "", ...fields.filter(([key]) => values[key]).map(([key, label]) => "- " + label + ": " + values[key]), ""].join("\n"));
  } else {
    artifacts.screen_map = join(dir, "screen-map.md");
    artifacts.function_spec = join(dir, "screen-function-spec.md");
    artifacts.data_admin_decision = join(dir, "data-and-admin-decision.md");
    artifacts.prototype = target;
    await createOnce(artifacts.screen_map, "# 화면 목록\n\n- 입력\n- " + example.name + "\n- 결과 확인\n" + (decision.admin === "yes" ? "- 관리자 현황\n" : ""));
    await createOnce(artifacts.function_spec, "# 화면 기능 명세\n\n" + [values.brief || example.name, example.input, example.action, example.output, example.exception]
      .map((text, i) => "- " + ["목적", "입력 예시", "처리", "결과 예시", "예외"][i] + ": " + text).join("\n") + "\n");
    await createOnce(artifacts.data_admin_decision, "# 데이터·관리자 판단\n\n저장·공유·관리자 권한·외부 전송이 새로 필요하면 영향부터 확인합니다.\n");
    await createOnce(target, prototype(values, example, decision));
  }
  const content = current ?? await readOptional(target);
  const snapshot = { brief_sha256: digest(brief), decision_sha256: decisionDigest(decision), artifact_sha256: digest(content) };
  // Preserve the original association of a retained artifact. Merely running design
  // again must not rebind an old example to a different request or set of choices.
  const unchangedArtifact = previous.preview?.artifact_sha256 === snapshot.artifact_sha256;
  const outdated = unchangedArtifact && !matchesPreview(previous.preview, decision, brief, content);
  if (!outdated) decision.preview = snapshot;
  const result = { status: "design_artifacts_ready", type, requirements: report, artifacts, ...(noUi ? { scenario: target } : {}),
    next: noUi ? "합성 입력과 기대 결과로 업무 시험을 작성하세요. 별도 확인 기록은 선택입니다."
      : "시안을 열어 실제로 확인한 경우에만 gg design --confirm으로 기록하세요." };
  let reason;
  if (outdated) reason = "기존 예시를 보존했습니다. 바뀐 업무·설계에 맞게 예시를 수정하세요.";
  else if (!current || !previous.visual_interface || decisionDigest(previous) !== decisionDigest(decision)) {
    reason = "먼저 생성된 예시와 설계 조건을 확인하세요.";
  } else if (old?.outcome === "changes_requested" && old.artifact?.sha256 === snapshot.artifact_sha256) {
    reason = "수정 요청이 남아 있습니다. 예시에 반영한 뒤 확인하세요.";
  } else if (report.unresolved.length || report.next_question) {
    reason = "미확인 내용을 보존했습니다. 확인할 수 있는 범위를 먼저 정리하세요.";
  }
  await saveRecord(decisionPath, decision, raw);
  if (outdated) result.next = reason;
  else if (!recording && report.next_question) result.next = report.next_question;
  else if (!recording && report.unresolved.length) result.next = "미확인 사항은 담당자에게 문의하세요. 공개·합성 예시로만 진행하세요.";
  else if (!recording && old?.outcome === "changes_requested") result.next = "남겨 둔 수정 의견을 검토하세요.";
  if (!recording && !outdated && reviewState(old, decision, brief, content, lock.project_id) === "confirmed") {
    result.next = "이미 확인한 업무 예시입니다. 변경이 없다면 다시 확인할 필요가 없습니다.";
  }
  if (options.confirm && reason) {
    result.status = "confirmation_not_recorded";
    result.next = "확인 기록을 만들지 않았습니다. " + reason;
  } else if (note || options.confirm) {
    const outcome = note ? "changes_requested" : "confirmed";
    const receipt = {
      schema_version: "1.1", project_id: lock.project_id, reviewed_at: new Date().toISOString(),
      review_kind: reviewKind(decision), outcome,
      reviewed_screens: !note && !noUi ? [artifactName(decision)] : [],
      decisions: Object.fromEntries(["visual_interface", "type", "database", "admin", "external_api"].map(key => [key, decision[key]])),
      open_questions: [...report.unresolved, ...(report.next_question ? [report.next_question] : [])],
      artifact: { relative_path: "evidence/design/" + artifactName(decision), sha256: snapshot.artifact_sha256 },
      brief_sha256: snapshot.brief_sha256, decision_sha256: snapshot.decision_sha256,
      ...(note ? { decision_summary: note } : {})
    };
    if (note || reviewState(old, decision, brief, content, lock.project_id) !== "confirmed") {
      await saveRecord(reviewPath, receipt, oldReview);
    }
    result.status = note ? "changes_requested" : "design_confirmed";
    result.next = note ? "수정 의견을 기록했습니다. 예시에 반영하세요." : "업무 예시 확인만 기록했습니다. 업무 시험과 보안 점검은 별도로 진행하세요.";
  }
  result.planning = await planningStatus(project, lock);
  return result;
}
