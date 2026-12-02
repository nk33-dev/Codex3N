// 共用设置由 app-types 定义，个人模块从这里导入相同类型。
export type {
  AggregateRelayMember,
  AggregateRelayProfile,
  BackendSettings,
  ClaudeLocalConfig,
  ImageOverlayFitMode,
  RelayAggregateConfig,
  RelayAggregateMember,
  RelayAggregateRoute,
  RelayAggregateStrategy,
  RelayContextSelection,
  RelayMode,
  RelayProfile,
  RelayProtocol,
  RelaySessionProvider,
  StepwiseGenerationMode,
  StepwiseProtocol,
  ToolShard,
} from "./app-types";

export type RelayApiKey = { id: string; name: string; apiKey: string };
