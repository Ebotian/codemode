#import "../lib/schema.typ": todo

= 审查与实测执行 DAG

#todo(
  id: "TODO-01",
  title: "实现 L0 基础与统计审计（Z3+Lean4 统计/支配证明及原方案数值/冷热翻转复核）",
  reqs: ("REQ-AUD-01",),
  modules: ("mod.types", "mod.stats", "mod.fv_runner", "mod.proposal_audit", "mod.cli_audit"),
  deps: (),
  status: "verified",
)

#todo(
  id: "TODO-02",
  title: "实现算子 A0–A6 Z3 证明及 sanitize/AST/UTF-8/W405 代码缺陷实测复现",
  reqs: ("REQ-AUD-02",),
  modules: ("mod.fv_runner", "mod.proposal_audit", "mod.cli_audit"),
  deps: ("TODO-01",),
  status: "verified",
)

#todo(
  id: "TODO-03",
  title: "实现 W6800 客户端并在真机执行 G1(KV/Logit) 与 G2(等长中性词/tools/thinking)",
  reqs: ("REQ-AUD-03",),
  modules: ("mod.gpu_client", "mod.gpu_exp_core", "mod.cli_gpu"),
  deps: ("TODO-01",),
  status: "verified",
)

#todo(
  id: "TODO-04",
  title: "在 W6800 执行 G3(>=8KiB 长日志与真实两轮 READ 补读反事实回放)",
  reqs: ("REQ-AUD-04",),
  modules: ("mod.gpu_exp_core", "mod.cli_gpu"),
  deps: ("TODO-03",),
  status: "verified",
)

#todo(
  id: "TODO-05",
  title: "在 W6800 与 CPU(8082) 执行 G4(路线 01/03/05/06) 与 G5(跨模型行为对照)",
  reqs: ("REQ-AUD-05",),
  modules: ("mod.gpu_exp_routes", "mod.cli_gpu"),
  deps: ("TODO-03",),
  status: "verified",
)

#todo(
  id: "TODO-06",
  title: "生成并形式化校验 10-Commit 提交链、AST 拓扑漂移与完整补充报告归档",
  reqs: ("REQ-AUD-06",),
  modules: ("mod.chain_validator", "mod.drift", "mod.cli_audit"),
  deps: ("TODO-02", "TODO-04", "TODO-05"),
  status: "verified",
)
