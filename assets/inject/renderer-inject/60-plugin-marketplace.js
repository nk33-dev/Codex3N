  // 结构式匹配 `<arr>.filter(p => !<list>.includes(p.name))`：
  // list 标识符每版都换名，写死会失效（历史写死过 "!t.includes(e.name)"）。
  // 必须锚定 filter 箭头形态且箭头参数与 `.name` 的宿主同名，
  // 否则会误伤 bundle 里 `!w4.includes(t.name)` 这类与插件无关的守卫（实测存在）。
  const codexPluginHiddenFilterSourcePattern =
    /filter\s*\(\s*([A-Za-z_$][\w$]*)\s*=>\s*!\s*[A-Za-z_$][\w$]*\s*\.includes\s*\(\s*\1\s*\.name\s*\)/;

  function isCodexPluginMarketplaceHiddenFilter(callback, sample, filtered = null) {
    if (!Array.isArray(sample) || typeof callback !== "function"
        || !sample.some((item) => item !== null && typeof item === "object")) return false;
    const source = codexPluginFilterCallbackSource(callback);
    if (!source) return false;
    if (!codexPluginHiddenFilterSourcePattern.test(source)) return false;
    return sample.some((marketplace) => codexPluginOfficialMarketplaceName(marketplace?.name)
      && (Array.isArray(filtered) ? !filtered.includes(marketplace) : !callback(marketplace)));
  }

  function installPluginBuildFlavorFilterPatch() {
    if (window.__codexPluginBuildFlavorFilterPatch === codexPluginMarketplaceUnlockVersion) return;
    if (!codexPluginMarketplacePatchEnabled()) return;
    const originalFilter = Array.prototype.__codexPluginBuildFlavorOriginalFilter || Array.prototype.filter;
    if (!Array.prototype.__codexPluginBuildFlavorOriginalFilter) {
      Object.defineProperty(Array.prototype, "__codexPluginBuildFlavorOriginalFilter", {
        value: originalFilter,
        configurable: true,
        writable: true,
      });
    }
    if (Array.prototype.filter.__codexPluginBuildFlavorPatched === codexPluginMarketplaceUnlockVersion) {
      window.__codexPluginBuildFlavorFilterPatch = codexPluginMarketplaceUnlockVersion;
      return;
    }
    const patchedFilter = function codexPluginBuildFlavorFilterPatch(callback, thisArg) {
      const filtered = originalFilter.call(this, callback, thisArg);
      // 1、全窗口共享此入口。先排除普通过滤，不读设置、不再遍历业务数组。
      if (!Array.isArray(this) || filtered.length === this.length || callback === Boolean) return filtered;
      const source = codexPluginFilterCallbackSource(callback);
      // 2、只有确实剔除了市场条目的回调才需要确认开关。不能缓存开关，停用应立即生效。
      if (source.includes("marketplaceName") && isCodexPluginBuildFlavorFilter(callback, this, filtered)) {
        if (!codexPluginMarketplacePatchEnabled()) return filtered;
        sendCodexPlusDiagnostic("plugin_build_flavor_filter_bypassed", { pluginCount: this.length });
        return Array.from(this);
      }
      if (source.includes("includes") && isCodexPluginMarketplaceHiddenFilter(callback, this, filtered)) {
        if (!codexPluginMarketplacePatchEnabled()) return filtered;
        sendCodexPlusDiagnostic("plugin_marketplace_hidden_filter_bypassed", { marketplaceCount: this.length });
        return Array.from(this);
      }
      if (source.includes("null") && isCodexPluginFeaturedFilter(callback, this, filtered)) {
        if (!codexPluginMarketplacePatchEnabled()) return filtered;
        sendCodexPlusDiagnostic("plugin_featured_filter_bypassed", { featuredCount: this.length });
        return Array.from(this);
      }
      return filtered;
    };
    patchedFilter.__codexPluginBuildFlavorPatched = codexPluginMarketplaceUnlockVersion;
    Array.prototype.filter = patchedFilter;
    window.__codexPluginBuildFlavorFilterPatch = codexPluginMarketplaceUnlockVersion;
    sendCodexPlusDiagnostic("plugin_build_flavor_filter_patch_installed", {});
  }

  function restorePluginMarketplaceRequestParams(params, method = "") {
    if (!params || typeof params !== "object") return params;
    let next = params;
    if (Array.isArray(params.marketplaceKinds)) {
      const nextKinds = params.marketplaceKinds.map((kind) => {
        if (kind === "remote:openai-curated") return "openai-curated";
        return restorePluginMarketplaceName(kind);
      });
      next = { ...next, marketplaceKinds: Array.from(new Set(nextKinds)) };
    }
    if (method === "install-plugin") {
      next = next === params ? { ...params } : { ...next };
      if (next.remoteMarketplaceName) next.remoteMarketplaceName = restorePluginMarketplaceName(next.remoteMarketplaceName);
      if (typeof next.marketplacePath === "string" && next.marketplacePath.startsWith("remote:")) {
        const remoteMarketplaceName = next.marketplacePath.slice("remote:".length);
        delete next.marketplacePath;
        next.remoteMarketplaceName = restorePluginMarketplaceName(remoteMarketplaceName);
      }
    }
    return next;
  }

  function patchPluginMarketplaceResult(method, result) {
    if (method !== "list-plugins") return result;
    let patchedCount = 0;
    try {
      const pluginMarketplaceCounts = {};
      if (Array.isArray(result?.marketplaces)) {
        result.marketplaces.forEach((marketplace) => {
          if (Array.isArray(marketplace?.plugins)) {
            marketplace.plugins.forEach((plugin) => {
              const name = plugin?.marketplaceName || marketplace?.name || "";
              if (name) pluginMarketplaceCounts[name] = (pluginMarketplaceCounts[name] || 0) + 1;
            });
          }
          if (patchPluginMarketplaceObject(marketplace)) patchedCount += 1;
        });
        sendCodexPlusDiagnostic("plugin_marketplace_response_debug", {
          marketplaces: result.marketplaces.map((marketplace) => ({
            name: marketplace?.name || "",
            path: marketplace?.path || null,
            displayName: marketplace?.displayName || marketplace?.interface?.displayName || null,
            pluginCount: Array.isArray(marketplace?.plugins) ? marketplace.plugins.length : null,
            remoteMarketplaceName: marketplace?.remoteMarketplaceName || null,
          })),
          pluginMarketplaceCounts,
        });
      }
      if (patchedCount > 0) {
        sendCodexPlusDiagnostic("plugin_marketplace_response_expanded", { patchedCount });
      }
    } catch (error) {
      sendCodexPlusDiagnostic("plugin_marketplace_response_patch_failed", {
        errorName: error?.name || "",
        errorMessage: error?.message || String(error),
      });
    }
    return result;
  }

  function pluginMarketplaceErrorText(value, visited = new WeakSet(), depth = 0) {
    if (typeof value === "string") return value;
    if (!value || typeof value !== "object" || depth > 4 || visited.has(value)) return "";
    visited.add(value);
    const parts = [];
    for (const key of ["message", "error", "detail", "cause", "data", "response"]) {
      const text = pluginMarketplaceErrorText(value[key], visited, depth + 1);
      if (text) parts.push(text);
    }
    return parts.join(" ");
  }

  function pluginMarketplaceRemoteAuthError(value) {
    const text = pluginMarketplaceErrorText(value).toLowerCase();
    return text.includes("chatgpt authentication required for remote plugin catalog") && text.includes("api key auth is not supported");
  }

  function pluginMarketplaceRemoteUnavailableError(value) {
    const text = pluginMarketplaceErrorText(value).toLowerCase();
    if (!text) return false;
    if (pluginMarketplaceRemoteAuthError(value)) return true;
    // 纯 API 模式没有 ChatGPT 会话时，Codex 仍会预热 featured 插件目录。
    // 该远程请求超时会被上游错误提升为全局 connection-failed；插件目录应局部降级，
    // 不能阻断已经连通的本地 helper、供应商和主模型请求（issue #2598）。
    const isFeaturedWarmup = text.includes("failed to warm featured plugin ids cache")
      || text.includes("/backend-api/plugins/featured");
    const isRemotePluginSync = text.includes("remote installed plugin bundle sync")
      || text.includes("remote plugin catalog");
    const isNetworkFailure = text.includes("timeout")
      || text.includes("timed out")
      || text.includes("error sending request")
      || text.includes("network")
      || text.includes("connection");
    return (isFeaturedWarmup || isRemotePluginSync) && isNetworkFailure;
  }

  const codexPluginRemoteAuthRetryMs = 60_000;

  function clearPluginMarketplaceRemoteCatalogUnavailable() {
    delete window.__codexPluginMarketplaceRemoteCatalogUnavailable;
    delete window.__codexPluginMarketplaceRemoteCatalogRejectedAt;
  }

  function pluginMarketplaceRemoteCatalogUnavailable() {
    if (window.__codexPluginMarketplaceRemoteCatalogUnavailable !== true) return false;
    const now = Date.now();
    const rejectedAt = window.__codexPluginMarketplaceRemoteCatalogRejectedAt;
    // 兼容旧注入留下的标记；只暂时降级，下次浏览可重新验证登录态。
    if (!Number.isFinite(rejectedAt)) {
      window.__codexPluginMarketplaceRemoteCatalogRejectedAt = now;
      return true;
    }
    if (now < rejectedAt || now - rejectedAt >= codexPluginRemoteAuthRetryMs) {
      clearPluginMarketplaceRemoteCatalogUnavailable();
      return false;
    }
    return true;
  }

  function markPluginMarketplaceRemoteCatalogUnavailable(error) {
    window.__codexPluginMarketplaceRemoteCatalogUnavailable = true;
    window.__codexPluginMarketplaceRemoteCatalogRejectedAt = Date.now();
    sendCodexPlusDiagnostic("plugin_marketplace_remote_auth_fallback", {
      errorMessage: pluginMarketplaceErrorText(error),
      rememberedCwdCount: Array.isArray(window.__codexPluginMarketplaceLastCwds)
        ? window.__codexPluginMarketplaceLastCwds.length
        : 0,
    });
  }

  function pluginMarketplaceFallbackResult() {
    return patchPluginMarketplaceResult("list-plugins", {
      marketplaces: [],
      marketplaceLoadErrors: [],
      featuredPluginIds: [],
    });
  }

  function localPluginMarketplaceFallbackResult() {
    return pluginMarketplaceFallbackResult();
  }

  function remoteOnlyPluginMarketplaceFallbackResult() {
    return pluginMarketplaceFallbackResult();
  }

  function patchPluginMarketplaceRequestClient(client) {
    if (!client || typeof client.sendRequest !== "function") return false;
    if (client.__codexPluginMarketplaceUnlockPatch === codexPluginMarketplaceUnlockVersion) return true;
    const originalSendRequest = client.__codexPluginMarketplaceOriginalSendRequest || client.sendRequest.bind(client);
    if (typeof client.__codexPluginMarketplaceRawSendRequest !== "function") {
      client.__codexPluginMarketplaceRawSendRequest = client.sendRequest;
    }
    client.__codexPluginMarketplaceOriginalSendRequest = originalSendRequest;
    client.sendRequest = async function codexPluginMarketplacePatchedSendRequest(method, params, options) {
      if (!codexPluginMarketplacePatchEnabled()) return originalSendRequest(method, params, options);
      const managed = codexPlusPluginNativeInterceptClient(method, params, options,
        (nextOptions) => originalSendRequest(method, params, nextOptions), client.hostId);
      if (managed) return await managed;
      const requestMethod = appServerModelRequestMethod(String(method || ""), params);
      const restoredRequestParams = restorePluginMarketplaceRequestParams(params, requestMethod);
      const requestProfile = pluginMarketplaceRequestProfile(restoredRequestParams);
      const requestParams = patchPluginMarketplaceRequestParams(requestMethod, restoredRequestParams);
      if (requestMethod === "install-plugin") {
        sendCodexPlusDiagnostic("plugin_install_request_debug", {
          method: String(method || ""),
          requestMethod,
          originalMarketplacePath: params?.marketplacePath || null,
          originalRemoteMarketplaceName: params?.remoteMarketplaceName || null,
          originalPluginName: params?.pluginName || null,
          requestMarketplacePath: requestParams?.marketplacePath || null,
          requestRemoteMarketplaceName: requestParams?.remoteMarketplaceName || null,
          requestPluginName: requestParams?.pluginName || null,
        });
      }
      try {
        const result = await originalSendRequest(method, requestParams, options);
        return patchPluginMarketplaceResult(requestMethod, result);
      } catch (error) {
        if (requestMethod === "list-plugins" && pluginMarketplaceRemoteUnavailableError(error)) {
          markPluginMarketplaceRemoteCatalogUnavailable(error);
          return requestProfile.remoteOnly
            ? remoteOnlyPluginMarketplaceFallbackResult()
            : localPluginMarketplaceFallbackResult();
        }
        if (requestMethod === "install-plugin") {
          sendCodexPlusDiagnostic("plugin_install_request_failed", {
            method: String(method || ""),
            requestMethod,
            requestMarketplacePath: requestParams?.marketplacePath || null,
            requestRemoteMarketplaceName: requestParams?.remoteMarketplaceName || null,
            requestPluginName: requestParams?.pluginName || null,
            errorName: error?.name || "",
            errorMessage: error?.message || String(error),
          });
        }
        throw error;
      }
    };
    if (typeof codexPlusTraceStackOverflow === "function") codexPlusTraceStackOverflow(client, "sendRequest", "plugin.sendRequest");
    client.__codexPluginMarketplaceUnlockPatch = codexPluginMarketplaceUnlockVersion;
    return true;
  }

  function pluginMarketplaceRequestKey(transport, id, hostId) {
    return JSON.stringify([transport, transport === "mcp" ? hostId ?? "local" : "", String(id)]);
  }

  function recordPluginMarketplaceRequest(transport, id, method, profile, hostId) {
    const requests = window.__codexPluginMarketplacePendingRequests ||= new Map();
    const now = Date.now();
    for (const [key, entry] of requests) {
      if (entry.expiresAt <= now) requests.delete(key);
    }
    const key = pluginMarketplaceRequestKey(transport, id, hostId);
    requests.delete(key);
    requests.set(key, { ...profile, method, expiresAt: now + 90_000 });
    if (requests.size > 64) requests.delete(requests.keys().next().value);
  }

  function takePluginMarketplaceRequest(transport, id, hostId) {
    const requests = window.__codexPluginMarketplacePendingRequests;
    const key = pluginMarketplaceRequestKey(transport, id, hostId);
    const entry = requests?.get(key);
    if (!entry) return null;
    // 派发包装器和 message 监听可能先后看到同一响应，消费后不能再处理。
    requests.delete(key);
    return entry.expiresAt > Date.now() ? entry : null;
  }

  function patchPluginMarketplaceRequestMessage(message) {
    if (!codexPluginMarketplacePatchEnabled()) return message;
    if (!message || typeof message !== "object") return message;
    if (message.type === "fetch" && typeof message.url === "string") {
      const requestMethod = appServerModelRequestMethod(message.url,
        message.url === "send-cli-request-for-host" ? message.body : undefined);
      if (requestMethod !== "list-plugins" && requestMethod !== "install-plugin") return message;
      let requestBody = message.body;
      let params = null;
      if (typeof requestBody === "string" && requestBody.trim()) {
        try {
          params = JSON.parse(requestBody);
        } catch {
          params = null;
        }
      } else if (requestBody && typeof requestBody === "object") {
        params = requestBody;
      }
      const restoredRequestParams = restorePluginMarketplaceRequestParams(params, requestMethod);
      const requestProfile = pluginMarketplaceRequestProfile(restoredRequestParams);
      const requestParams = patchPluginMarketplaceRequestParams(requestMethod, restoredRequestParams);
      if (message.requestId != null) {
        recordPluginMarketplaceRequest("fetch", message.requestId, requestMethod, requestProfile);
      }
      if (requestParams === params) return message;
      if (requestMethod === "install-plugin") {
        sendCodexPlusDiagnostic("plugin_install_request_debug", {
          method: message.url,
          requestMethod,
          originalMarketplacePath: params?.marketplacePath || null,
          originalRemoteMarketplaceName: params?.remoteMarketplaceName || null,
          originalPluginName: params?.pluginName || null,
          requestMarketplacePath: requestParams?.marketplacePath || null,
          requestRemoteMarketplaceName: requestParams?.remoteMarketplaceName || null,
          requestPluginName: requestParams?.pluginName || null,
        });
      }
      return {
        ...message,
        body: typeof requestBody === "string" ? JSON.stringify(requestParams) : requestParams,
      };
    }
    if (message.type === "mcp-request" && message.request && typeof message.request === "object") {
      const requestMethod = appServerModelRequestMethod(String(message.request.method || ""), message.request.params);
      if (requestMethod !== "list-plugins" && requestMethod !== "install-plugin") return message;
      const restoredRequestParams = restorePluginMarketplaceRequestParams(message.request.params, requestMethod);
      const requestProfile = pluginMarketplaceRequestProfile(restoredRequestParams);
      const requestParams = patchPluginMarketplaceRequestParams(requestMethod, restoredRequestParams);
      if (message.request.id != null) {
        recordPluginMarketplaceRequest("mcp", message.request.id, requestMethod, requestProfile, message.hostId);
      }
      if (requestParams === message.request.params) return message;
      if (requestMethod === "install-plugin") {
        sendCodexPlusDiagnostic("plugin_install_request_debug", {
          method: String(message.request.method || ""),
          requestMethod,
          originalMarketplacePath: message.request.params?.marketplacePath || null,
          originalRemoteMarketplaceName: message.request.params?.remoteMarketplaceName || null,
          originalPluginName: message.request.params?.pluginName || null,
          requestMarketplacePath: requestParams?.marketplacePath || null,
          requestRemoteMarketplaceName: requestParams?.remoteMarketplaceName || null,
          requestPluginName: requestParams?.pluginName || null,
        });
      }
      return { ...message, request: { ...message.request, params: requestParams } };
    }
    return message;
  }

  function patchPluginMarketplaceResponseData(data) {
    if (!codexPluginMarketplacePatchEnabled()) return false;
    if (data?.type === "fetch-response") {
      if (data.requestId == null) return false;
      const requestProfile = takePluginMarketplaceRequest("fetch", data.requestId);
      if (!requestProfile) return false;
      const hasBody = Object.prototype.hasOwnProperty.call(data, "body");
      if (!hasBody && (typeof data.bodyJsonString !== "string" || !data.bodyJsonString.trim())) return false;
      try {
        let result = hasBody ? data.body : JSON.parse(data.bodyJsonString);
        if (requestProfile.method === "install-plugin") {
          if (data.responseType !== "error" && !(Number(data.status) >= 400) && !result?.error) {
            clearPluginMarketplaceQueryCache();
          }
          return true;
        }
        if (pluginMarketplaceRemoteUnavailableError(result?.error || result)) {
          markPluginMarketplaceRemoteCatalogUnavailable(result?.error || result);
          const fallback = requestProfile?.remoteOnly
            ? remoteOnlyPluginMarketplaceFallbackResult()
            : localPluginMarketplaceFallbackResult();
          if (result && typeof result === "object" && Object.prototype.hasOwnProperty.call(result, "id")) {
            delete result.error;
            result.result = fallback;
          } else {
            result = fallback;
          }
        } else if (result && typeof result === "object") {
          const payload = Object.prototype.hasOwnProperty.call(result, "id") ? result.result : result;
          patchPluginMarketplaceResult("list-plugins", payload);
          patchPluginMarketplaceResult("list-plugins", payload?.data);
        }
        if (hasBody) data.body = result;
        else data.bodyJsonString = JSON.stringify(result);
        return true;
      } catch (error) {
        sendCodexPlusDiagnostic("plugin_marketplace_fetch_response_patch_failed", {
          errorName: error?.name || "",
          errorMessage: error?.message || String(error),
        });
      }
      return false;
    }
    if (data?.type !== "mcp-response") return false;
    const message = data.message || data.response;
    if (message?.id == null) return false;
    const requestProfile = takePluginMarketplaceRequest("mcp", message.id, data.hostId);
    if (!requestProfile) return false;
    if (requestProfile.method === "install-plugin") {
      if (!message.error) clearPluginMarketplaceQueryCache();
      return true;
    }
    if (pluginMarketplaceRemoteUnavailableError(message?.error)) {
      markPluginMarketplaceRemoteCatalogUnavailable(message.error);
      delete message.error;
      message.result = requestProfile?.remoteOnly
        ? remoteOnlyPluginMarketplaceFallbackResult()
        : localPluginMarketplaceFallbackResult();
      return true;
    }
    const result = message?.result;
    if (!result || typeof result !== "object") return false;
    patchPluginMarketplaceResult("list-plugins", result);
    patchPluginMarketplaceResult("list-plugins", result.data);
    return true;
  }

  if (window.__CODEX_PLUS_TEST_PLUGIN_MARKETPLACE__) {
    window.__codexPlusPluginMarketplaceTest = {
      patchRequestParams: patchPluginMarketplaceRequestParams,
      patchRequestMessage: patchPluginMarketplaceRequestMessage,
      patchResponseData: patchPluginMarketplaceResponseData,
      remoteAuthError: pluginMarketplaceRemoteAuthError,
      remoteUnavailableError: pluginMarketplaceRemoteUnavailableError,
      localFallback: localPluginMarketplaceFallbackResult,
      remoteOnlyFallback: remoteOnlyPluginMarketplaceFallbackResult,
      requestProfile: pluginMarketplaceRequestProfile,
      isBuildFlavorFilter: isCodexPluginBuildFlavorFilter,
      isHiddenMarketplaceFilter: isCodexPluginMarketplaceHiddenFilter,
      setBackendSettings: (settings) => {
        codexPlusBackendSettings = settings;
        codexPlusBackendSettingsLoaded = true;
      },
      setCodexAppVersion: (version) => {
        codexPlusBackendSettings.codexAppVersion = String(version || "");
      },
      remoteCatalogUnavailable: pluginMarketplaceRemoteCatalogUnavailable,
      reset: () => {
        delete window.__codexPluginMarketplaceLastCwds;
        clearPluginMarketplaceRemoteCatalogUnavailable();
        window.__codexPluginMarketplacePendingRequests?.clear();
      },
    };
    return;
  }

  function clearPluginMarketplaceQueryCache() {
    clearPluginMarketplaceRemoteCatalogUnavailable();
    try {
      // 新版 Codex 不再把 queryClient 挂到 window 上：从 React 树里找（与官方用量共用，找到后缓存）。
      // 插件列表、搜索、详情的查询键都以 `plugins` 开头，按前缀一起失效。
      const explicit = window.__REACT_QUERY_CLIENT__ || window.__codexQueryClient;
      const queryClient = explicit && typeof explicit.invalidateQueries === "function" ? explicit : findCodexQueryClient();
      if (queryClient && typeof queryClient.invalidateQueries === "function") {
        Promise.resolve(queryClient.invalidateQueries({ queryKey: ["plugins"] })).catch(() => {});
      } else if (!window.__codexPlusPluginQueryClientMissingReported) {
        window.__codexPlusPluginQueryClientMissingReported = true;
        sendCodexPlusDiagnostic("plugin_marketplace_query_client_missing", {});
      }
    } catch {
    }
  }

  function installPluginMarketplaceBridgePatch() {
    ensureCodexPlusPluginNativeTransportReinjection();
    if (window.__codexPluginMarketplaceBridgePatch === codexPluginMarketplaceUnlockVersion) return;
    if (!codexPluginMarketplacePatchEnabled()) return;
    installCodexPlusPluginNativeTransportListener();
    installPluginMarketplaceWindowEventPatchOnly();
    const bridge = window.electronBridge;
    if (!bridge || typeof bridge.sendMessageFromView !== "function") {
      sendCodexPlusDiagnostic("plugin_marketplace_bridge_patch_not_found", {});
      return;
    }
    if (!bridge.__codexPluginMarketplaceOriginalSendMessageFromView) {
      const originalSendMessageFromView = bridge.sendMessageFromView;
      bridge.__codexPluginMarketplaceRawSendMessageFromView = originalSendMessageFromView;
      bridge.__codexPluginMarketplaceOriginalSendMessageFromView = bridge.sendMessageFromView.bind(bridge);
      bridge.sendMessageFromView = function codexPluginMarketplacePatchedSendMessageFromView(message) {
        if (codexPlusPluginNativeInterceptOutgoing(message)) return Promise.resolve();
        let nextMessage = message;
        try {
          nextMessage = patchPluginMarketplaceRequestMessage(message);
        } catch (error) {
          sendCodexPlusDiagnostic("plugin_marketplace_bridge_request_patch_failed", {
            errorName: error?.name || "",
            errorMessage: error?.message || String(error),
          });
        }
        return bridge.__codexPluginMarketplaceOriginalSendMessageFromView(nextMessage);
      };
    }
    if (typeof codexPlusTraceStackOverflow === "function") codexPlusTraceStackOverflow(bridge, "sendMessageFromView", "bridge.sendMessageFromView");
    bridge.__codexPluginMarketplaceBridgePatch = codexPluginMarketplaceUnlockVersion;
    window.__codexPluginMarketplaceBridgePatch = codexPluginMarketplaceUnlockVersion;
    sendCodexPlusDiagnostic("plugin_marketplace_bridge_patch_installed", {});
  }

  function installPluginMarketplaceWindowEventPatchOnly() {
    if (window.__codexPluginMarketplaceWindowEventPatch === codexPluginMarketplaceUnlockVersion) return;
    if (!codexPluginMarketplacePatchEnabled()) return;
    if (window.__codexPluginMarketplaceWindowEventPatch != null) restorePluginMarketplaceWindowEventPatch();
    const originalDispatchEvent = window.__codexPluginMarketplaceOriginalDispatchEvent || window.dispatchEvent;
    if (!window.__codexPluginMarketplaceOriginalDispatchEvent) {
      window.__codexPluginMarketplaceOriginalDispatchEvent = originalDispatchEvent;
      window.dispatchEvent = function patchedCodexPluginMarketplaceDispatchEvent(event) {
        try {
          const detail = event?.detail;
          if (event?.type === "codex-message-from-view" && event.__codexForwardedViaBridge
              && codexPlusPluginNativeSuppressForwarded(detail)) return true;
          if (event?.type === "codex-message-from-view" && !event.__codexForwardedViaBridge
              && codexPlusPluginNativeInterceptOutgoing(detail)) return true;
          if (event?.type === "message" && codexPlusPluginNativeInterceptIncoming(event.data)) return true;
          if (event?.type === "codex-message-from-view" && detail?.type === "mcp-request") {
            const patched = patchPluginMarketplaceRequestMessage(detail);
            if (patched !== detail) {
              Object.keys(detail).forEach((key) => delete detail[key]);
              Object.assign(detail, patched);
            }
          }
          if (event?.type === "message") patchPluginMarketplaceResponseData(event.data);
        } catch (error) {
          sendCodexPlusDiagnostic("plugin_marketplace_dispatch_event_patch_failed", {
            errorName: error?.name || "",
            errorMessage: error?.message || String(error),
          });
        }
        return originalDispatchEvent.call(this, event);
      };
    }
    if (!window.__codexPluginMarketplaceResponseListenerInstalled) {
      window.__codexPluginMarketplaceResponseListenerInstalled = true;
      window.__codexPluginMarketplaceResponseListener = (event) => {
        try {
          patchPluginMarketplaceResponseData(event?.data);
        } catch (error) {
          sendCodexPlusDiagnostic("plugin_marketplace_response_message_patch_failed", {
            errorName: error?.name || "",
            errorMessage: error?.message || String(error),
          });
        }
      };
      window.addEventListener("message", window.__codexPluginMarketplaceResponseListener, true);
    }
    window.__codexPluginMarketplaceWindowEventPatch = codexPluginMarketplaceUnlockVersion;
  }

  const pluginMarketplaceRequestPatchMaxMisses = 8;
  let pluginMarketplaceRequestPatchMissCount = 0;
  let pluginMarketplaceRequestPatchDisabled = false;
  let pluginMarketplaceRequestPatchPromise = null;
  let pluginMarketplaceRequestPatchGeneration = 0;

  function notePluginMarketplaceRequestPatchMiss(event, detail) {
    pluginMarketplaceRequestPatchMissCount += 1;
    // 和 installAppServerModelRequestPatch 里那段(issue #1324)是同一类问题,当时只修了 model 那一层。
    // 这个补丁在 scanDeferred() 里每轮都会跑,而早退守卫 __codexPluginMarketplaceUnlockInstalled
    // 只在 patchedCount > 0 时才写入。Codex 侧改名/移除对应 asset 后这层永远成功不了,
    // 守卫就永远不设,于是每轮 scan 都重新把全部 app asset fetch 一遍再跑正则匹配,
    // 而且没有 in-flight 去重,尝试之间还会并发堆叠。
    // 实测空闲状态下 530 次 fetch/秒(单个 asset 最高 265 次/秒),渲染进程 CPU 40%~60% 且持续爬升(issue #1960)。
    // 首次 miss 仍然上报,保证 telemetry 能定位原因,之后噤声;连续失败够多次就停掉这一层。
    // 这是优雅降级:插件市场解锁还有 bridge / window-event 两层补丁各自独立工作。
    if (pluginMarketplaceRequestPatchMissCount === 1) {
      sendCodexPlusDiagnostic(event, detail);
    }
    if (
      pluginMarketplaceRequestPatchMissCount >= pluginMarketplaceRequestPatchMaxMisses
      && !pluginMarketplaceRequestPatchDisabled
    ) {
      pluginMarketplaceRequestPatchDisabled = true;
      sendCodexPlusDiagnostic("plugin_marketplace_request_patch_skipped", {
        misses: pluginMarketplaceRequestPatchMissCount,
        lastEvent: event,
      });
    }
  }

  function installPluginMarketplaceRequestPatch() {
    if (window.__codexPluginMarketplaceUnlockInstalled === codexPluginMarketplaceUnlockVersion) return;
    if (!codexPluginMarketplacePatchEnabled()) return;
    if (pluginMarketplaceRequestPatchDisabled) return;
    // 上一轮还没跑完就不要再起一轮:loadAppServerRequestCandidates() 会把所有 app asset 拉一遍,
    // 没有这道去重时 scan 的频率直接变成并发 fetch 的频率。
    if (pluginMarketplaceRequestPatchPromise) return;
    const generation = pluginMarketplaceRequestPatchGeneration;
    const patch = async () => {
      try {
        const { modules, candidates, sources, discovery } = await loadAppServerRequestCandidates();
        if (generation !== pluginMarketplaceRequestPatchGeneration || !codexPluginMarketplacePatchEnabled()) return;
        if (discovery === "rspack") {
          // rspack 版没有可打补丁的导出实例；插件请求改写在原型补丁的 sendRequest 里一并处理。
          pluginMarketplaceRequestPatchDisabled = true;
          return;
        }
        let patchedCount = 0;
        for (const candidate of candidates) {
          if (patchPluginMarketplaceRequestClient(candidate)) {
            patchedCount += 1;
            window.__codexPluginMarketplacePatchedClients = window.__codexPluginMarketplacePatchedClients || [];
            if (!window.__codexPluginMarketplacePatchedClients.includes(candidate)) window.__codexPluginMarketplacePatchedClients.push(candidate);
          }
        }
        if (patchedCount > 0) {
          window.__codexPluginMarketplaceUnlockInstalled = codexPluginMarketplaceUnlockVersion;
          pluginMarketplaceRequestPatchMissCount = 0;
          sendCodexPlusDiagnostic("plugin_marketplace_request_patch_installed", {
            moduleCount: modules.length,
            candidateCount: candidates.length,
            patchedCount,
            sources,
            discovery,
          });
        } else {
          notePluginMarketplaceRequestPatchMiss("plugin_marketplace_request_patch_not_found", {
            moduleCount: modules.length,
            candidateCount: candidates.length,
            sources,
            discovery,
          });
        }
      } catch (error) {
        if (generation !== pluginMarketplaceRequestPatchGeneration || !codexPluginMarketplacePatchEnabled()) return;
        notePluginMarketplaceRequestPatchMiss("plugin_marketplace_request_patch_failed", {
          errorName: error?.name || "",
          errorMessage: error?.message || String(error),
        });
      } finally {
        if (generation === pluginMarketplaceRequestPatchGeneration) pluginMarketplaceRequestPatchPromise = null;
      }
    };
    pluginMarketplaceRequestPatchPromise = patch();
  }

  function codexPluginMarketplacePatchEnabled() {
    return codexPlusBackendSettingsLoaded && !!codexPlusSettings().pluginMarketplaceUnlock
      && !globalThis.__codexPlusBuiltinInactive?.has("plugin-market-unlock");
  }

  function restorePluginBuildFlavorFilterPatch() {
    const original = Array.prototype.__codexPluginBuildFlavorOriginalFilter;
    const patched = Array.prototype.filter?.__codexPluginBuildFlavorPatched;
    if (typeof original === "function" && patched) {
      Array.prototype.filter = original;
      delete Array.prototype.__codexPluginBuildFlavorOriginalFilter;
      delete window.__codexPluginBuildFlavorFilterPatch;
      return true;
    }
    return false;
  }

  function restorePluginMarketplaceWindowEventPatch() {
    let restored = false;
    const original = window.__codexPluginMarketplaceOriginalDispatchEvent;
    if (typeof original === "function" && window.dispatchEvent !== original) {
      window.dispatchEvent = original;
      restored = true;
    }
    const listener = window.__codexPluginMarketplaceResponseListener;
    if (typeof listener === "function") {
      window.removeEventListener("message", listener, true);
      restored = true;
    }
    const nativeListener = window.__codexPlusPluginNativeResponseListener;
    if (typeof nativeListener === "function") {
      window.removeEventListener("message", nativeListener, true);
      delete window.__codexPlusPluginNativeResponseListener;
      restored = true;
    }
    delete window.__codexPluginMarketplaceOriginalDispatchEvent;
    delete window.__codexPluginMarketplaceResponseListener;
    delete window.__codexPluginMarketplaceResponseListenerInstalled;
    delete window.__codexPluginMarketplaceWindowEventPatch;
    return restored;
  }

  function restorePluginMarketplaceBridgePatch() {
    const bridge = window.electronBridge;
    const original = bridge?.__codexPluginMarketplaceRawSendMessageFromView || bridge?.__codexPluginMarketplaceOriginalSendMessageFromView;
    if (bridge && typeof original === "function" && bridge.sendMessageFromView !== original) {
      bridge.sendMessageFromView = original;
      delete bridge.__codexPluginMarketplaceRawSendMessageFromView;
      delete bridge.__codexPluginMarketplaceOriginalSendMessageFromView;
      delete bridge.__codexPluginMarketplaceBridgePatch;
      delete window.__codexPluginMarketplaceBridgePatch;
      return true;
    }
    return false;
  }

  function restorePluginMarketplaceRequestPatch() {
    let restored = false;
    const clients = window.__codexPluginMarketplacePatchedClients;
    if (Array.isArray(clients)) for (const client of clients) {
      const original = client?.__codexPluginMarketplaceRawSendRequest || client?.__codexPluginMarketplaceOriginalSendRequest;
      if (typeof original === "function" && client.sendRequest !== original) {
        client.sendRequest = original;
        restored = true;
      }
      delete client.__codexPluginMarketplaceRawSendRequest;
      delete client.__codexPluginMarketplaceOriginalSendRequest;
      delete client.__codexPluginMarketplaceUnlockPatch;
    }
    delete window.__codexPluginMarketplacePatchedClients;
    delete window.__codexPluginMarketplaceUnlockInstalled;
    pluginMarketplaceRequestPatchMissCount = 0;
    pluginMarketplaceRequestPatchDisabled = false;
    pluginMarketplaceRequestPatchGeneration += 1;
    pluginMarketplaceRequestPatchPromise = null;
    return restored;
  }

  function clearPluginPatchArtifacts() {
    window.__codexPluginMarketplacePendingRequests?.clear();
    const nativeRequests = window.__codexPlusPluginNativeState?.requests;
    if (nativeRequests) {
      for (const request of nativeRequests.values()) clearTimeout(request.timeoutId);
      nativeRequests.clear();
    }
    const restored = [
      restorePluginBuildFlavorFilterPatch(),
      restorePluginMarketplaceWindowEventPatch(),
      restorePluginMarketplaceBridgePatch(),
      restorePluginMarketplaceRequestPatch(),
    ].some(Boolean);
    if (restored) sendCodexPlusDiagnostic("plugin_marketplace_patches_cleared", {});
  }

  const invalidSessionStorageKey = "codex3n.hiddenInvalidSessions.v1";
  let invalidSessionIds = new Set();
  let verifiedInvalidSessionIds = new Set();
  let sessionHealthBusy = false;
  let sessionHealthGeneration = 0;
  let sessionHealthCheckedAt = Date.now();
  const sessionHealthAutoRecheckMs = 5 * 60 * 1000;
  try {
    const saved = JSON.parse(localStorage.getItem(invalidSessionStorageKey) || "[]");
    if (Array.isArray(saved)) invalidSessionIds = new Set(saved.map(normalizedCodexThreadUuid).filter(Boolean));
  } catch {}

  function updateSessionHealthStatus(message) {
    document.querySelectorAll("[data-codex-session-health-status]").forEach((node) => { node.textContent = message; });
    document.querySelectorAll("[data-codex-session-health-scan]").forEach((button) => { button.disabled = sessionHealthBusy; });
  }

  function localSessionHealthRowId(row) {
    const hostId = row.getAttribute("data-app-action-sidebar-thread-host-id");
    const ref = sessionIdentityFromRow(row);
    // 主机归属不明的旧版行、云端聊天和 SSH 会话都不能套用本机文件检查结果。
    if (hostId !== "local" && !(hostId == null && /^local:/i.test(ref.session_id))) return "";
    return normalizedCodexThreadUuid(ref.session_id).toLowerCase();
  }

  function applyInvalidSessionVisibility() {
    // 没有已确认的失效会话时，只需恢复上次隐藏的行，不必解析整个侧栏。
    if (!verifiedInvalidSessionIds.size || codexPlusBackendSettings.enhancementsEnabled === false) {
      document.querySelectorAll("[data-codex-invalid-session-hidden]").forEach((row) => row.removeAttribute("data-codex-invalid-session-hidden"));
      return;
    }
    sessionRows().forEach((row) => {
      const id = localSessionHealthRowId(row);
      const hidden = !!id && verifiedInvalidSessionIds.has(id);
      const marker = row.getAttribute("data-codex-invalid-session-hidden");
      if (hidden && marker !== "true") row.setAttribute("data-codex-invalid-session-hidden", "true");
      else if (!hidden && marker !== null) row.removeAttribute("data-codex-invalid-session-hidden");
    });
  }

  function resetInvalidSessionVisibility() {
    try {
      localStorage.removeItem(invalidSessionStorageKey);
      sessionHealthGeneration += 1;
      invalidSessionIds.clear();
      verifiedInvalidSessionIds.clear();
      applyInvalidSessionVisibility();
      updateSessionHealthStatus("已显示全部会话；会话数据未改动。");
    } catch (error) {
      updateSessionHealthStatus(`无法保存显示设置：${error?.message || String(error)}`);
    }
  }

  async function sessionHealthRequest(request, timeoutMs = 5000) {
    let timer;
    try {
      return await Promise.race([
        Promise.resolve().then(request),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("检查超时")), timeoutMs); }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function nativeSessionIsMissing(threadId, clients) {
    if (!clients.length) return false;
    if (threadId[14] === "7" && Date.now() - uuidV7TimestampMs(threadId) < 3600000) return false;
    let missing = false;
    let uncertain = false;
    for (const client of clients) {
      try {
        const result = await sessionHealthRequest(() => client.sendRequest("thread/read", { threadId, includeTurns: true }));
        if (result?.thread?.id === threadId || result?.result?.thread?.id === threadId) return false;
        uncertain = true;
      } catch (error) {
        const message = String(error?.message || error).trim().toLowerCase();
        // 模块发现可能同时返回 IPC 客户端；不支持此方法的客户端不参与会话判断。
        if (error?.code === -32601 || /^(?:unknown method|method not found)(?::? thread\/read)?$/.test(message)) continue;
        // 新版 thread/read 在持久记录和内存会话都不存在时返回 thread not loaded。
        const missingMessages = [`no rollout found for thread id ${threadId.toLowerCase()}`, `thread not loaded: ${threadId.toLowerCase()}`];
        if (missingMessages.some((expected) => message === expected || message.endsWith(`: ${expected}`))) missing = true;
        else uncertain = true;
      }
    }
    // 支持读取的客户端只要有一个无法确认，就保留该会话。网络/权限错误不构成失效证据。
    return missing && !uncertain;
  }

  async function checkAndHideInvalidSessions(automatic = false) {
    if (sessionHealthBusy) return;
    sessionHealthBusy = true;
    const generation = sessionHealthGeneration;
    if (!automatic) updateSessionHealthStatus("正在检查会话文件和恢复备份…");
    try {
      const observedIds = automatic ? [...invalidSessionIds] : sessionRows(true).map(localSessionHealthRowId).filter(Boolean);
      const result = await sessionHealthRequest(() => postJson("/session/health", {
        threadIds: observedIds,
        observedOnly: automatic,
      }), 60000);
      if (result.status !== "ok" || !Array.isArray(result.missingIds)) throw new Error(result.message || "检查失效会话失败");
      const missingIds = result.missingIds.filter((id) => !automatic || invalidSessionIds.has(id));
      const clients = missingIds.length ? (await sessionHealthRequest(loadAppServerRequestCandidates)).candidates.filter((client) => typeof client?.sendRequest === "function") : [];
      if (missingIds.length && !clients.length) throw new Error("无法连接 Codex 会话读取接口，请重启后再试");
      const confirmed = new Set();
      for (const [index, id] of missingIds.entries()) {
        if (generation !== sessionHealthGeneration) return;
        if (!automatic) updateSessionHealthStatus(`正在确认失效会话 ${index + 1}/${missingIds.length}…`);
        if (await nativeSessionIsMissing(id, clients)) confirmed.add(id);
      }
      // 读取原生接口期间可能发生撤销删除或恢复；隐藏前重新检查恢复来源。
      if (confirmed.size) {
        const latest = await sessionHealthRequest(() => postJson("/session/health", {
          threadIds: [...confirmed],
          observedOnly: true,
        }), 60000);
        if (latest.status !== "ok" || !Array.isArray(latest.missingIds)) throw new Error(latest.message || "无法复核恢复来源");
        const stillMissing = new Set(latest.missingIds);
        for (const id of confirmed) if (!stillMissing.has(id)) confirmed.delete(id);
      }
      if (generation !== sessionHealthGeneration) return;
      localStorage.setItem(invalidSessionStorageKey, JSON.stringify([...confirmed]));
      invalidSessionIds = confirmed;
      verifiedInvalidSessionIds = new Set(confirmed);
      applyInvalidSessionVisibility();
      if (!automatic) updateSessionHealthStatus(`已检查 ${result.scanned} 条会话记录，确认失效并隐藏 ${confirmed.size} 个。可恢复或无法确认的会话已保留。`);
    } catch (error) {
      if (generation !== sessionHealthGeneration) return;
      verifiedInvalidSessionIds.clear();
      applyInvalidSessionVisibility();
      if (!automatic) updateSessionHealthStatus(`未隐藏会话：${error?.message || String(error)}`);
    } finally {
      sessionHealthBusy = false;
      sessionHealthCheckedAt = Date.now();
      document.querySelectorAll("[data-codex-session-health-scan]").forEach((button) => { button.disabled = false; });
    }
  }

  function refreshInvalidSessionVisibility() {
    applyInvalidSessionVisibility();
    if (invalidSessionIds.size && !sessionHealthBusy && document.visibilityState !== "hidden"
        && Date.now() - sessionHealthCheckedAt > sessionHealthAutoRecheckMs
        && codexPlusBackendSettingsLoaded && codexPlusBackendSettings.enhancementsEnabled !== false) {
      void checkAndHideInvalidSessions(true);
    }
  }
  let cachedSessionRows = [];
  let cachedSessionRowsAt = 0;
  let threadIdBadgeActive = false;

  function sessionRows(forceRefresh = false) {
    const now = Date.now();
    if (!forceRefresh && now - cachedSessionRowsAt < 150) {
      cachedSessionRows = cachedSessionRows.filter((row) => row.isConnected);
      if (cachedSessionRows.length > 0) return cachedSessionRows;
    }

    cachedSessionRows = Array.from(document.querySelectorAll(selectors.sidebarThread));
    cachedSessionRowsAt = now;
    return cachedSessionRows;
  }

  function archivePageHintVisible() {
    if (window.location.href.includes("archive")) return true;
    if (document.querySelector('[data-codex-archive-page-row="true"], [data-codex-archive-delete-all]')) return true;
    const archiveNav = document.querySelector(selectors.archiveNav);
    if (archiveNav?.className?.includes?.("bg-token-list-hover-background")) return true;
    return !!Array.from(document.querySelectorAll("h1, h2, h3")).find((element) => /^(?:已归档对话|Archived threads?)$/i.test((element.textContent || "").trim()));
  }

  function archiveRowFromUnarchiveButton(button) {
    return button.closest('[data-codex-archive-page-row="true"]')
      || button.closest('[role="listitem"], [role="row"]')
      || button.closest(".flex.w-full.items-center.justify-between")
      || button.parentElement;
  }

  function archivedPageRows() {
    if (!archivePageHintVisible()) return [];
    const rows = Array.from(document.querySelectorAll("button")).filter((button) => /^(?:取消归档|Unarchive)$/i.test((button.textContent || "").trim())).map(archiveRowFromUnarchiveButton).filter(Boolean);
    rows.forEach((row) => {
      row.dataset.codexArchivePageRow = "true";
      row.setAttribute("data-codex-archive-page-row", "true");
    });
    return rows;
  }

  function archivedSessionRows() {
    if (!archivePageHintVisible()) return [];
    return sessionRows().filter((row) => row.querySelector('button[aria-label="取消归档对话"], button[aria-label="Unarchive thread" i], button[aria-label="Unarchive" i]') || /取消归档|unarchive/i.test(row.outerHTML));
  }

  function archivedRows() {
    if (!archivePageHintVisible()) return [];
    return [...archivedSessionRows(), ...archivedPageRows()];
  }

  function archivedPageVisible() {
    return archivePageHintVisible() && archivedRows().length > 0;
  }

  function isClientNewThreadId(value) {
    return /^(?:local:)?client-new-thread:/i.test(String(value || "").trim());
  }

  // 26.1215 的侧栏正式行套了 ~20 层 Radix Popover/Slot 包装才到达行组件（y/S/e6/e5/t2/em），
  // 上限放到 36 层并配列表容器边界保护，既覆盖新版组件树，又绝不跨出单行进入列表祖先（#3900）。
  const sidebarRowFiberMaxDepth = 36;

  function isSidebarListContainerProps(props) {
    if (!props || typeof props !== "object") return false;
    return "data-sidebar-archive-list" in props
      || "data-sidebar-nav-list" in props
      || "archiveListId" in props
      || "orderedItemIds" in props
      || "displayedRecentKeys" in props
      || "conversationByKey" in props
      || Array.isArray(props.keys);
  }

  function sidebarRowFiberBindingState(props, rawId) {
    if (!props || typeof props !== "object" || !rawId) return "unscoped";
    const keys = [
      props.dataAttributes?.["data-app-action-sidebar-thread-id"],
      props.sidebarThreadKey,
      props.threadKey,
      props.entry?.key,
    ].filter((value) => typeof value === "string" && value.trim());
    if (!keys.length) return "unscoped";
    return keys.every((value) => value.trim() === rawId) ? "matched" : "mismatch";
  }

  function normalizedCodexThreadUuid(value) {
    const id = String(value || "").trim().replace(/^local:/i, "");
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? id : "";
  }

  function reactConversationIdFromRow(row) {
    const rawId = row.getAttribute("data-app-action-sidebar-thread-id") || "";
    const candidates = new Map();
    let conflict = false;
    let hasPending = false;
    const recordCandidate = (value) => {
      const id = normalizedCodexThreadUuid(value);
      if (!id) return;
      const key = id.toLowerCase();
      if (!candidates.has(key)) candidates.set(key, id);
    };
    // 26.1215 新建成功后行 ID 仍保持 local:client-new-thread:<clientUuid>，但原生 Z.E 会把
    // 真实 conversationId 写入行自身的 data-sidebar-archive-thread-id 属性。
    recordCandidate(row.getAttribute("data-sidebar-archive-thread-id"));

    const fiberKey = Object.getOwnPropertyNames(row).find((key) => key.startsWith("__reactFiber$"));
    let fiber = fiberKey ? row[fiberKey] : null;
    for (let fiberDepth = 0; fiber && fiberDepth < sidebarRowFiberMaxDepth; fiberDepth += 1, fiber = fiber.return) {
      const props = fiber.memoizedProps || fiber.pendingProps;
      if (!props || typeof props !== "object") continue;
      if (isSidebarListContainerProps(props)) break;
      const binding = sidebarRowFiberBindingState(props, rawId);
      if (binding === "mismatch") {
        conflict = true;
        break;
      }
      if (props.pending || (props.entry?.pendingThreadStart && !props.entry?.conversationId)) {
        hasPending = true;
      }
      // 深层（>=16）只接受明确绑定到当前行 rawId 的组件；浅层（<16）继续兼容旧版 Codex 行结构。
      if (fiberDepth >= 16 && binding !== "matched") continue;
      recordCandidate(props.conversationId);
      recordCandidate(props.children?.props?.conversationId);
      recordCandidate(props.dataAttributes?.["data-sidebar-archive-thread-id"]);
      if (props.entry && (!props.entry.key || !rawId || props.entry.key === rawId)) {
        recordCandidate(props.entry.conversationId);
      }
      if (binding === "matched" && typeof props.href === "string"
          && !isClientNewThreadId(props.href)
          && !/(?:^|[=/])(?:local:)?client-new-thread:/i.test(props.href)) {
        const hrefMatch = props.href.match(/\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[/?#]|$)/i);
        if (hrefMatch) recordCandidate(hrefMatch[1]);
      }
    }
    if (conflict || (hasPending && candidates.size > 0) || candidates.size !== 1) return "";
    return [...candidates.values()][0];
  }

  // 侧栏展示只需要编号。正式行的属性已足够，临时行仍走原来的冲突和归属检查。
  function sessionIdentityFromRow(row) {
    const codexThreadId = row.getAttribute("data-app-action-sidebar-thread-id") || "";
    const scopedThread = codexThreadId.match(/^(.+):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i);
    const placeholderThreadId = isClientNewThreadId(codexThreadId);
    const formalId = normalizedCodexThreadUuid(codexThreadId) || scopedThread?.[2];
    if (formalId && !placeholderThreadId) return { session_id: formalId, scopedHost: scopedThread?.[1] };
    const href = row.getAttribute("href") || row.querySelector("a")?.getAttribute("href") || "";
    const idMatch = href.match(/(?:session|conversation|thread)[=/:-]([A-Za-z0-9_.-]+)/i) || href.match(/([A-Za-z0-9_-]{8,})$/);
    const fallbackId = row.getAttribute("data-session-id") || row.getAttribute("data-testid") || "";
    const hrefId = idMatch && idMatch[1];
    const canonicalHrefId = normalizedCodexThreadUuid(hrefId);
    const hrefIsTemporary = isClientNewThreadId(href)
      || isClientNewThreadId(hrefId)
      || /(?:^|[=/])(?:local:)?client-new-thread:/i.test(href);
    const resolvedPlaceholderId = placeholderThreadId && !hrefIsTemporary
      ? reactConversationIdFromRow(row)
      : "";
    const placeholderConflict = !!(canonicalHrefId && resolvedPlaceholderId
      && canonicalHrefId.toLowerCase() !== resolvedPlaceholderId.toLowerCase());
    const sessionId = placeholderThreadId
      ? (hrefIsTemporary || placeholderConflict ? "" : canonicalHrefId || resolvedPlaceholderId)
      : canonicalHrefId || codexThreadId || hrefId || fallbackId;
    return { session_id: sessionId, scopedHost: scopedThread?.[1] };
  }

  // 执行操作时重新读当前行，不跨扫描缓存主机，避免虚拟列表复用节点后误操作。
  function sessionRefFromRow(row) {
    const { session_id: sessionId, scopedHost } = sessionIdentityFromRow(row);
    const titleNode = row.querySelector(`${selectors.threadTitle}, .truncate.select-none, .truncate.text-base`);
    const rawTitle = (titleNode?.textContent || (titleNode ? "" : (row.textContent || "Untitled session")));
    const title = (titleNode ? rawTitle : rawTitle.replace(/\s*(导出|删除|移动|移出项目)(\s*(导出|删除|移动|移出项目))*$/g, "")).trim().slice(0, 160);
    return { session_id: sessionId, title, host_id: sessionHostIdFromRow(row, sessionId, scopedHost) };
  }

  function sessionHostIdFromRow(row, sessionId, scopedHost) {
    return sessionHostEvidenceFromRow(row, sessionId, scopedHost).hostId;
  }

  function sessionHostEvidenceFromRow(row, sessionId, scopedHost) {
    const hosts = new Set();
    let matchingMetadata = 0;
    let identityConflict = false;
    const add = (value) => {
      if (typeof value === "string" && value.trim()) hosts.add(value.trim());
    };
    const identity = (value) => {
      if (typeof value !== "string" || !value.trim()) return null;
      const raw = value.trim();
      if (isClientNewThreadId(raw)) return null;
      const scoped = raw.match(/^(.+):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i);
      const id = normalizedCodexThreadUuid(raw) || scoped?.[2];
      return id ? { id: id.toLowerCase(), host: scoped?.[1] } : raw === sessionId ? { id: raw, host: null } : null;
    };
    const canonicalWanted = normalizedCodexThreadUuid(sessionId);
    const wanted = canonicalWanted ? canonicalWanted.toLowerCase() : sessionId || "";
    const identities = (record) => [
      record?.conversationId,
      record?.threadId,
      record?.id,
      record?.dataAttributes?.["data-sidebar-archive-thread-id"],
    ].map(identity).filter(Boolean);
    const collect = (record) => {
      if (!record || typeof record !== "object") return;
      const ownIds = identities(record);
      const matched = ownIds.some((candidate) => candidate.id === wanted);
      const nested = [record.threadSummary, record.thread, record.target, record.entry].filter((value) => value && typeof value === "object");
      const allIds = [...ownIds, ...nested.flatMap(identities)];
      if (allIds.some((candidate) => candidate.id === wanted) && allIds.some((candidate) => candidate.id !== wanted)) {
        identityConflict = true;
        return;
      }
      if (matched) {
        matchingMetadata += 1;
        add(record.hostId);
        ownIds.forEach((candidate) => add(candidate.host));
        // 26.930 原生 sidebar 行的 {conversationId,hostId,threadSummary}：
        // hostId ?? threadSummary?.hostId。summary 没有自己的 id 时仍属于这条会话。
        if (record.threadSummary && !["conversationId", "threadId", "id"].some((key) => typeof record.threadSummary[key] === "string" && record.threadSummary[key].trim())) add(record.threadSummary.hostId);
      }
      for (const child of nested) {
        const childIds = identities(child);
        if (!childIds.some((candidate) => candidate.id === wanted)) continue;
        matchingMetadata += 1;
        add(child.hostId);
        childIds.forEach((candidate) => add(candidate.host));
      }
    };
    const rawRowId = row.getAttribute("data-app-action-sidebar-thread-id") || "";
    add(row.getAttribute("data-app-action-sidebar-thread-host-id"));
    const rowIdentity = identity(rawRowId);
    if (rowIdentity?.id === wanted) add(scopedHost || rowIdentity.host);
    // 只接受同一条会话的成对身份。原生 locator 为 {hostId,threadId}，
    // sidebarThreadRow 为 {hostId,id}；bare UUID 或不相关祖先的 hostId 都不说明归属。
    const fiberKey = Object.getOwnPropertyNames(row).find((key) => key.startsWith("__reactFiber$"));
    let fiber = fiberKey ? row[fiberKey] : null;
    for (let depth = 0; fiber && depth < sidebarRowFiberMaxDepth; depth += 1, fiber = fiber.return) {
      if (isSidebarListContainerProps(fiber.memoizedProps || fiber.pendingProps)) break;
      for (const props of [fiber.pendingProps, fiber.memoizedProps, fiber.pendingProps?.children?.props, fiber.memoizedProps?.children?.props]) {
        if (sidebarRowFiberBindingState(props, rawRowId) === "mismatch") continue;
        collect(props);
      }
    }
    const conflict = identityConflict || hosts.size > 1;
    return {
      hostId: !conflict && hosts.size === 1 ? [...hosts][0] : null,
      reason: conflict ? "conflicting" : hosts.size === 1 ? "resolved" : "unknown",
      hostCount: hosts.size,
      matchingMetadata,
    };
  }

  if (window.__CODEX_PLUS_TEST_SESSION_REF__) {
    window.__codexPlusSessionRefTest = {
      fromRow: sessionRefFromRow,
    };
  }

  // 注册数据跨重注入保留；只存弱引用，不缓存会重建的 sidebar DOM。
  const codexNativeHostClients = window.__codexPlusNativeHostClients instanceof Map
    ? window.__codexPlusNativeHostClients
    : (window.__codexPlusNativeHostClients = new Map());
  const codexNativeHostClientLimit = 32;

  function bindNativeHostClient(hostId, client, getterBound = false) {
    if (typeof hostId !== "string" || !hostId.trim() || !client || typeof client.sendRequest !== "function") return false;
    hostId = hostId.trim();
    if (typeof client.hostId === "string" && client.hostId !== hostId) return false;
    if (!getterBound && client.hostId !== hostId) return false;
    codexNativeHostClients.delete(hostId);
    codexNativeHostClients.set(hostId, {
      hostId, getterBound,
      ref: typeof WeakRef === "function" ? new WeakRef(client) : { deref: () => client },
    });
    while (codexNativeHostClients.size > codexNativeHostClientLimit) {
      codexNativeHostClients.delete(codexNativeHostClients.keys().next().value);
    }
    return true;
  }

  function registerNativeHostClient(client) {
    try {
      // 已安装客户端的 RequestClient 构造器把 hostId 绑定到 dispatcher。
      // 普通 HTTP/IPC duck-type sendRequest 对象不能充当这个删除客户端。
      if (!Function.prototype.toString.call(client?.constructor).includes(codexAppServerClientCaptureMarker)) return false;
      return bindNativeHostClient(client.hostId, client);
    } catch { return false; }
  }

  function nativeHostClient(hostId) {
    const entry = codexNativeHostClients.get(hostId);
    const client = entry?.ref?.deref();
    // AppScope 的 forHost RPC proxy 每次操作现取，避免跨账号/树重建复用旧 scope。
    if (entry?.getterBound) return null;
    if (!client || client.disposed === true || (typeof client.hostId === "string" && client.hostId !== hostId)
        || (!entry.getterBound && client.hostId !== hostId)) {
      codexNativeHostClients.delete(hostId);
      return null;
    }
    return client;
  }

  async function discoverNativeHostClient(ref) {
    // 原生 DeleteThreadDialog 的实装：getter(scope, hostId).sendRequest("thread/delete", {threadId})。
    // getter 读取 AppScope 的 manager RPC，再 forHost(hostId)。只接受这个已验证的签名。
    const module = await loadOptionalCodexAppModule("app-shared-");
    const values = Object.values(module || {});
    const getters = values.filter((value) => {
      if (typeof value !== "function") return false;
      let source = "";
      try {
        source = Function.prototype.toString.call(value);
      } catch {
        return false;
      }
      if (!/\.forHost\(/.test(source)) return false;
      if (source.includes("AppServerManager RPC is not connected")) return true;
      // 26.1201（rspack）：getter(scope, hostId) 先 forHost，失败时报 unavailable for hostId，返回跨进程 RPC stub。
      // 模块袋里还有别的大函数带这句报错，按参数个数和体量收窄，避免盲调。
      return value.length === 2 && source.length < 4000
        && source.includes("AppServerManager RPC is unavailable for hostId:");
    });
    if (!getters.length) return null;
    for (const row of sessionRows(true)) {
      const rowRef = sessionRefFromRow(row);
      if (rowRef.session_id !== ref.session_id || rowRef.host_id !== ref.host_id) continue;
      const fiberKey = Object.getOwnPropertyNames(row).find((key) => key.startsWith("__reactFiber$"));
      let fiber = fiberKey ? row[fiberKey] : null;
      for (let depth = 0; fiber && depth < sidebarRowFiberMaxDepth; depth += 1, fiber = fiber.return) {
        let hook = fiber.memoizedState;
        for (let index = 0; hook && index < 64; index += 1, hook = hook.next) {
          const scope = Array.isArray(hook.memoizedState) ? hook.memoizedState[0] : hook.memoizedState?.current;
          if (!scope || typeof scope.get !== "function" || !values.includes(scope.scope)) continue;
          for (const getter of getters) {
            try {
              const client = getter(scope, ref.host_id);
              if (bindNativeHostClient(ref.host_id, client, true)) return client;
            } catch {}
          }
        }
      }
    }
    return null;
  }

  function deletePayloadHost(payload) {
    if (!payload || typeof payload !== "object") return null;
    const parse = (value) => typeof value === "string" && value.trim() ? value.trim() : null;
    const snake = parse(payload?.host_id);
    const camel = parse(payload?.hostId);
    if (payload && "host_id" in payload && "hostId" in payload && snake !== camel) return null;
    return snake || camel;
  }

  async function deleteRemoteSession(ref) {
    const failed = (message) => ({ status: "failed", session_id: ref.session_id, message, undo_token: null, backup_path: null });
    if (!ref.host_id || ref.host_id === "local" || !normalizedCodexThreadUuid(ref.session_id)) {
      return failed("无法安全确定远端会话归属，未进行本地删除");
    }
    try {
      let client = null;
      try { client = await discoverNativeHostClient(ref); } catch {}
      client = client || nativeHostClient(ref.host_id);
      if (!client) return failed("当前未找到对应主机的原生删除客户端；请使用 Codex 原生删除，未进行本地回退");
      const result = await client.sendRequest("thread/delete", { threadId: ref.session_id });
      if (result?.error || result?.status === "failed") throw new Error("native deletion failed");
      // 原生 thread/deleted 通知由同 host manager 清理缓存；这里不碰本地库或伪造 undo。
      return { status: "server_deleted", session_id: ref.session_id, message: "远端任务及子任务已永久删除，无法撤销", undo_token: null, backup_path: null };
    } catch {
      return failed("远端删除结果未确认，未进行本地回退；请先刷新远端状态再决定是否重试");
    }
  }

  if (window.__CODEX_PLUS_TEST_SESSION_REF__) {
    Object.assign(window.__codexPlusSessionRefTest, {
      registerNativeHostClient, deleteRemoteSession, deletePayloadHost,
    });
  }

  function threadIdBadgeTitleNode(row) {
    return row.querySelector(`${selectors.threadTitle}, .truncate.select-none, .truncate.text-base`);
  }

  function padThreadIdBadgePart(value) {
    return String(value).padStart(2, "0");
  }

  function threadIdBadgeCreatedAt(sessionId) {
    const timestampMs = uuidV7TimestampMs(sessionId);
    const minReasonableMs = Date.UTC(2020, 0, 1);
    const maxReasonableMs = Date.now() + 366 * 24 * 60 * 60 * 1000;
    if (!timestampMs || timestampMs < minReasonableMs || timestampMs > maxReasonableMs) return null;
    return new Date(timestampMs);
  }

  function formatThreadIdBadgeCreatedAt(date) {
    if (!(date instanceof Date) || Number.isNaN(date.getTime())) return "";
    return `${padThreadIdBadgePart(date.getMonth() + 1)}-${padThreadIdBadgePart(date.getDate())} ${padThreadIdBadgePart(date.getHours())}:${padThreadIdBadgePart(date.getMinutes())}`;
  }

  function threadIdBadgeMeta(sessionId) {
    const id = sessionKey(sessionId);
    const compact = id.replaceAll("-", "");
    const shortId = compact.slice(0, 8);
    const createdAt = threadIdBadgeCreatedAt(sessionId);
    const createdLabel = formatThreadIdBadgeCreatedAt(createdAt);
    return {
      id,
      shortId,
      createdAt,
      label: shortId ? `[${shortId}${createdLabel ? ` ${createdLabel}` : ""}]` : "",
    };
  }

  // issue #2180：过去这里把官方 React 管理的标题节点塞进自建的 wrapper 里
  // （parent.insertBefore(wrapper, titleNode) + wrapper.appendChild(titleNode)）。
  // 标题节点一旦被搬走，React 的移除链路就会对着自己记录的旧父节点做
  // removeChild，抛 `NotFoundError: The node to be removed is not a child of this node`。
  // 新建对话几分钟后标题从临时名转正式名、侧栏重排时正好命中，页面直接进错误页。
  // 现在不搬动任何 React 节点：徽章作为 titleNode 的**兄弟**插在它前面，
  // 行的 flex 布局本来就按顺序排（徽章自带 flex:0 0 auto + margin-right）。
  function threadIdBadgeInsertBefore(titleNode) {
    return titleNode?.parentElement || titleNode?.parentNode || null;
  }

  // 存量数据清理：旧版留下的 wrapper 需要还原一次，否则标题会一直被困在里面。
  // 只做还原，不再新建任何 wrapper。
  function unwrapThreadIdBadgeWrappers(root = document) {
    root.querySelectorAll?.('[data-codex-thread-id-badge-wrap="true"]').forEach((wrapper) => {
      const parent = wrapper.parentElement;
      if (!parent) return;
      while (wrapper.firstChild) parent.insertBefore(wrapper.firstChild, wrapper);
      wrapper.remove();
    });
  }

  function removeThreadIdBadges(root = document) {
    root.querySelectorAll?.(`.${threadIdBadgeClass}`).forEach((badge) => badge.remove());
    unwrapThreadIdBadgeWrappers(root);
    const rows = root.matches?.(selectors.sidebarThread) ? [root] : Array.from(root.querySelectorAll?.(selectors.sidebarThread) || []);
    rows.forEach((row) => {
      delete row.dataset.codexThreadIdBadge;
      delete row.dataset.codexThreadIdBadgeVersion;
    });
  }

  function installThreadIdBadge(row) {
    const ref = sessionIdentityFromRow(row);
    if (!ref.session_id) {
      removeThreadIdBadges(row);
      return;
    }
    const meta = threadIdBadgeMeta(ref.session_id);
    const titleNode = threadIdBadgeTitleNode(row);
    if (!meta.label || !titleNode) {
      removeThreadIdBadges(row);
      return;
    }

    // 旧 wrapper 先还原，保证 badge 与 titleNode 在同一个父节点下做兄弟。
    unwrapThreadIdBadgeWrappers(row);

    const parent = threadIdBadgeInsertBefore(titleNode);
    if (!parent) return;

    let badge = row.querySelector(`.${threadIdBadgeClass}`);
    if (!badge || badge.parentElement !== parent) {
      badge?.remove();
      badge = document.createElement("span");
      badge.className = threadIdBadgeClass;
      badge.setAttribute("data-codex-plus-ext", "builtin-thread-id-badge");
      // 只插自己的节点，不碰官方节点。
      parent.insertBefore(badge, titleNode);
    }

    badge.dataset.codexThreadIdBadgeVersion = codexThreadIdBadgeVersion;
    if (badge.textContent !== meta.label) badge.textContent = meta.label;
    const fullTitle = meta.createdAt
      ? `${meta.label}\nSession ID: ${meta.id}\nCreated: ${meta.createdAt.toLocaleString()}`
      : `${meta.label}\nSession ID: ${meta.id}`;
    badge.setAttribute("title", fullTitle);
    badge.setAttribute("aria-label", fullTitle);
    row.dataset.codexThreadIdBadge = meta.label;
    row.dataset.codexThreadIdBadgeVersion = codexThreadIdBadgeVersion;
  }

  function refreshThreadIdBadges() {
    if (!codexPlusSettings().threadIdBadge) {
      if (threadIdBadgeActive) {
        removeThreadIdBadges();
        threadIdBadgeActive = false;
      }
      return;
    }
    threadIdBadgeActive = true;
    sessionRows().forEach(installThreadIdBadge);
  }

  function codexPlusDiagnosticPayload(event, detail) {
    return {
      event,
      detail: detail || {},
      helperBase,
      hasBridge: !!window.__codexSessionDeleteBridge,
      location: window.location?.href || "",
      userAgent: navigator.userAgent || "",
      timestamp: new Date().toISOString(),
    };
  }

  async function sendCodexPlusDiagnostic(event, detail) {
    const payload = codexPlusDiagnosticPayload(event, detail);
    if (window.__CODEX_PLUS_TEST_SERVICE_TIER__) {
      window.__codexPlusServiceTierTestDiagnostics = window.__codexPlusServiceTierTestDiagnostics || [];
      window.__codexPlusServiceTierTestDiagnostics.push(payload);
      return;
    }
    if (window.__codexSessionDeleteBridge) {
      try {
        const response = await window.__codexSessionDeleteBridge("/diagnostics/log", payload);
        if (response?.status === "ok") return;
      } catch (_) {}
    }
    const body = JSON.stringify(payload);
    try {
      if (navigator.sendBeacon) {
        const blob = new Blob([body], { type: "application/json" });
        if (navigator.sendBeacon(`${helperBase}/diagnostics/log`, blob)) return;
      }
    } catch (_) {}
    fetch(`${helperBase}/diagnostics/log`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      keepalive: true,
    }).catch(() => {});
  }

  sendCodexPlusDiagnostic("script_loaded", {
    version: codexPlusVersion,
    build: codexPlusBuild,
  });

  function locationThreadId() {
    const source = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    const match = source.match(/(?:session|conversation|thread)(?:\/|=|:|-)([A-Za-z0-9_.-]+)/i)
      || source.match(/\/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})(?:[/?#]|$)/)
      || source.match(/\/([A-Za-z0-9_-]{24,})(?:[/?#]|$)/);
    return match ? decodeURIComponent(match[1]) : "";
  }

  function validThreadScrollSessionKey(sessionId) {
    const key = sessionKey(sessionId);
    if (!key || key === "__proto__" || key === "prototype" || key === "constructor") return "";
    return /^[A-Za-z0-9_.-]{8,128}$/.test(key) ? key : "";
  }

  function currentSessionRef() {
    const currentId = locationThreadId();
    const currentIdentity = normalizedCodexThreadUuid(currentId) || currentId;
    for (const row of sessionRows()) {
      // 只跳过 isCurrentSessionRow 一定拒绝的行，避免读整列标题和 React 主机元数据。
      // 远端、草稿及旧版无 id 行仍走完整解析，不能仅凭路由推断主机。
      const active = row.getAttribute("data-app-action-sidebar-thread-active");
      if (active === "false") continue;
      if (!currentIdentity && active !== "true") {
        const aria = row.getAttribute("aria-current");
        if (aria !== "page" && aria !== "true") continue;
      }
      if (currentIdentity) {
        const id = normalizedCodexThreadUuid(row.getAttribute("data-app-action-sidebar-thread-id"));
        if (id && id !== currentIdentity) continue;
      }
      const ref = sessionRefFromRow(row);
      if (ref.session_id && isCurrentSessionRow(row, ref)) return ref;
    }
    return { session_id: currentId, title: "" };
  }

  function releaseThreadScrollControl() {
    const runtime = window.__codexThreadScrollRuntime;
    const originals = window.__codexThreadScrollOriginals;
    const pendingSync = window.__codexThreadScrollSyncPending;
    if (!runtime && !originals && !window.__codexThreadScrollHandlers && !pendingSync) return;

    window.__codexThreadScrollRestoreRevision = (window.__codexThreadScrollRestoreRevision || 0) + 1;
    window.__codexThreadScrollSyncRevision = (window.__codexThreadScrollSyncRevision || 0) + 1;
    clearTimeout(window.__codexThreadScrollSaveTimer);
    window.__codexThreadScrollSaveTimer = null;
    for (const key of ["__codexThreadScrollRestoreTimers", "__codexThreadScrollSyncTimers"]) {
      (window[key] || []).forEach(clearTimeout);
      window[key] = [];
    }
    if (runtime?.scrollListener) {
      // 旧监听可能挂在窗口，也可能挂在已卸载的会话节点。
      window.removeEventListener("scroll", runtime.scrollListener, true);
      runtime.activeScroller?.removeEventListener?.("scroll", runtime.scrollListener, true);
    }
    for (const [type, key] of [
      ["wheel", "__codexThreadScrollWheelIntentHandler"],
      ["touchmove", "__codexThreadScrollTouchIntentHandler"],
      ["keydown", "__codexThreadScrollKeyIntentHandler"],
      ["pointerdown", "__codexThreadScrollPointerIntentHandler"],
      ["pointerdown", "__codexThreadScrollNavigationHandler"],
      ["click", "__codexThreadScrollClickNavigationHandler"],
      ["keydown", "__codexThreadScrollKeyboardHandler"],
      ["visibilitychange", "__codexThreadScrollVisibilityHandler"],
    ]) {
      if (window[key]) document.removeEventListener(type, window[key], true);
      delete window[key];
    }
    for (const [type, key] of [
      ["popstate", "__codexThreadScrollPopStateHandler"],
      ["hashchange", "__codexThreadScrollHashChangeHandler"],
    ]) {
      if (window[key]) window.removeEventListener(type, window[key], true);
      delete window[key];
    }
    for (const [owner, method, key, wrapper] of [
      [Element.prototype, "scrollTo", "elementScrollTo", "codexThreadScrollGuardedScrollTo"],
      [Element.prototype, "scroll", "elementScroll", "codexThreadScrollGuardedScroll"],
      [Element.prototype, "scrollBy", "elementScrollBy", "codexThreadScrollGuardedScrollBy"],
      [Element.prototype, "scrollIntoView", "scrollIntoView", "codexThreadScrollGuardedScrollIntoView"],
      [window, "scrollTo", "windowScrollTo", "codexThreadScrollGuardedWindowScrollTo"],
      [window, "scroll", "windowScroll", "codexThreadScrollGuardedWindowScroll"],
      [window, "scrollBy", "windowScrollBy", "codexThreadScrollGuardedWindowScrollBy"],
      [history, "pushState", "history_pushState", "codexThreadScrollPatchedHistory"],
      [history, "replaceState", "history_replaceState", "codexThreadScrollPatchedHistory"],
    ]) {
      if (typeof originals?.[key] === "function" && owner[method]?.name === wrapper) {
        owner[method] = originals[key];
      }
    }
    delete window.__codexThreadScrollHandlers;
    delete window.__codexThreadScrollOriginals;
    delete window.__codexThreadScrollRuntime;
    delete window.__codexThreadScrollProgrammaticGuardInstalled;
    delete window.__codexThreadScrollRouteHooksInstalled;
    delete window.__codexThreadScrollUserIntentInstalled;
    window.__codexThreadScrollSyncPending = false;
    // 旧版未保存零延时同步任务的句柄，等它退出后再解绑一次。
    if (pendingSync) setTimeout(releaseThreadScrollControl, 0);
  }

  releaseThreadScrollControl();

  async function postJson(path, payload) {
    if (path === "/delete") {
      const hostId = deletePayloadHost(payload);
      if (!hostId) return { status: "failed", message: "无法确定会话主机归属，未删除", session_id: payload?.session_id || "" };
      if (hostId !== "local") return deleteRemoteSession({ ...payload, host_id: hostId });
    }
    async function fetchBackendStatusFromHelper(path, payload) {
      const controller = typeof AbortController === "function" ? new AbortController() : null;
      const timeoutId = setTimeout(() => controller?.abort(), 2000);
      try {
        const response = await fetch(`${helperBase}${path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload || {}),
          ...(controller ? { signal: controller.signal } : {}),
        });
        return await response.json();
      } catch (error) {
        return {
          status: "failed",
          message: error?.name === "AbortError" ? "后端检查超时" : "未连接",
          timeout: error?.name === "AbortError",
        };
      } finally {
        clearTimeout(timeoutId);
      }
    }
    if (!window.__codexSessionDeleteBridge) {
      recordCodexPlusBridgeFailure();
      if (path === "/backend/status") {
        return await fetchBackendStatusFromHelper(path, payload);
      }
      sendCodexPlusDiagnostic("bridge_missing_for_route", { path });
      return { status: "failed", message: "桥接不可用，请重启启动器" };
    }
    function bridgeWithBackendTimeout(path, payload) {
      let request;
      try {
        request = window.__codexSessionDeleteBridge(path, payload);
      } catch (error) {
        recordCodexPlusBridgeFailure();
        return Promise.resolve({ status: "failed", message: error?.message || "未连接" });
      }
      return withBackendTimeout(request);
    }
    try {
      if (path === "/backend/status") {
        const result = await bridgeWithBackendTimeout(path, payload);
        if (result?.status === "ok") {
          recordCodexPlusBridgeSuccess();
          return result;
        }
        recordCodexPlusBridgeFailure();
        if (result?.timeout) {
          // 超时也要记 lastAttemptAt：15 秒内的尝试视为桥还活着，
          // 避免页面忙碌时被看门狗误判为桥已死而重复注入整份脚本（issue #2169 / #2274）。
          recordCodexPlusBridgeAttempt();
          sendCodexPlusDiagnostic("backend_bridge_timeout", { path });
        }
        const fallback = await fetchBackendStatusFromHelper(path, payload);
        if (fallback?.status === "ok") {
          sendCodexPlusDiagnostic("backend_status_bridge_failed_http_fallback_ok", {
            path,
            httpStatus: 200,
            responseStatus: fallback.status || "",
          });
          return fallback;
        }
        sendCodexPlusDiagnostic("backend_status_bridge_and_http_failed", {
          path,
          errorName: "",
          errorMessage: "",
        });
        return fallback;
      }
      const bridgeResult = await window.__codexSessionDeleteBridge(path, payload);
      if (bridgeResult?.transportFailed) recordCodexPlusBridgeFailure();
      else recordCodexPlusBridgeSuccess();
      return bridgeResult;
    } catch (error) {
      recordCodexPlusBridgeFailure();
      sendCodexPlusDiagnostic("bridge_call_failed", {
        path,
        errorName: error?.name || "",
        errorMessage: error?.message || String(error),
      });
      if (path === "/backend/status") {
        const fallback = await fetchBackendStatusFromHelper(path, payload);
        if (fallback?.status === "ok") {
          sendCodexPlusDiagnostic("backend_status_bridge_failed_http_fallback_ok", {
            path,
            httpStatus: 200,
            responseStatus: fallback.status || "",
          });
          return fallback;
        }
        sendCodexPlusDiagnostic("backend_status_bridge_and_http_failed", {
          path,
          errorName: error?.name || "",
          errorMessage: error?.message || String(error),
        });
        return fallback;
      }
      throw error;
    }
  }

  function downloadMarkdownFallback(filename, markdown) {
    if (!filename || typeof markdown !== "string") {
      throw new Error("导出结果不完整");
    }
    const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function saveMarkdown(filename, markdown) {
    if (!filename || typeof markdown !== "string") {
      throw new Error("导出结果不完整");
    }
    if (typeof window.showSaveFilePicker !== "function") {
      downloadMarkdownFallback(filename, markdown);
      return { status: "saved" };
    }
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: filename,
        types: [{
          description: "Markdown",
          accept: { "text/markdown": [".md", ".markdown"] },
        }],
      });
      const writable = await handle.createWritable();
      await writable.write(markdown);
      await writable.close();
      return { status: "saved" };
    } catch (error) {
      if (error?.name === "AbortError") {
        return { status: "cancelled", message: "导出已取消" };
      }
      throw error;
    }
  }

  let codexStateApiPromise = null;
  let chatsSortInFlight = false;
  let chatsSortSignature = "";
  let chatsSortLastFetchAt = 0;

  function codexStateApiFromModule(module, assetPrefix = "") {
    if (assetPrefix.startsWith("vscode-api-")) {
      return typeof module?.n === "function" ? module.n : null;
    }
    if (assetPrefix.startsWith("app-initial-")) {
      return typeof module?.qut === "function" ? module.qut : null;
    }
    if (assetPrefix.startsWith("app-shared-")) {
      return codexStateCallByCapability(module);
    }
    return null;
  }

  // issue #2399：26.930 起 state API 随 AppServerRequestClient 一起搬进 app-shared-*，
  // 而这批产物每次构建都会重排压缩导出名（旧版是 qut），按字面量取必然落空。
  // 改成按能力找：函数源码里带 get-global-state / set-global-state 的就是它。
  function codexStateCallByCapability(module) {
    const values = module && typeof module === "object" ? Object.values(module) : [];
    return values.find((candidate) => {
      if (typeof candidate !== "function") return false;
      let source = "";
      try {
        source = String(candidate);
      } catch {
        return false;
      }
      return source.includes("get-global-state")
        && source.includes("set-global-state")
        && source.includes("params");
    }) || null;
  }

  // 把宿主服务包成旧版状态 API 的调用形状：call(method, { params: { key, value } })。
  // 宿主服务的成员是 RPC stub，返回的操作对象可能带 Symbol.dispose，用完释放。
  function codexStateCallFromHostServices(host) {
    const state = host?.applicationState;
    const settings = host?.settings;
    if (typeof state?.read !== "function" || typeof state?.write !== "function") return null;
    const settle = async (operation) => {
      try {
        return await operation;
      } finally {
        try { operation?.[Symbol.dispose]?.(); } catch {}
      }
    };
    return async (method, request) => {
      const key = request?.params?.key;
      const value = request?.params?.value;
      switch (method) {
        case "get-global-state":
          return await settle(state.read(key));
        case "set-global-state":
          return await settle(state.write(key, value));
        case "get-setting": {
          const all = await settle(settings.readAll());
          return { value: all?.values?.[key] };
        }
        case "set-setting":
          return await settle(settings.write(key, value));
        default:
          throw new Error(`Codex 宿主服务不支持状态方法 ${method}`);
      }
    };
  }

  async function codexStateApi() {
    codexStateApiPromise = codexStateApiPromise || (async () => {
      const errors = [];
      // 前三项是历史前缀（列表字面量本身是契约的一部分，不要改写）；
      // app-shared- 是 26.930+ 的新位置，靠内容识别，不依赖压缩导出名。
      for (const assetPrefix of [...["vscode-api-", "app-initial-"], "app-shared-"]) {
        try {
          const api = await loadCodexAppModule(assetPrefix);
          const call = codexStateApiFromModule(api, assetPrefix);
          if (typeof call === "function") return call;
          errors.push(`${assetPrefix}: state export unavailable`);
        } catch (error) {
          errors.push(`${assetPrefix}: ${error?.message || String(error)}`);
        }
      }
      // rspack 版（26.1201+）不再有 get-global-state 状态函数，全局状态改由宿主服务
      // applicationState 读写（原生同样是 read(key) -> { value }、write(key, value) -> { success }）。
      try {
        const call = codexStateCallFromHostServices(await codexHostServices());
        if (call) return call;
        errors.push("host services: applicationState unavailable");
      } catch (error) {
        errors.push(`host services: ${error?.message || String(error)}`);
      }
      throw new Error(`Codex 状态 API 不可用 (${errors.join("; ")})`);
    })();
    return await codexStateApiPromise;
  }

  async function codexStateCall(method, params) {
    const call = await codexStateApi();
    return await call(method, params);
  }

  async function getCodexGlobalState(key) {
    const result = await codexStateCall("get-global-state", { params: { key } });
    return result && Object.prototype.hasOwnProperty.call(result, "value") ? result.value : result;
  }
