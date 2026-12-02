import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readAppSource } from "./app-source.test-helper.ts";

const app = readAppSource();
const styles = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
const catalog = JSON.parse(readFileSync(new URL("../../../crates/codex-plus-core/assets/enhancement-settings.json", import.meta.url), "utf8")) as {
  groups: Array<{ id: string; title: string }>;
  items: Array<{ key: string; group: string }>;
};

test("Codex 用量挂件不再属于增强页", () => {
  // 原「Codex 用量挂件」（含余额配置）已移出增强页，改为独立的「Agent 桌宠」页。
  const pet = catalog.groups.find((group) => group.title === "桌宠与活动");
  assert.ok(pet);
  const petKeys = catalog.items.filter((item) => item.group === pet.id).map((item) => item.key);
  assert.ok(petKeys.includes("codexAppActivityOverlayRight"));
  assert.ok(!petKeys.includes("codexAppWhaleWidgetEnabled"), "Codex 用量挂件不再属于增强页");
  const start = app.indexOf("function EnhanceScreen(");
  assert.ok(start >= 0);
  const enhance = app.slice(start, app.indexOf("\n}\n", start));
  assert.doesNotMatch(enhance, /Codex 用量挂件|WhaleBalanceSettingsFields/);
});

test("enhancement controls scroll with the page so feature headings stay visible", () => {
  assert.doesNotMatch(ruleBody(".enhance-page-controls"), /position:\s*(sticky|fixed)/);
});

function ruleBody(selector: string) {
  const pattern = selector
    .split(/\s+/)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("\\s+");
  const match = styles.match(new RegExp(`^${pattern}\\s*\\{([^}]*)\\}`, "m"));
  assert.ok(match, `missing top-level rule ${selector}`);
  return match[1];
}
