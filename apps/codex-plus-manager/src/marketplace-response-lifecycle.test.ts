import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const read = (name: string) => readFileSync(new URL(`../../../assets/inject/renderer-inject/${name}`, import.meta.url), "utf8");
const navigation = read("50-navigation.js");
const marketplace = read("60-plugin-marketplace.js");
const adapter = read("62-plugin-market-adapter.js");
const builtins = read("96-builtin-extensions.js");
const conversation = read("95-conversation-view.js");

function declaration(source: string, name: string) {
  const match = source.match(new RegExp(`^  function ${name}\\([^]*?^  \\}`, "m"));
  assert.ok(match, name);
  return match[0];
}

function fixture() {
  let enabled = true, now = 1_000_000, parses = 0, nextTimer = 0;
  const timers = new Map<number, () => void>();
  const listeners = new Map<string, Set<(event: any) => void>>();
  const sent: any[] = [], delivered: any[] = [], diagnostics: string[] = [], invalidations: unknown[] = [];
  const candidate = { hostId: "local", sendRequest: async (...args: unknown[]) => { sent.push(args); return { native: true }; } };
  let discover = async () => ({ modules: [{}], candidates: [candidate], sources: [], discovery: "fixture" });
  let backend = async (_path: string, _payload: unknown): Promise<any> => ({ status: "ok", marketplaces: [] });
  const dispatchEvent = (event: any) => {
    let stopped = false;
    event.stopImmediatePropagation = () => { stopped = true; };
    for (const listener of [...(listeners.get(event.type) || [])]) {
      listener(event);
      if (stopped) break;
    }
    if (!stopped) delivered.push(event.data);
    return true;
  };
  const sendMessageFromView = (message: unknown) => { sent.push(message); };
  const window: Record<string, any> = {
    location: { origin: "app://-" },
    dispatchEvent,
    electronBridge: { sendMessageFromView },
    __REACT_QUERY_CLIENT__: { invalidateQueries: (query: unknown) => { invalidations.push(query); } },
    addEventListener(name: string, handler: (event: any) => void) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name)!.add(handler);
    },
    removeEventListener(name: string, handler: (event: any) => void) { listeners.get(name)?.delete(handler); },
  };
  const context = vm.createContext({
    window, Date: { now: () => now },
    JSON: { parse: (text: string) => { parses++; return JSON.parse(text); }, stringify: JSON.stringify },
    codexPluginMarketplaceUnlockVersion: "18",
    codexPlusBackendSettingsLoaded: true,
    codexPlusSettings: () => ({ pluginMarketplaceUnlock: enabled }),
    codexPluginUsesBroadCatalogKinds: () => true,
    codexPluginUnlockStrategy: () => "modern",
    codexPluginMarketplaceRequestPatchStrategy: () => "bridge",
    logCodexPluginUnlockStrategy: () => {},
    loadAppServerRequestCandidates: () => discover(),
    appServerModelRequestMethod: (method: string) => ({
      "vscode://codex/list-plugins": "list-plugins",
      "vscode://codex/plugin/install": "install-plugin",
      "plugin/list": "list-plugins",
      "plugin/install": "install-plugin",
    }[method] || method),
    sendCodexPlusDiagnostic: (event: string) => diagnostics.push(event),
    postJson: (path: string, payload: unknown) => backend(path, payload),
    runScanStep: (fn: () => void) => fn(),
    setTimeout: (callback: () => void) => { timers.set(++nextTimer, callback); return nextTimer; },
    clearTimeout: (id: number) => { timers.delete(id); },
    MessageEvent: class {
      type: string;
      constructor(type: string, values: object) { this.type = type; Object.assign(this, values); }
    },
  });
  vm.runInContext([
    navigation,
    marketplace.slice(0, marketplace.indexOf("  if (window.__CODEX_PLUS_TEST_PLUGIN_MARKETPLACE__)")),
    marketplace.slice(marketplace.indexOf("  function clearPluginMarketplaceQueryCache("), marketplace.indexOf("  const invalidSessionStorageKey")),
    adapter,
    declaration(conversation, "installCodexPluginMarketplacePatches"),
    declaration(builtins, "codexPlusAlignWith"),
    declaration(builtins, "codexPlusPluginMarketUnlockExtension"),
  ].join("\n"), context);
  const request = (id: string, method = "plugin/list", hostId = "local") =>
    context.patchPluginMarketplaceRequestMessage({ type: "mcp-request", hostId, request: { id, method, params: {} } });
  const fetchRequest = (id: string, url = "vscode://codex/list-plugins") =>
    context.patchPluginMarketplaceRequestMessage({ type: "fetch", requestId: id, url, body: {} });
  const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
  return {
    context, window, candidate, request, fetchRequest, flush, timers, sent, delivered, diagnostics, invalidations,
    dispatchEvent, sendMessageFromView,
    response: (data: any) => context.patchPluginMarketplaceResponseData(data),
    parses: () => parses,
    setEnabled: (value: boolean) => { enabled = value; },
    advance: (ms: number) => { now += ms; },
    setDiscovery: (value: typeof discover) => { discover = value; },
    setBackend: (value: typeof backend) => { backend = value; },
  };
}

const catalog = () => ({ marketplaces: [{ name: "openai-bundled", plugins: [] }] });
const authError = () => ({ message: "ChatGPT authentication required for remote plugin catalog; API key auth is not supported" });

test("未登记、登记已耗尽及其他请求进行中的普通响应均不读正文", () => {
  const f = fixture();
  const unrelated = { type: "fetch-response", requestId: "ordinary", get bodyJsonString(): string { throw new Error("不应读取正文"); } };
  assert.equal(f.response(unrelated), false);
  f.fetchRequest("list");
  assert.equal(f.response(unrelated), false);
  assert.equal(f.response({ type: "fetch-response", requestId: "list", bodyJsonString: "{}" }), true);
  assert.equal(f.response(unrelated), false);
  const error = authError();
  assert.equal(f.response({ type: "mcp-response", message: { id: "ordinary", error } }), false);
  assert.equal(error.message, authError().message);
  assert.equal(f.parses(), 1);
});

test("普通数组过滤不读设置或插件字段，市场过滤仍遵守实时开关", () => {
  const f = fixture();
  f.context.installPluginBuildFlavorFilterPatch();
  let reads = 0;
  const settings = f.context.codexPlusSettings;
  f.context.codexPlusSettings = () => { reads++; return settings(); };
  f.context.items = [
    { keep: true, get marketplaceName() { throw new Error("不应读取插件名"); }, get name() { throw new Error("不应读取目录名"); } },
    { keep: false, get marketplaceName() { throw new Error("不应读取插件名"); }, get name() { throw new Error("不应读取目录名"); } },
  ];
  const result = vm.runInContext("Array.prototype.filter.call(items, item => item.keep)", f.context);
  assert.equal(result.length, 1);
  assert.equal(result[0], f.context.items[0]);
  vm.runInContext("[null, 1].filter(Boolean); [1, null].filter(x => x !== null)", f.context);
  assert.equal(reads, 0);
  const market = `(() => {
    const hidden = name => name === 'openai-bundled', active = 'other';
    return [{marketplaceName: 'openai-bundled'}].filter(p => !hidden(p.marketplaceName) || p.marketplaceName === active).length;
  })()`;
  assert.equal(vm.runInContext(market, f.context), 1);
  f.setEnabled(false);
  assert.equal(vm.runInContext(market, f.context), 0);
});

test("普通转发请求在读取JSON正文前透传，原生插件适配器不解析大请求", () => {
  const f = fixture();
  f.context.installPluginMarketplaceBridgePatch();
  const request = { type: "fetch", requestId: "turn", url: "vscode://codex/turn/start", get body(): string { throw new Error("不应读取正文"); } };
  f.window.electronBridge.sendMessageFromView(request);
  assert.equal(f.sent[0], request);
  assert.equal(f.parses(), 0);
  assert.equal(f.diagnostics.includes("plugin_marketplace_bridge_request_patch_failed"), false);
});

test("派发包装器和捕获监听只消费一次插件响应，普通消息保持原样", () => {
  const f = fixture();
  f.context.installPluginMarketplaceWindowEventPatchOnly();
  f.fetchRequest("list");
  const response = { type: "fetch-response", requestId: "list", bodyJsonString: JSON.stringify(catalog()) };
  f.window.dispatchEvent({ type: "message", data: response });
  assert.equal(f.parses(), 1);
  assert.equal(JSON.parse(response.bodyJsonString).marketplaces[0].displayName, "OpenAI插件1(Codex++)");
  assert.equal(f.window.__codexPluginMarketplacePendingRequests.size, 0);
  const ordinary = Object.freeze({ type: "fetch-response", requestId: "ordinary", bodyJsonString: " { \"native\" : true } " });
  f.window.dispatchEvent({ type: "message", data: ordinary });
  assert.equal(f.parses(), 1);
  assert.equal(f.delivered.at(-1), ordinary);
});

test("同号请求按主机和传输隔离，不消费另一主机的响应", () => {
  const f = fixture();
  f.request("same", "plugin/list", "ssh:a");
  f.request("same", "plugin/list", "ssh:b");
  f.fetchRequest("same");
  assert.equal(f.response({ type: "mcp-response", hostId: "ssh:c", message: { id: "same", result: catalog() } }), false);
  for (const hostId of ["ssh:a", "ssh:b"]) {
    const data = { type: "mcp-response", hostId, message: { id: "same", result: catalog() } };
    assert.equal(f.response(data), true);
    assert.equal(f.response(data), false);
  }
  assert.equal(f.response({ type: "fetch-response", requestId: "same", bodyJsonString: "{}" }), true);
  assert.equal(f.window.__codexPluginMarketplacePendingRequests.size, 0);
});

test("登记数量最多64条，超时与淘汰的响应不解析正文", () => {
  const f = fixture();
  for (let i = 0; i < 80; i++) f.fetchRequest(String(i));
  assert.equal(f.window.__codexPluginMarketplacePendingRequests.size, 64);
  const response = (id: string) => ({ type: "fetch-response", requestId: id, get bodyJsonString(): string { throw new Error("不应读取正文"); } });
  assert.equal(f.response(response("0")), false);
  f.advance(90_000);
  assert.equal(f.response(response("79")), false);
  f.fetchRequest("new");
  assert.equal(f.window.__codexPluginMarketplacePendingRequests.size, 1);
  assert.equal(f.parses(), 0);
});

test("插件安装通过请求登记识别，只有成功回包刷新目录且只刷新一次", () => {
  const f = fixture();
  f.request("failed", "plugin/install");
  assert.equal(f.response({ type: "mcp-response", message: { id: "failed", error: authError() } }), true);
  assert.equal(f.invalidations.length, 0);
  f.request("ok", "plugin/install");
  const data = { type: "mcp-response", message: { id: "ok", result: { installed: true } } };
  assert.equal(f.response(data), true);
  assert.equal(f.response(data), false);
  assert.equal(f.invalidations.length, 1);
  f.fetchRequest("fetch-install", "vscode://codex/plugin/install");
  const fetched = { type: "fetch-response", requestId: "fetch-install", status: 200, bodyJsonString: '{"installed":true}' };
  assert.equal(f.response(fetched), true);
  assert.equal(fetched.bodyJsonString, '{"installed":true}');
  assert.equal(f.invalidations.length, 2);
});

test("对象正文和JSON-RPC封装沿用原生形状，列表认证降级只作用于登记请求", () => {
  const f = fixture();
  f.fetchRequest("object");
  const body = catalog();
  assert.equal(f.response({ type: "fetch-response", requestId: "object", body }), true);
  assert.equal((body.marketplaces[0] as any).displayName, "OpenAI插件1(Codex++)");
  f.fetchRequest("wrapped");
  const wrapped = { type: "fetch-response", requestId: "wrapped", bodyJsonString: JSON.stringify({ id: 7, result: catalog() }) };
  assert.equal(f.response(wrapped), true);
  assert.equal(JSON.parse(wrapped.bodyJsonString).result.marketplaces[0].displayName, "OpenAI插件1(Codex++)");
  f.request("auth");
  const auth: any = { type: "mcp-response", message: { id: "auth", error: authError() } };
  assert.equal(f.response(auth), true);
  assert.equal(auth.message.error, undefined);
  assert.equal(auth.message.result.marketplaces.length, 0);
});

test("开关变化及拓展卸载通过真实对齐入口恢复宿主方法，重新开启可用", () => {
  const f = fixture();
  const originalFilter = vm.runInContext("Array.prototype.filter", f.context);
  const handlers = new Map<string, () => void>();
  let cleanup = () => {};
  f.context.codexPlusPluginMarketUnlockExtension({
    onScan: () => {},
    on: (name: string, fn: () => void) => handlers.set(name, fn),
    effect: (fn: () => () => void) => { cleanup = fn(); },
  });
  assert.notEqual(f.window.dispatchEvent, f.dispatchEvent);
  assert.notEqual(vm.runInContext("Array.prototype.filter", f.context), originalFilter);
  f.fetchRequest("pending");
  f.setEnabled(false);
  handlers.get("settings/changed")!();
  assert.equal(f.window.dispatchEvent, f.dispatchEvent);
  assert.equal(f.window.electronBridge.sendMessageFromView, f.sendMessageFromView);
  assert.equal(vm.runInContext("Array.prototype.filter", f.context), originalFilter);
  assert.equal(f.window.__codexPluginMarketplacePendingRequests.size, 0);
  f.setEnabled(true);
  handlers.get("settings/loaded")!();
  assert.notEqual(f.window.dispatchEvent, f.dispatchEvent);
  f.context.__codexPlusBuiltinInactive = new Set(["plugin-market-unlock"]);
  cleanup();
  assert.equal(f.window.dispatchEvent, f.dispatchEvent);
  assert.equal(f.window.electronBridge.sendMessageFromView, f.sendMessageFromView);
});

test("RPC补丁撤销后移除版本标记，再安装不误判；停用时旧包装也直接透传", async () => {
  const f = fixture(), original = f.candidate.sendRequest;
  f.context.installPluginMarketplaceRequestPatch();
  await f.flush();
  const patched = f.candidate.sendRequest;
  assert.notEqual(patched, original);
  f.setEnabled(false);
  assert.deepEqual(await patched("thread/read", {}), { native: true });
  f.context.clearPluginPatchArtifacts();
  assert.equal(f.candidate.sendRequest, original);
  assert.equal((f.candidate as any).__codexPluginMarketplaceUnlockPatch, undefined);
  f.setEnabled(true);
  f.context.installPluginMarketplaceRequestPatch();
  await f.flush();
  assert.notEqual(f.candidate.sendRequest, original);
});

test("清理使迟到的RPC扫描失效，旧扫描完成不释放新扫描的单飞标记", async () => {
  const f = fixture(), original = f.candidate.sendRequest;
  const pending: Array<(value: any) => void> = [];
  f.setDiscovery(() => new Promise(resolve => pending.push(resolve)));
  f.context.installPluginMarketplaceRequestPatch();
  f.context.clearPluginPatchArtifacts();
  f.context.installPluginMarketplaceRequestPatch();
  assert.equal(pending.length, 2);
  const result = { modules: [{}], candidates: [f.candidate], sources: [], discovery: "fixture" };
  pending[0](result);
  await f.flush();
  assert.equal(f.candidate.sendRequest, original);
  f.context.installPluginMarketplaceRequestPatch();
  assert.equal(pending.length, 2);
  pending[1](result);
  await f.flush();
  assert.notEqual(f.candidate.sendRequest, original);
});

test("新版本重新注入替换旧包装，不把旧响应逻辑包在新包装下面", () => {
  const f = fixture();
  f.context.codexPluginMarketplaceUnlockVersion = "17";
  f.context.installPluginMarketplaceBridgePatch();
  const oldDispatch = f.window.dispatchEvent, oldBridge = f.window.electronBridge.sendMessageFromView;
  f.context.codexPluginMarketplaceUnlockVersion = "18";
  f.context.installPluginMarketplaceBridgePatch();
  assert.notEqual(f.window.dispatchEvent, oldDispatch);
  assert.notEqual(f.window.electronBridge.sendMessageFromView, oldBridge);
  assert.equal(f.window.__codexPluginMarketplaceOriginalDispatchEvent, f.dispatchEvent);
  assert.equal(f.window.electronBridge.__codexPluginMarketplaceRawSendMessageFromView, f.sendMessageFromView);
  f.context.clearPluginPatchArtifacts();
  assert.equal(f.window.dispatchEvent, f.dispatchEvent);
  assert.equal(f.window.electronBridge.sendMessageFromView, f.sendMessageFromView);
});

test("RPC补丁升级保留最初的原生方法，撤销不会退回旧补丁", () => {
  const f = fixture(), original = f.candidate.sendRequest;
  f.context.codexPluginMarketplaceUnlockVersion = "17";
  f.context.patchPluginMarketplaceRequestClient(f.candidate);
  f.context.codexPluginMarketplaceUnlockVersion = "18";
  f.context.patchPluginMarketplaceRequestClient(f.candidate);
  f.window.__codexPluginMarketplacePatchedClients = [f.candidate];
  f.context.clearPluginPatchArtifacts();
  assert.equal(f.candidate.sendRequest, original);
});

test("原生索引登记有界，旧超时不删除复用ID，消费和卸载释放计时器", async () => {
  const f = fixture();
  const outgoing = (id: string) => f.context.codexPlusPluginNativeInterceptOutgoing({
    type: "mcp-request", hostId: "local", request: { id, method: "plugin/list", params: {} },
  });
  outgoing("same");
  const staleTimeout = [...f.timers.values()][0];
  outgoing("same");
  staleTimeout();
  assert.equal(f.window.__codexPlusPluginNativeState.requests.size, 1);
  assert.equal(f.timers.size, 1);
  for (let i = 0; i < 80; i++) outgoing(String(i));
  assert.equal(f.window.__codexPlusPluginNativeState.requests.size, 64);
  assert.equal(f.timers.size, 64);
  const registrationTimeout = f.window.__codexPlusPluginNativeState.requests.get("mcp:local:79").timeoutId;
  f.context.codexPlusPluginNativeInterceptIncoming({ type: "mcp-response", hostId: "local", message: { id: "79", result: catalog() } });
  assert.equal(f.timers.has(registrationTimeout), false);
  await f.flush();
  assert.equal(f.timers.size, 63);
  f.context.clearPluginPatchArtifacts();
  assert.equal(f.window.__codexPlusPluginNativeState.requests.size, 0);
  assert.equal(f.timers.size, 0);
});

test("原生响应等待索引期间停用，恢复原始响应而不是提交迟到的合并目录", async () => {
  const f = fixture();
  let resolve!: (value: unknown) => void;
  f.setBackend(() => new Promise(done => { resolve = done; }));
  f.context.codexPlusPluginNativeInterceptOutgoing({ type: "mcp-request", request: { id: "list", method: "plugin/list", params: {} } });
  const data = { type: "mcp-response", message: { id: "list", result: catalog() } };
  assert.equal(f.context.codexPlusPluginNativeInterceptIncoming(data), true);
  f.setEnabled(false);
  f.context.clearPluginPatchArtifacts();
  resolve({ status: "ok", marketplaces: [] });
  await f.flush();
  assert.equal(f.delivered.length, 1);
  assert.equal(f.delivered[0], data);
  assert.equal((data.message.result as any).__codexPlusIndexMerged, undefined);
});
