export type EnhancementSection = "stepwise" | "dictation" | "promptEnhance";
export type EnhancementTab = "rescue" | "general" | EnhancementSection;

export type ManagerNavigationIntent = {
  page: "settings" | "enhance" | "relay" | "pluginMarket" | "weixin" | "sessions" | "multiLaunch" | "userScripts";
  /** 页面内的目标，例如增强设置分节或会话 ID。 */
  section?: string;
};

export const ENHANCEMENT_SECTION_IDS: Record<EnhancementSection, string> = {
  stepwise: "enhance-stepwise",
  dictation: "enhance-dictation",
  promptEnhance: "enhance-prompt-enhance",
};

export function managerNavigationDestination(intent: ManagerNavigationIntent): {
  route: ManagerNavigationIntent["page"] | "gateway";
  section: EnhancementSection | null;
  publishId?: string;
  sessionId?: string;
} {
  if ((intent.page === "settings" || intent.page === "enhance") && intent.section === "webSearch") return { route: "gateway", section: null };
  if (intent.page === "userScripts") {
    const publishId = intent.section?.startsWith("publish:") ? intent.section.slice("publish:".length) : undefined;
    return { route: "userScripts", section: null, ...(publishId ? { publishId } : {}) };
  }
  if (intent.page === "sessions") {
    const sessionId = /^thread:([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.exec(intent.section ?? "")?.[1];
    return { route: "sessions", section: null, ...(sessionId ? { sessionId } : {}) };
  }
  if (intent.page === "pluginMarket" || intent.page === "weixin") return { route: intent.page, section: null };
  const section = intent.section === "stepwise" || intent.section === "dictation" || intent.section === "promptEnhance" ? intent.section : null;
  return { route: section ? "enhance" : intent.page, section };
}
