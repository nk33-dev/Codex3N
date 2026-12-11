import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import ts from "typescript";
import { WINDOW_VISIBILITY_EVENT } from "./window-visibility.ts";
import { createVisibleRefresh } from "./manager-lifecycle.ts";

const source = (await readFile(new URL("./use-manager-lifecycle.ts", import.meta.url), "utf8"))
  .replace(/^import .*;\r?$/gm, "")
  .replace("export function", "function");
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

test("Codex 设置页启用接管轮询，隐藏和卸载后的微信响应不会写回", async () => {
  const app = await readFile(new URL("./App.tsx", import.meta.url), "utf8");
  assert.match(app, /autoTakeoverVisible = route === "home" \|\| route === "agentSettings"/);
  assert.match(app, /autoTakeoverPolling = autoTakeoverVisible && autoTakeoverOn/);
  assert.match(app, /if \(isCurrent\(\)\) setWeixinStatus[\s\S]*?enabled: route === "weixin"/);
  const polling = (await readFile(new URL("./use-polling.ts", import.meta.url), "utf8"))
    .replace(/^import .*;\r?$/gm, "").replace(/^export /gm, "");
  const js = ts.transpileModule(polling, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
  let dispose!: () => void;
  const usePolling = new Function("useRef", "useEffect", "isWindowVisible", "subscribeWindowVisibility", "window", js + "\nreturn usePolling;")(
    (current: unknown) => ({ current }), (effect: () => () => void) => { dispose = effect(); },
    () => doc.visibilityState === "visible",
    (notify: (visible: boolean) => void) => {
      const changed = () => notify(doc.visibilityState === "visible");
      doc.addEventListener("visibilitychange", changed);
      return () => doc.removeEventListener("visibilitychange", changed);
    },
    { setTimeout: () => 1, clearTimeout() {} },
  );
  const guards: Array<() => boolean> = [];
  const finish: Array<() => void> = [];
  usePolling((isCurrent: () => boolean) => { guards.push(isCurrent); return new Promise<void>((done) => finish.push(done)); }, 2000);
  assert.equal(guards[0](), true);
  doc.visibilityState = "hidden";
  doc.dispatchEvent(new Event("visibilitychange"));
  assert.equal(guards[0](), false);
  doc.visibilityState = "visible";
  doc.dispatchEvent(new Event("visibilitychange"));
  assert.equal(guards[0](), false);
  finish[0](); await setImmediate();
  assert.equal(guards.length, 2);
  assert.equal(guards[1](), true);
  dispose();
  assert.equal(guards[1](), false);
  finish[1]();
});

function harness(readVisible: () => Promise<boolean> = async () => true) {
  const effects: Array<() => () => void> = [];
  const events = new Map<string, (event: { payload: boolean }) => void>();
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const win = new EventTarget();
  let pendingCalls = 0;
  let visible = false;
  const useLifecycle = new Function("useEffect", "useRef", "useState", "listen", "getCurrentWindow", "createVisibleRefresh", "document", "window", "WINDOW_VISIBILITY_EVENT",
    `${compiled}\nreturn useManagerLifecycle;`,
  )(
    (effect: () => () => void) => effects.push(effect),
    (current: unknown) => ({ current }),
    () => [false, (next: boolean) => { visible = next; }],
    async (name: string, callback: (event: { payload: boolean }) => void) => {
      events.set(name, callback);
      return () => events.delete(name);
    },
    () => ({ isVisible: readVisible, isMinimized: async () => false }),
    createVisibleRefresh, doc, win, WINDOW_VISIBILITY_EVENT,
  );
  useLifecycle({
    ready: true, weixinActive: false,
    refreshPending: async () => { pendingCalls++; },
    refreshWeixin: async () => {},
    onError: (error: unknown) => assert.fail(String(error)),
  });
  const cleanups = effects.map((effect) => effect());
  return {
    events, doc, win,
    pendingCalls: () => pendingCalls,
    visible: () => visible,
    emit: (name: string, payload: boolean) => events.get(name)?.({ payload }),
    dispose: () => cleanups.forEach((cleanup) => cleanup()),
  };
}

test("隐藏事件后收到导航通知不会重启刷新，恢复显示时补读", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = harness();
  t.after(h.dispose);
  await setImmediate();
  assert.equal(h.pendingCalls(), 1);
  h.emit(WINDOW_VISIBILITY_EVENT, false);
  h.emit("manager-navigation-requested", true);
  t.mock.timers.tick(90_000);
  assert.equal(h.visible(), false);
  assert.equal(h.pendingCalls(), 1);
  h.emit(WINDOW_VISIBILITY_EVENT, true);
  await setImmediate();
  assert.equal(h.pendingCalls(), 2);
});

test("启动可见性查询的旧响应不能覆盖后到的隐藏事件", async (t) => {
  let resolve!: (visible: boolean) => void;
  const h = harness(() => new Promise<boolean>((done) => { resolve = done; }));
  t.after(h.dispose);
  await setImmediate();
  h.emit(WINDOW_VISIBILITY_EVENT, false);
  resolve(true);
  await setImmediate();
  assert.equal(h.visible(), false);
  assert.equal(h.pendingCalls(), 0);
});

test("文档隐藏暂停刷新，组件销毁后移除原生与浏览器事件", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = harness();
  await setImmediate();
  h.doc.visibilityState = "hidden";
  h.doc.dispatchEvent(new Event("visibilitychange"));
  t.mock.timers.tick(90_000);
  assert.equal(h.pendingCalls(), 1);
  h.doc.visibilityState = "visible";
  h.doc.dispatchEvent(new Event("visibilitychange"));
  await setImmediate();
  assert.equal(h.pendingCalls(), 2);
  h.dispose();
  assert.equal(h.events.size, 0);
  h.win.dispatchEvent(new Event("focus"));
  t.mock.timers.tick(90_000);
  assert.equal(h.pendingCalls(), 2);
});

test("监听注册尚未完成就销毁时也能清理监听且不发请求", async () => {
  const h = harness();
  h.dispose();
  await setImmediate();
  assert.equal(h.events.size, 0);
  assert.equal(h.pendingCalls(), 0);
});

test("多开页复用可见性队列，慢请求和销毁后的响应不继续调度", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const effects: Array<() => (() => void) | void> = [];
  let calls = 0;
  let current!: () => boolean;
  let finish!: () => void;
  const useLifecycle = new Function("useEffect", "useRef", "useState", "listen", "getCurrentWindow", "createVisibleRefresh", "document", "window", "WINDOW_VISIBILITY_EVENT",
    `${compiled}\nreturn useManagerLifecycle;`,
  )(
    (effect: () => (() => void) | void) => effects.push(effect),
    (value: unknown) => ({ current: value }),
    () => [true, () => {}],
    async () => () => {},
    () => ({ isVisible: async () => true, isMinimized: async () => false }),
    createVisibleRefresh, new EventTarget(), new EventTarget(), WINDOW_VISIBILITY_EVENT,
  );
  useLifecycle({
    ready: true, weixinActive: false, multiLaunchActive: true,
    refreshPending: async () => {},
    refreshWeixin: async () => {},
    refreshMultiLaunch: (isCurrent: () => boolean) => {
      calls++;
      current = isCurrent;
      return new Promise<void>((resolve) => { finish = resolve; });
    },
    onError: (error: unknown) => assert.fail(String(error)),
  });
  const dispose = effects[3]() as () => void;
  assert.equal(calls, 1);
  t.mock.timers.tick(12_000);
  assert.equal(calls, 1);
  assert.equal(current(), true);
  dispose();
  assert.equal(current(), false);
  finish();
  await setImmediate();
  t.mock.timers.tick(12_000);
  assert.equal(calls, 1);
});

test("自动接管复用可见性队列，慢请求和销毁后的响应不继续调度", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const effects: Array<() => (() => void) | void> = [];
  let calls = 0;
  let current!: () => boolean;
  let finish!: () => void;
  const useLifecycle = new Function("useEffect", "useRef", "useState", "listen", "getCurrentWindow", "createVisibleRefresh", "document", "window", "WINDOW_VISIBILITY_EVENT",
    `${compiled}\nreturn useManagerLifecycle;`,
  )(
    (effect: () => (() => void) | void) => effects.push(effect),
    (value: unknown) => ({ current: value }),
    () => [true, () => {}],
    async () => () => {},
    () => ({ isVisible: async () => true, isMinimized: async () => false }),
    createVisibleRefresh, new EventTarget(), new EventTarget(), WINDOW_VISIBILITY_EVENT,
  );
  useLifecycle({
    ready: true, weixinActive: false, autoTakeoverActive: true,
    refreshPending: async () => {},
    refreshWeixin: async () => {},
    refreshAutoTakeover: (isCurrent: () => boolean) => {
      calls++;
      current = isCurrent;
      return new Promise<void>((resolve) => { finish = resolve; });
    },
    onError: (error: unknown) => assert.fail(String(error)),
  });
  const dispose = effects[4]() as () => void;
  assert.equal(calls, 1);
  t.mock.timers.tick(12_000);
  assert.equal(calls, 1);
  assert.equal(current(), true);
  dispose();
  assert.equal(current(), false);
  finish();
  await setImmediate();
  t.mock.timers.tick(12_000);
  assert.equal(calls, 1);
});

test("Codex 运行状态复用可见性队列，慢请求不重叠且销毁后旧响应失效", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const effects: Array<() => (() => void) | void> = [];
  let calls = 0;
  let current!: () => boolean;
  let finish!: () => void;
  const useLifecycle = new Function("useEffect", "useRef", "useState", "listen", "getCurrentWindow", "createVisibleRefresh", "document", "window", "WINDOW_VISIBILITY_EVENT",
    `${compiled}\nreturn useManagerLifecycle;`,
  )(
    (effect: () => (() => void) | void) => effects.push(effect),
    (value: unknown) => ({ current: value }),
    () => [true, () => {}],
    async () => () => {},
    () => ({ isVisible: async () => true, isMinimized: async () => false }),
    createVisibleRefresh, new EventTarget(), new EventTarget(), WINDOW_VISIBILITY_EVENT,
  );
  useLifecycle({
    ready: true, weixinActive: false,
    refreshPending: async () => {},
    refreshWeixin: async () => {},
    refreshCodexRunning: (isCurrent: () => boolean) => {
      calls++;
      current = isCurrent;
      return new Promise<void>((resolve) => { finish = resolve; });
    },
    onError: (error: unknown) => assert.fail(String(error)),
  });
  const dispose = effects[1]() as () => void;
  assert.equal(calls, 1);
  t.mock.timers.tick(20_000);
  assert.equal(calls, 1);
  assert.equal(current(), true);
  dispose();
  assert.equal(current(), false);
  finish();
  await setImmediate();
  t.mock.timers.tick(20_000);
  assert.equal(calls, 1);
});
