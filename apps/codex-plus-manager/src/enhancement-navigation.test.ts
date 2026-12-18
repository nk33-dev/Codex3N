import assert from "node:assert/strict";
import { test } from "node:test";
import { managerNavigationDestination } from "./enhancement-navigation.ts";

test("existing settings links open their complete enhancement configuration", () => {
  for (const section of ["stepwise", "dictation"] as const) {
    const intent = { page: "settings", section } as const;
    assert.deepEqual(managerNavigationDestination(intent), { route: "enhance", section });
    assert.deepEqual(intent, { page: "settings", section });
  }
  // Web 搜索设置在本地服务页。
  const webSearch = { page: "settings", section: "webSearch" } as const;
  assert.deepEqual(managerNavigationDestination(webSearch), { route: "gateway", section: null });
  assert.deepEqual(webSearch, { page: "settings", section: "webSearch" });
});

test("enhancement links preserve the requested section", () => {
  assert.deepEqual(managerNavigationDestination({ page: "enhance" }), { route: "enhance", section: null });
  for (const section of ["stepwise", "dictation"] as const) {
    assert.deepEqual(managerNavigationDestination({ page: "enhance", section }), { route: "enhance", section });
  }
  assert.deepEqual(managerNavigationDestination({ page: "enhance", section: "webSearch" }), { route: "gateway", section: null });
});

test("ordinary manager settings links still open settings", () => {
  assert.deepEqual(managerNavigationDestination({ page: "settings" }), { route: "settings", section: null });
});

test("pending provider recovery opens session maintenance", () => {
  assert.deepEqual(managerNavigationDestination({ page: "sessions" }), { route: "sessions", section: null });
});

test("侧栏发布只把目标包交给拓展页的确认框", () => {
  assert.deepEqual(managerNavigationDestination({ page: "userScripts", section: "publish:my-notes" }), { route: "userScripts", section: null, publishId: "my-notes" });
  assert.deepEqual(managerNavigationDestination({ page: "userScripts" }), { route: "userScripts", section: null });
});

test("plugin market navigation opens its own page", () => {
  assert.deepEqual(managerNavigationDestination({ page: "pluginMarket" }), { route: "pluginMarket", section: null });
  assert.deepEqual(managerNavigationDestination({ page: "pluginMarket", section: "dictation" }), { route: "pluginMarket", section: null });
});

test("Codex 里的微信连接页跳到管理器的微信页", () => {
  assert.deepEqual(managerNavigationDestination({ page: "weixin" }), { route: "weixin", section: null });
  assert.deepEqual(managerNavigationDestination({ page: "weixin", section: "dictation" }), { route: "weixin", section: null });
});
