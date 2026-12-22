  /**
   * 这个节点是不是 Codex++ 自己（或拓展）的 UI。
   *
   * 内置选择器写在这里；拓展通过注册中心登记的选择器走 isCodexPlusExtensionNode，
   * 那边已把选择器合并成一个串并在 Set 变化时重建缓存，所以这里每次调用只多一次
   * closest()，不会因为拓展数量增长而线性变慢。
   */
  function isExtensionUiNode(node) {
    if (!node?.closest) return false;
    if (node.closest(`[data-codex-plus-ext], .${actionGroupClass}, .${moreMenuClass}, .${actionTooltipClass}, .codex-delete-toast, .codex-delete-confirm-overlay, .codex-plus-modal-overlay, .${codexPlusPageClass}, #${codexPlusSidebarNavId}, #${codexPlusRailNavId}, #${codexPlusRailExtensionsId}, #${codexPlusRailSponsorId}, #${codexPlusRailProviderId}, #${codexPlusRailRemoteId}, #${codexPlusRailWeixinId}, #${codexPlusRailTasksId}, #${codexPlusRailNavId} > button, #${codexPlusRailExtensionsId} > button, #${codexPlusRailSponsorId} > button, .${codexServiceTierBadgeClass}, .${sessionShareButtonClass}, .codex-zed-remote-button, .codex-zed-remote-toast, #codex-plus-menu, #${capacityAutoRetryChipId}`)) {
      return true;
    }
    return isCodexPlusExtensionNode(node);
  }

  function scanRelevantSelector() {
    return [
      selectors.sidebarThread,
      ...(typeof codexPlusIsWindowsPlatform !== "undefined" && codexPlusIsWindowsPlatform ? ['[role="dialog"] input[aria-label]', '[role="dialog"][data-codex-plus-project-form]'] : []),
      '[data-app-action-sidebar-section-heading="Chats"]',
      '[data-app-action-sidebar-section-heading="Projects"]',
      '[data-codex-archive-page-row="true"]',
      "[data-codex-archive-delete-all]",
      '[data-message-author-role]',
      '[data-testid="conversation-turn"]',
      '[data-content-search-turn-key]',
      '[data-tab-id^="sidechat:"]',
      '[class*="user-message"]',
      '[class*="UserMessage"]',
      selectors.conversationViewScrollContainer,
      selectors.conversationViewFooter,
      "[data-codex-composer-root]",
      '[role="menu"], [role="dialog"], [role="listbox"]',
      ".composer-footer",
      '.thread-composer-column aside',
      '.thread-composer-column button[data-composer-navigation-target="reasoning"]',
      selectors.appHeader,
      selectors.archiveNav,
      selectors.pluginNavButton,
      'aside.app-shell-left-panel nav',
      'nav[aria-label="聊天历史记录"]',
      'nav[aria-label="Chat history"]',
      '.sidebar-navigation[style*="--sidebar-customization-row-count"]',
      '[role="menuitem"][data-sidebar-destination]',
      'nav[data-app-navigation-rail]',
      // 审批卡片出现时补上拓展的 approval 插槽。
      "[data-codex-approval-surface]",
      // Codex 设置页导航出现时补上 settings.nav 插槽。
      "[data-settings-panel-slug]",
      ...(codexPluginMarketplacePatchEnabled() ? [selectors.disabledInstallButton] : []),
    ].join(", ");
  }

  function nodeSelfOrAncestorMatchesScanRelevance(node) {
    if (node.nodeType !== 1) return false;
    if (isExtensionUiNode(node)) return false;
    const relevantSelector = scanRelevantSelector();
    return !!node.closest?.(relevantSelector) ||
      nodeOrAncestorLooksLikeCodexUserBubble(node);
  }

  function isScanRelevantNode(node) {
    if (node.nodeType !== 1) return false;
    if (isExtensionUiNode(node)) return false;
    return nodeSelfOrAncestorMatchesScanRelevance(node) || !!node.querySelector?.(scanRelevantSelector()) || nodeLooksLikeCodexUserBubble(node);
  }

  function isChatContentMutation(mutation) {
    const target = mutation.target?.nodeType === 3 ? mutation.target.parentElement : mutation.target;
    if (!target?.closest?.('[data-message-author-role], [data-testid="conversation-turn"], [data-content-search-turn-key], main .prose')) return false;
    const boundaries = `${selectors.conversationViewScrollContainer}, ${selectors.conversationViewFooter}, [data-codex-composer-root], [data-message-author-role], [data-testid="conversation-turn"], [data-content-search-turn-key], [role="menu"], [role="dialog"], [role="listbox"]`;
    return ![...mutation.addedNodes, ...mutation.removedNodes].some((node) => node.nodeType === 1
      && (node.matches?.(boundaries) || node.querySelector?.(boundaries)));
  }

  function isComposerContentMutation(mutation) {
    const target = mutation.target?.nodeType === 3 ? mutation.target.parentElement : mutation.target;
    if (!target?.closest?.('[contenteditable="true"], textarea, input, .ProseMirror')) return false;
    // 输入框重建仍要安装增强；组词和文字编辑不需要刷新会话、菜单或侧栏。
    return ![...mutation.addedNodes, ...mutation.removedNodes].some((node) => node.nodeType === 1
      && node.matches?.('[contenteditable="true"], textarea, input, [role="menu"], [role="dialog"], [role="listbox"]'));
  }

  function isVirtualizedTurnMutation({ type, target, addedNodes, removedNodes, attributeName }) {
    if (!target.closest?.(".thread-scroll-container")) return false;
    const turn = "[data-measured-turn], [data-virtualized-turn], [data-turn-key]";
    const withinTurn = target.closest(turn);
    if (type !== "childList") return !!withinTurn && attributeName !== "data-above-composer-conversation-id";
    const nodes = [...addedNodes, ...removedNodes].filter((node) => node.nodeType === 1);
    if (!withinTurn && (!nodes.length || !nodes.every((node) => node.matches(turn)))) return false;
    // 审批与嵌入式输入区仍可能需要全局注册的动作。
    const controls = "[data-codex-approval-surface], .composer-footer, [data-above-composer-conversation-id]";
    return !target.closest(controls) && !nodes.some((node) => node.matches(controls) || node.querySelector(controls));
  }

  function shouldScheduleScan(mutations) {
    if (!mutations) return true;
    return mutations.some((mutation) => {
      // 挂卸原生回合和展开其输出不需要再扫侧栏；消息插槽有自己的对话区观察器。
      if (isVirtualizedTurnMutation(mutation)) return false;
      if (isComposerContentMutation(mutation) || isChatContentMutation(mutation)) return false;
      const target = mutation.target;
      if (isExtensionUiNode(target)) return false;
      const changedNodes = [...Array.from(mutation.addedNodes), ...Array.from(mutation.removedNodes)];
      const changedElements = changedNodes.filter((node) => node.nodeType === 1);
      // 我们自己插入的节点挂在 Codex 的容器里，而容器本身是 scan-relevant，
      // 于是「写入 → 观察到自己的写入 → 200ms 后再 scan → 再写入」形成自喂循环，
      // 空闲时也每秒全量扫描五次，macOS 上足以吃满一个核（issue #1960）。
      // 一次变更如果只动了我们自己的 UI，就不该再排一次 scan。
      if (changedElements.length && changedElements.every(isExtensionUiNode)) return false;
      if (target?.nodeType === 1 && nodeSelfOrAncestorMatchesScanRelevance(target)) return true;
      return changedElements.some((node) => isScanRelevantNode(node));
    });
  }

  let lastSidebarScrollAt = -Infinity;
  let sidebarScanDeadline = 0;
  // 独立于只读轮询开关，供同一构建在不同 GPU 上采集侧栏对照。
  const optimizeSidebarScroll = window.__CODEX_PLUS_SIDEBAR_SCROLL_OPTIMIZATION__ !== false;
  function sidebarRowContentOnly(mutations) {
    return optimizeSidebarScroll && mutations?.length > 0 && mutations.every(({ type, target }) =>
      type === "childList" && target?.closest?.(selectors.sidebarThread));
  }
  function onSidebarScroll(event) {
    if (!document.hidden && event.target?.closest?.(selectors.sidebarScrollRoot)) lastSidebarScrollAt = Date.now();
  }

  function runScheduledScan() {
    clearTimeout(window.__codexSessionDeleteScanTimer);
    window.__codexSessionDeleteScanTimer = null;
    if (document.hidden || codexPlusScanComposing) {
      window.__codexSessionDeleteScanPending = false;
      return;
    }
    // 只合并滚动期间现有会话行内的悬停 / 标题变化。持续滚动也有上限，保留拓展的完整扫描。
    if (sidebarScanDeadline) {
      const remaining = Math.min(sidebarScanDeadline, lastSidebarScrollAt + 120) - Date.now();
      if (remaining > 0) {
        window.__codexSessionDeleteScanTimer = setTimeout(runScheduledScan, remaining);
        return;
      }
      sidebarScanDeadline = 0;
    }
    window.__codexSessionDeleteScanPending = false;
    const work = codexPlusPendingScanWork;
    codexPlusPendingScanWork = {};
    scan(work);
    if (typeof codexPlusRefreshInjectedLocale === "function" && codexPlusUiWantsTranslation()) {
      codexPlusRefreshInjectedLocale();
    }
  }

  const codexPlusAllScanWork = { sidebar: true, conversation: true, menus: true, shell: true, models: true };
  let codexPlusPendingScanWork = {};
  let codexPlusDeferredScanWork = {};
  let codexPlusDeferredScanFrame = 0;
  let codexPlusScanRevision = 0;
  let codexPlusScanDisposed = false;
  let codexPlusScanComposing = false;

  function scanWorkForMutations(mutations) {
    if (!mutations) return { ...codexPlusAllScanWork };
    const work = {};
    const sidebar = `${selectors.sidebarThread}, aside.app-shell-left-panel, nav[data-app-navigation-rail], [data-codex-archive-page-row]`;
    const conversation = `${selectors.conversationViewScrollContainer}, ${selectors.conversationViewFooter}, [data-codex-composer-root], [data-message-author-role], [data-testid="conversation-turn"], [data-content-search-turn-key]`;
    for (const mutation of mutations) {
      if (!shouldScheduleScan([mutation])) continue;
      const nodes = [mutation.target, ...mutation.addedNodes, ...mutation.removedNodes].filter((node) => node.nodeType === 1 && !isExtensionUiNode(node));
      let classified = false;
      for (const node of nodes) {
        const matches = (selector) => node.matches?.(selector) || node.closest?.(selector)
          || (node !== mutation.target && node.querySelector?.(selector));
        if (matches(sidebar)) { work.sidebar = true; classified = true; }
        if (matches(conversation) || nodeOrAncestorLooksLikeCodexUserBubble(node)) {
          work.conversation = work.models = true;
          classified = true;
        }
        if (matches('[role="menu"], [role="dialog"], [role="listbox"]')) { work.menus = work.models = true; classified = true; }
        if (matches(selectors.appHeader)) { work.shell = true; classified = true; }
      }
      // 宿主新结构暂时不能归类时，保留完整刷新兜底。
      if (!classified) Object.assign(work, codexPlusAllScanWork);
    }
    return work;
  }

  function scheduleScan(mutations) {
    if (codexPlusScanDisposed) return;
    const sessionActionsNeedScan = pruneRemovedSessionActions(mutations);
    const slotsNeedScan = pruneRemovedCodexPlusUiSlots(mutations);
    const work = scanWorkForMutations(mutations);
    if (sessionActionsNeedScan) work.sidebar = true;
    if (slotsNeedScan) work.conversation = work.shell = true;
    if (!Object.keys(work).length && !Object.keys(codexPlusPendingScanWork).length) return;
    Object.assign(codexPlusPendingScanWork, work);
    if (document.hidden || codexPlusScanComposing) {
      window.__codexSessionDeleteLastMutations = null;
      return;
    }
    // 不长期持有卸载的消息子树；超过上限让模型适配走完整刷新。
    const previous = window.__codexSessionDeleteLastMutations;
    const combined = mutations && previous !== null ? [...(previous || []), ...mutations] : null;
    window.__codexSessionDeleteLastMutations = combined?.length <= 80 ? combined : null;
    if (window.__codexSessionDeleteScanPending) {
      // 新行、身份变化、审批、弹窗及宿主按钮补挂仍按原有时序运行。
      if (sidebarScanDeadline && (sessionActionsNeedScan || slotsNeedScan || !sidebarRowContentOnly(mutations))) {
        sidebarScanDeadline = 0;
      }
      return;
    }
    window.__codexSessionDeleteScanPending = true;
    if (document.hidden) return;
    const now = Date.now();
    if (!sessionActionsNeedScan && !slotsNeedScan && now - lastSidebarScrollAt < 120 && sidebarRowContentOnly(mutations)) {
      sidebarScanDeadline = now + 800;
    }
    window.__codexSessionDeleteScanTimer = setTimeout(runScheduledScan, 200);
  }

  function cancelDeferredScan() {
    codexPlusScanRevision += 1;
    if (codexPlusDeferredScanFrame) cancelAnimationFrame(codexPlusDeferredScanFrame);
    codexPlusDeferredScanFrame = 0;
    Object.assign(codexPlusPendingScanWork, codexPlusDeferredScanWork);
    codexPlusDeferredScanWork = {};
  }

  function onCodexPlusScanNavigation(event) {
    if (event.type === "keydown" && (event.isComposing || !["Enter", " "].includes(event.key))) return;
    if (["click", "keydown"].includes(event.type) && !event.target?.closest?.(selectors.sidebarThread)) return;
    cancelDeferredScan();
    sidebarScanDeadline = 0;
    clearTimeout(window.__codexSessionDeleteScanTimer);
    window.__codexSessionDeleteScanTimer = null;
    window.__codexSessionDeleteScanPending = false;
    conversationViewState.targetsDirty = true;
    scheduleScan();
  }

  function onCodexPlusScanVisibility() {
    sidebarScanDeadline = 0;
    lastSidebarScrollAt = -Infinity;
    if (document.hidden) {
      cancelDeferredScan();
      clearTimeout(window.__codexSessionDeleteScanTimer);
      window.__codexSessionDeleteScanTimer = null;
      window.__codexSessionDeleteScanPending = false;
      if (conversationViewState.rafId) cancelAnimationFrame(conversationViewState.rafId);
      conversationViewState.rafId = 0;
    } else scheduleScan();
  }

  function onCodexPlusScanComposition(event) {
    if (event.type === "compositionstart") {
      codexPlusScanComposing = true;
      cancelDeferredScan();
      clearTimeout(window.__codexSessionDeleteScanTimer);
      window.__codexSessionDeleteScanTimer = null;
      window.__codexSessionDeleteScanPending = false;
      if (conversationViewState.rafId) cancelAnimationFrame(conversationViewState.rafId);
      conversationViewState.rafId = 0;
    } else if (codexPlusScanComposing) {
      codexPlusScanComposing = false;
      if (Object.keys(codexPlusPendingScanWork).length) scheduleScan([]);
      if (typeof scheduleConversationViewAlign === "function") scheduleConversationViewAlign();
    }
  }

  window.__codexPlusScanCleanup = () => {
    codexPlusScanDisposed = true;
    cancelDeferredScan();
    sidebarScanDeadline = 0;
    lastSidebarScrollAt = -Infinity;
    clearTimeout(window.__codexSessionDeleteScanTimer);
    window.__codexSessionDeleteScanTimer = null;
    window.__codexSessionDeleteScanPending = false;
    window.__codexSessionDeleteLastMutations = undefined;
    window.__codexSessionDeleteObserver?.disconnect();
    clearInterval(window.__codexPlusSidebarNavRetryTimer);
    document.removeEventListener("visibilitychange", onCodexPlusScanVisibility);
    document.removeEventListener("scroll", onSidebarScroll, true);
    document.removeEventListener("click", onCodexPlusScanNavigation, true);
    document.removeEventListener("keydown", onCodexPlusScanNavigation, true);
    document.removeEventListener("compositionstart", onCodexPlusScanComposition, true);
    document.removeEventListener("compositionend", onCodexPlusScanComposition, true);
    window.removeEventListener("blur", onCodexPlusScanComposition);
    window.__codexPlusGitPerformanceCleanup?.();
    window.__codexPlusLowPowerAnimations?.setEnabled(false);
    window.removeEventListener("popstate", onCodexPlusScanNavigation);
    window.removeEventListener("hashchange", onCodexPlusScanNavigation);
    window.navigation?.removeEventListener?.("currententrychange", onCodexPlusScanNavigation);
  };
  document.addEventListener("visibilitychange", onCodexPlusScanVisibility);
  if (optimizeSidebarScroll) document.addEventListener("scroll", onSidebarScroll, { capture: true, passive: true });
  document.addEventListener("click", onCodexPlusScanNavigation, true);
  document.addEventListener("keydown", onCodexPlusScanNavigation, true);
  document.addEventListener("compositionstart", onCodexPlusScanComposition, true);
  document.addEventListener("compositionend", onCodexPlusScanComposition, true);
  window.addEventListener("blur", onCodexPlusScanComposition);
  window.addEventListener("popstate", onCodexPlusScanNavigation);
  window.addEventListener("hashchange", onCodexPlusScanNavigation);
  window.navigation?.addEventListener?.("currententrychange", onCodexPlusScanNavigation);

  /**
   * 侧边栏入口的启动补扫。
   *
   * 注入永远早于 Codex 把左侧面板渲染出来：注入那一刻 readyState 已是 complete，
   * 但 aside.app-shell-left-panel 还不存在（实测 anyNav: 0），所以首次 scan 里的
   * installCodexPlusSidebarNavigation 必然走 `if (!navigation) return`。
   *
   * 之后全靠 MutationObserver 观察到侧边栏挂载再补一次，实测要 2.6~3.1 秒。
   * 但那把入口的出现押在了单次 DOM 变更上——那次变更若被 shouldScheduleScan
   * 过滤掉，就没有下一次触发，入口会一直缺失到用户手动操作产生新的变更为止。
   *
   * 这里加一个不依赖 DOM 事件的有界重试作为兜底：插上就停，超时就放弃，
   * 不留常驻定时器，也不影响 observer 那条正常路径。
   */
  function scheduleSidebarNavStartupRetry() {
    clearInterval(window.__codexPlusSidebarNavRetryTimer);
    let attempts = 0;
    window.__codexPlusSidebarNavRetryTimer = setInterval(() => {
      if (document.hidden || codexPlusScanDisposed) return;
      attempts += 1;
      const installed = document.getElementById(codexPlusSidebarNavId)
        || document.getElementById(codexPlusRailNavId);
      if (installed || attempts > 20) {
        clearInterval(window.__codexPlusSidebarNavRetryTimer);
        window.__codexPlusSidebarNavRetryTimer = null;
        return;
      }
      try {
        installCodexPlusNavigationEntries();
      if (typeof codexPlusRefreshInjectedLocale === "function" && codexPlusUiWantsTranslation()) {
          codexPlusRefreshInjectedLocale();
        }
      } catch {}
    }, 300);
  }

  void loadBackendSettingsForStartup();
  scan();
  syncOfficialUsagePolicy();
  scheduleSidebarNavStartupRetry();
  window.removeEventListener("resize", window.__codexPlusResizeHandler);
