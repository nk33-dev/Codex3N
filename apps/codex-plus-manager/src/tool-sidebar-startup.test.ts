import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { readAppSource } from "./app-source.test-helper.ts";

it("更新请求未完成时，侧栏和本地设置照常加载并释放隐藏窗口", async () => {
  const source = readAppSource();
  const effect = source.slice(source.indexOf("    void refreshTools(true);"));
  const startup = effect.slice(0, effect.indexOf("  }, []);"));
  const events: string[] = [];
  let releaseUpdate!: () => void;
  const pendingUpdate = new Promise<void>((resolve) => { releaseUpdate = resolve; });
  const noOp = async () => {};
  const dependencies = {
    refreshTools: async () => { events.push("tools"); },
    run: async (task: () => Promise<unknown>) => await task(),
    call: async () => ({ showUpdate: false }),
    consumePendingManagerNavigation: async () => false,
    setRoute: noOp,
    checkUpdate: async () => { events.push("update"); await pendingUpdate; },
    refreshOverview: noOp,
    refreshSettings: async () => { events.push("settings"); return null; },
    setupChecking: false,
    resolveSetupAutoOpen: async () => false,
    markSetupSeen: noOp,
    setSetupOpen: noOp,
    setWizardOpen: noOp,
    setSetupChecking: noOp,
    setSettingsFocus: noOp,
    refreshEnvConflicts: noOp,
    refreshProviderSyncTargets: noOp,
    refreshPendingProviderImport: noOp,
    refreshPendingDreamSkinCommunity: noOp,
    refreshPendingExtensionInstall: noOp,
    refreshPendingResourceImport: noOp,
    releaseMainWindowWhenHidden: () => { events.push("release"); },
  };
  // 仅去掉 TS 泛型，让实际启动 effect 在受控异步依赖中运行。
  new Function(...Object.keys(dependencies), startup.replace(/call<StartupResult>/g, "call"))(
    ...Object.values(dependencies),
  );
  try {
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(events.includes("update"), "启动已发出更新请求");
    assert.ok(events.includes("tools"), "更新尚未返回，工具列表也应已加载");
    assert.ok(events.includes("settings"), "更新尚未返回，设置也应已加载");
    assert.ok(events.includes("release"), "启动流程不等更新请求");
  } finally {
    releaseUpdate();
  }
});
