#import "../lib/schema.typ": layer, module

= 独立审查工具双图拓扑

本审查系统严格遵循 4 层无环架构，所有模块位于新建 UTC 工作区内，绝不侵入 `src/` 或 `20261224T075507Z-todo/`。

#layer(id: "L0", rank: 0, name: "Audit Base", dir: "audit/base", responsibility: "纯基础类型、UTC/SHA256 校验与精确统计/支配数学计算（零出度依赖）")
#layer(id: "L1", rank: 1, name: "Audit Core & Verifiers", dir: "audit/core", responsibility: "原方案静态/代码审计、Z3/Lean4 FV 运行器、W6800/CPU 实测客户端、提交链与 AST 漂移校验")
#layer(id: "L2", rank: 2, name: "GPU Live Experiments", dir: "audit/live", responsibility: "G1–G5 受控 GPU 实测实验编排与跨模型对比")
#layer(id: "L3", rank: 3, name: "CLI Entrypoints", dir: "audit/cli", responsibility: "统一可执行探测与报告导出入口")

#module(
  id: "mod.types",
  layer: "L0",
  path: "audit/base/types.ts",
  deps: (),
  fns: (
    (name: "validateIsoUtc", deps: ()),
    (name: "sha256Hex", deps: ("validateIsoUtc",)),
    (name: "stableJson", deps: ("sha256Hex",)),
  ),
  responsibility: "UTC 时间戳校验、确定性 SHA256 与规范化 JSON 序列化",
)

#module(
  id: "mod.stats",
  layer: "L0",
  path: "audit/base/stats.ts",
  deps: (),
  fns: (
    (name: "hoeffdingRadius", deps: ()),
    (name: "powerSampleSize", deps: ("hoeffdingRadius",)),
    (name: "evaluateDominance", deps: ("hoeffdingRadius",)),
  ),
  responsibility: "Hoeffding 单侧界、80% 功效精确样本量与三类端点支配判据",
)

#module(
  id: "mod.proposal_audit",
  layer: "L1",
  path: "audit/core/proposal-audit.ts",
  deps: ("mod.types", "mod.stats"),
  fns: (
    (name: "summarizeColdWarmFlips", deps: ()),
    (name: "auditTypstAndSmt", deps: ("summarizeColdWarmFlips", "mod.stats::powerSampleSize", "mod.stats::evaluateDominance")),
    (name: "auditCorpusAndSanitize", deps: ("mod.stats::hoeffdingRadius", "mod.types::sha256Hex", "mod.types::stableJson")),
    (name: "runProposalAudit", deps: ("auditTypstAndSmt", "auditCorpusAndSanitize")),
  ),
  responsibility: "复核 Typst 公式、统计样本量、cold/warm 翻转、sanitize 120B 溢出、Shell AST 假阳性及 W405 风险",
)

#module(
  id: "mod.gpu_client",
  layer: "L1",
  path: "audit/core/gpu-client.ts",
  deps: ("mod.types",),
  fns: (
    (name: "discoverW6800Worker", deps: ("mod.types::validateIsoUtc",)),
    (name: "readDrmTelemetry", deps: ("discoverW6800Worker",)),
    (name: "callLlamaEndpoint", deps: ("readDrmTelemetry",)),
  ),
  responsibility: "动态发现 W6800/CPU llama-server、校验 id_task/DRM compute 增量并调用 completion/chat 接口",
)

#module(
  id: "mod.fv_runner",
  layer: "L1",
  path: "audit/core/fv-runner.ts",
  deps: ("mod.types",),
  fns: (
    (name: "runZ3Proof", deps: ("mod.types::sha256Hex",)),
    (name: "runLeanProof", deps: ("mod.types::sha256Hex",)),
    (name: "runFvSuite", deps: ("runZ3Proof", "runLeanProof")),
  ),
  responsibility: "执行 fail-closed Z3 证明（含负控突变测试）与 Lean 4.36.0 无 sorry 编译",
)

#module(
  id: "mod.chain_validator",
  layer: "L1",
  path: "audit/core/chain-validator.ts",
  deps: ("mod.types",),
  fns: (
    (name: "checkCommitDag", deps: ("mod.types::stableJson",)),
    (name: "checkBoundaryAndCoverage", deps: ()),
    (name: "validateCommitChain", deps: ("checkCommitDag", "checkBoundaryAndCoverage")),
  ),
  responsibility: "校验 commit-chain.json 的 DAG 无环性、R01–R17/A0–A7 全覆盖、零 @RO 越权及 W405 前置拆分",
)

#module(
  id: "mod.drift",
  layer: "L1",
  path: "audit/core/drift.ts",
  deps: ("mod.types",),
  fns: (
    (name: "extractTsGraph", deps: ()),
    (name: "verifyTopologyDrift", deps: ("extractTsGraph", "mod.types::stableJson")),
  ),
  responsibility: "使用 TypeScript Compiler API 提取审查代码真实导入/调用双图并与本拓扑对齐",
)

#module(
  id: "mod.gpu_exp_core",
  layer: "L2",
  path: "audit/live/exp-core.ts",
  deps: ("mod.types", "mod.stats", "mod.gpu_client"),
  fns: (
    (name: "resolveGpuWorker", deps: ("mod.gpu_client::discoverW6800Worker",)),
    (name: "runExpG1KvLogits", deps: ("resolveGpuWorker", "mod.gpu_client::callLlamaEndpoint", "mod.stats::evaluateDominance")),
    (name: "runExpG2CueToolsThink", deps: ("runExpG1KvLogits", "mod.gpu_client::callLlamaEndpoint", "mod.types::stableJson")),
    (name: "runExpG3LongRollout", deps: ("resolveGpuWorker", "runExpG2CueToolsThink", "mod.gpu_client::callLlamaEndpoint")),
  ),
  responsibility: "执行 W6800 G1(KV/Logit)、G2(等长中性词/tools/thinking) 与 G3(>=8KiB 长日志多轮回放)",
)

#module(
  id: "mod.gpu_exp_routes",
  layer: "L2",
  path: "audit/live/exp-routes.ts",
  deps: ("mod.types", "mod.gpu_client"),
  fns: (
    (name: "resolveRouteWorker", deps: ("mod.gpu_client::discoverW6800Worker",)),
    (name: "runRouteChat", deps: ("mod.gpu_client::callLlamaEndpoint",)),
    (name: "runExpG4SixRoutes", deps: ("resolveRouteWorker", "runRouteChat", "mod.types::stableJson")),
    (name: "runExpG5CrossModel", deps: ("resolveRouteWorker", "runExpG4SixRoutes", "runRouteChat")),
  ),
  responsibility: "执行 W6800 路线 01/03/05/06 验证（G4）及 Qwen3-0.6B 跨模型实测对比（G5）",
)

#module(
  id: "mod.cli_audit",
  layer: "L3",
  path: "audit/cli/audit.ts",
  deps: ("mod.proposal_audit", "mod.fv_runner", "mod.chain_validator", "mod.drift"),
  fns: (
    (name: "parseAuditSubcmd", deps: ()),
    (name: "dispatchAudit", deps: ("mod.proposal_audit::runProposalAudit", "mod.fv_runner::runFvSuite", "mod.chain_validator::validateCommitChain", "mod.drift::verifyTopologyDrift")),
    (name: "mainAudit", deps: ("parseAuditSubcmd", "dispatchAudit")),
  ),
  responsibility: "静态审查、FV 证明套件、提交链与 AST 漂移检查 CLI 入口",
)

#module(
  id: "mod.cli_gpu",
  layer: "L3",
  path: "audit/cli/gpu.ts",
  deps: ("mod.gpu_exp_core", "mod.gpu_exp_routes"),
  fns: (
    (name: "parseGpuSubcmd", deps: ()),
    (name: "dispatchGpu", deps: ("mod.gpu_exp_core::runExpG3LongRollout", "mod.gpu_exp_routes::runExpG5CrossModel")),
    (name: "mainGpu", deps: ("parseGpuSubcmd", "dispatchGpu")),
  ),
  responsibility: "GPU 实测实验组（g1-g2, g3, g4-g5）CLI 入口",
)
