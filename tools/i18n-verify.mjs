// Verifies the dictionaries cover the keys actually referenced by t("…") /
// tf("…") calls in the frontend source:
//   - English (src/i18n-en.ts): exact match — no missing keys, no stale extras.
//   - Traditional Chinese (src/i18n-zh-tw.ts): subset — every referenced key
//     must convert (the generator unions EN dictionary keys with call sites,
//     so extras beyond the scanned set are expected and not stale).
// Scanning real call sites (rather than trusting tools/i18n-keys.json) means
// hand-added wrapped strings are validated too, not just the codemod's output.
//
// Run after editing the dictionary, adding a t()/tf() call, or re-running the
// codemod / TW generator:
//   node tools/i18n-verify.mjs

import { createRequire } from "node:module";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { TOUR_STEPS } from "../apps/codex-plus-manager/src/onboarding-model.ts";
import { readRecordEntries } from "./i18n-scan.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const appRoot = path.join(repoRoot, "apps", "codex-plus-manager");
const require = createRequire(path.join(appRoot, "package.json"));
const ts = require("typescript");

const SRC_FILES = readdirSync(path.join(appRoot, "src"), { recursive: true })
  .filter((name) => /\.tsx?$/.test(name) && !/\.test(?:[.-]|$)|\.d\.ts$/.test(name))
  .map((name) => "src/" + name.split(path.sep).join("/"))
  .filter((name) => !name.endsWith("/i18n-en.ts") && !name.endsWith("/i18n-zh-tw.ts"));

// ── Collect the keys referenced by t()/tf() across the source. ──────────────
const usedPlain = new Set();
const usedTemplate = new Set();
const sourceLabels = new Set();

function scanFile(relPath) {
  const abs = path.join(appRoot, relPath);
  const text = readFileSync(abs, "utf8");
  const sf = ts.createSourceFile(abs, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

  const visit = (node) => {
    if (ts.isStringLiteralLike(node) && /\p{Script=Han}/u.test(node.text)) sourceLabels.add(node.text);
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const fn = node.expression.text;
      const arg = node.arguments[0];
      const literal =
        arg && (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) ? arg.text : null;
      if (literal !== null) {
        // tr 是 vlm-test-translation.ts 注入的翻译回调：1 参->plain，2 参->template。
        const probeHint = relPath === "src/provider-test.ts" && fn === "hint";
        if (fn === "t" || ((fn === "tr" || probeHint) && node.arguments.length === 1)) usedPlain.add(literal);
        else if (fn === "tf" || ((fn === "tr" || probeHint) && node.arguments.length >= 2)) usedTemplate.add(literal);
      }
      if (arg && ts.isConditionalExpression(arg) && (fn === "t" || fn === "tf")) {
        const collect = (value) => {
          if (ts.isStringLiteralLike(value)) (fn === "t" ? usedPlain : usedTemplate).add(value.text);
          else if (ts.isConditionalExpression(value)) { collect(value.whenTrue); collect(value.whenFalse); }
        };
        collect(arg);
      }
    }
    if (relPath === "src/AgentFocusDialog.tsx" && ts.isPropertyAssignment(node)
      && ["name", "hint"].includes(node.name.getText(sf)) && ts.isStringLiteralLike(node.initializer)) {
      usedPlain.add(node.initializer.text);
    }
    if (relPath === "src/provider-meta-sync-model.ts" && ts.isFunctionDeclaration(node)
      && ["currentSourceLabel", "ignoredReasonLabel"].includes(node.name?.text)) {
      const collect = (child) => {
        if (ts.isStringLiteralLike(child) && /\p{Script=Han}/u.test(child.text)) usedPlain.add(child.text);
        ts.forEachChild(child, collect);
      };
      collect(node);
    }
    if (relPath === "src/config-doctor-model.ts" && ts.isStringLiteralLike(node)
      && /\p{Script=Han}/u.test(node.text)) {
      (/\{\d+\}/.test(node.text) ? usedTemplate : usedPlain).add(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

for (const f of SRC_FILES) scanFile(f);
for (const step of TOUR_STEPS) {
  usedPlain.add(step.title);
  usedPlain.add(step.body);
}

// 增强设置项清单的文案在管理器里以 t(item.title) 这类动态参数翻译，扫描调用点看不到，
// 这里按 src/enhancement-catalog.ts 的 enhancementCatalogStrings() 同样的字段补进来。
const catalog = JSON.parse(
  readFileSync(path.join(repoRoot, "crates", "codex-plus-core", "assets", "enhancement-settings.json"), "utf8"),
);
for (const group of catalog.groups) {
  usedPlain.add(group.title);
  if (group.description) usedPlain.add(group.description);
}
for (const item of catalog.items) {
  usedPlain.add(item.title);
  usedPlain.add(item.description);
  if (item.descriptionWhenEnhancementsOn) usedPlain.add(item.descriptionWhenEnhancementsOn);
  for (const option of item.options ?? []) usedPlain.add(option.label);
}
for (const builtin of catalog.builtins ?? []) {
  usedPlain.add(builtin.title);
  usedPlain.add(builtin.description);
}
for (const setting of catalog.dataSettings ?? []) {
  usedPlain.add(setting.title);
  usedPlain.add(setting.description);
}

// ── Read the dictionary keys out of i18n-en.ts. ─────────────────────────────
const dictSource = readFileSync(path.join(appRoot, "src", "i18n-en.ts"), "utf8");

function recordKeys(varName) {
  return new Set(readRecordEntries(dictSource, varName).map(([key]) => key));
}

let ok = true;

function check(label, usedSet, dictSet) {
  const missing = [...usedSet].filter((k) => !dictSet.has(k));
  // 有些页面在 t(value) 处才翻译列表、状态映射和预设的实际文案。
  const extra = [...dictSet].filter((k) => !usedSet.has(k) && !sourceLabels.has(k));
  console.log(`${label}: ${usedSet.size} referenced, ${dictSet.size} translated`);
  if (missing.length) {
    ok = false;
    console.log(`  MISSING from dictionary (${missing.length}):`);
    for (const k of missing) console.log(`    ${JSON.stringify(k)}`);
  }
  if (extra.length) {
    ok = false;
    console.log(`  STALE in dictionary (${extra.length}):`);
    for (const k of extra) console.log(`    ${JSON.stringify(k)}`);
  }
}

check("plain", usedPlain, recordKeys("EN_PLAIN"));
check("template", usedTemplate, recordKeys("EN_TEMPLATE"));

// ── Traditional Chinese coverage (subset check). ────────────────────────────
const twSource = readFileSync(path.join(appRoot, "src", "i18n-zh-tw.ts"), "utf8");
const twPlain = new Set(readRecordEntries(twSource, "TW_PLAIN").map(([key]) => key));
const twTemplate = new Set(readRecordEntries(twSource, "TW_TEMPLATE").map(([key]) => key));

function checkCovered(label, usedSet, dictSet) {
  const missing = [...usedSet].filter((k) => !dictSet.has(k));
  console.log(`${label}: ${usedSet.size} referenced, ${dictSet.size} translated`);
  if (missing.length) {
    ok = false;
    console.log(`  MISSING from dictionary (${missing.length}):`);
    for (const k of missing) console.log(`    ${JSON.stringify(k)}`);
  }
}

checkCovered("plain (zh-TW)", usedPlain, twPlain);
checkCovered("template (zh-TW)", usedTemplate, twTemplate);

if (!ok) {
  console.error("\nDictionary does not match t()/tf() usage in source.");
  process.exit(1);
}
console.log("\nDictionary matches every t()/tf() call site exactly.");
