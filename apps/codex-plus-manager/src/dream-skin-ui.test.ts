import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../../../assets/inject/renderer-inject/96-dream-skin-page.js", import.meta.url), "utf8");
const file = ts.createSourceFile("96-dream-skin-page.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
const functions = ["codexPlusSkinLocalCards", "codexPlusSkinSafePreviewUrl", "codexPlusSkinWallpaperAdjust", "codexPlusSkinPreviewAdjustStyle", "codexPlusSkinThemeSwatch", "codexPlusSkinRemoteThumb", "codexPlusSkinThumbnailStatus", "codexPlusSkinButton"].map((name) => {
  const node = file.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === name);
  assert.ok(node, name);
  return node.getText(file);
});
const runtime = new Function("codexPlusSkinState", "escapeHtml", `${functions.join("\n")}
  return { cards: codexPlusSkinLocalCards, thumbnail: codexPlusSkinRemoteThumb, previewStatus: codexPlusSkinThumbnailStatus };`);

test("关闭、暂停及总开关关闭时停止使用皮肤，保存的主题仍可编辑", () => {
  const themes = [{ key: "stored:test", name: "已保存主题", kind: "stored", active: true }];
  for (const [enabled, paused, enhancementsEnabled] of [[false, false, true], [true, true, true], [true, false, false], [true, false, true]]) {
    const { cards } = runtime({ data: { enabled, paused, enhancementsEnabled, themes }, previews: {} }, String);
    const markup = cards();
    const using = enabled && !paused && enhancementsEnabled;
    assert.match(markup, new RegExp(`data-active="${using}"`));
    assert.equal(markup.includes("使用中"), using);
    assert.match(markup, /data-skin-action="edit"/);
    assert.match(markup, /已保存主题/);
  }
});

test("封面加载失败时显示占位，下一张封面成功后仍可显示", () => {
  const { thumbnail, previewStatus } = runtime({}, String);
  const parentElement = { dataset: { loaded: "false" } };
  const target = { parentElement, matches: (selector: string) => selector === "img[data-skin-thumbnail]" };
  assert.match(thumbnail("https://example.test/first.jpg", "主题"), /data-loaded="false".*<span>主<\/span>.*first\.jpg/);
  previewStatus({ type: "error", target });
  assert.equal(parentElement.dataset.loaded, "false");
  assert.match(thumbnail("https://example.test/second.jpg", "主题"), /second\.jpg/);
  previewStatus({ type: "load", target });
  assert.equal(parentElement.dataset.loaded, "true");
  assert.doesNotMatch(thumbnail("", "主题"), /<img/);
});
