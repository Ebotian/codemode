#let chain = json("../chain/commit-chain.json")
#let chain-audit = json("../artifacts/chain-and-drift.json")

= 可验证原子提交链（COMMIT-00 .. COMMIT-09）

本提交链共 #chain-audit.chain.commitCount 个原子提交，经 Z3（`fv/z3_commit_chain.smt2`）与 `tddmathcheck scope --json` 联合校验：DAG 无环（`acyclic` = #repr(chain-audit.chain.dag.acyclic)）、`@RO` 越权 #chain-audit.chain.roViolations.len()、R01–R17/A0–A7/17 模块/AUD-01..10 覆盖率 100%、审查自身 TS AST 零漂移（最大单文件 #chain-audit.drift.maxLines 行）。

#for c in chain.commits [
  #let algos-txt = if c.addresses_algos.len() == 0 { "—" } else { c.addresses_algos.join(",") }
  #let mods-txt = if c.modules.len() == 0 { "—" } else { c.modules.join(",") }
  #let deps-txt = if c.deps.len() == 0 { "(root)" } else { c.deps.join(", ") }
  #block(
    width: 100%,
    breakable: true,
    stroke: (left: 2.5pt + rgb("#153454"), rest: 0.4pt + luma(210)),
    inset: (x: 8pt, y: 6pt),
    radius: 2pt,
    below: 6pt,
  )[
    #set text(size: 8.3pt)
    *#raw(c.id)* — *#raw(c.conventional_title)* \
    #text(fill: rgb("#075D57"))[阶段：#c.stage · 依赖：#deps-txt] \
    *覆盖*：Findings=#raw(c.addresses_findings.join(",")) · Reqs=#raw(c.addresses_reqs.join(",")) · Algos=#raw(algos-txt) · Modules=#raw(mods-txt) \
    *RW 文件集*：#raw(c.files_rw.join("  ")) \
    #(if c.pre_split_guards.len() > 0 [
      *W405 预拆分守卫*：#c.pre_split_guards.map(g => g.file + " (" + str(g.current_lines) + "L): " + g.action).join(" | ") \
    ])
    *FV 门禁*：#raw(c.fv_gate) \
    *Live 门禁*：#raw(c.live_gate) \
    *回归门禁*：#raw(c.regression_gate) \
    *回滚触发/动作*：#c.rollback_trigger → #c.rollback_action
  ]
]
