// L3: Root entry point for independent audit of 20261224T075507Z-todo/report-sync.pdf
#import "lib/checks.typ": evaluate-all, render-dashboard, render-vcrm, render-rvtm, render-coupling

#set document(title: "独立审查、GPU 实测验证、完整技术补充与提交链方案 (20261224T075507Z-todo)")
#set page(paper: "a4", margin: (x: 15mm, y: 15mm))
#set text(font: ("Libertinus Serif", "Noto Sans CJK SC"), lang: "zh", size: 9pt)
#show raw: set text(font: ("DejaVu Sans Mono", "Noto Sans Mono CJK SC"), size: 7.4pt)
#set heading(numbering: "1.1")

#let phase = sys.inputs.at("phase", default: "pre")
#let strict = sys.inputs.at("strict", default: "false") == "true"

#set page(
  numbering: "1",
  footer: context [
    #text(size: 7.8pt, fill: luma(100))[Independent Review · Audit of 20261224T075507Z-todo · #upper(phase)]
    #h(1fr)
    #counter(page).display("1")
  ],
)
#show heading.where(level: 1): set text(fill: rgb("#153454"), size: 14pt)
#show heading.where(level: 2): set text(fill: rgb("#075D57"), size: 10.5pt)

#align(center)[
  #text(size: 16pt, weight: "bold", fill: rgb("#153454"))[独立审查、W6800 GPU 实测与提交链方案]
  #v(2pt)
  #text(size: 9pt, fill: rgb("#075D57"))[审查对象：`todo/20261224T075507Z-todo/report-sync.pdf` · 阶段：#upper(phase) · 严格模式：#(if strict { "true" } else { "false" })]
]
#v(6pt)

= Verification Dashboard & Derived Matrices

#context {
  let goals = query(<goal>).map(m => m.value)
  let evidences = query(<evidence>).map(m => m.value)
  let algos = query(<algo>).map(m => m.value)
  let layers = query(<layer>).map(m => m.value)
  let modules = query(<module>).map(m => m.value)
  let reqs = query(<req>).map(m => m.value)
  let todos = query(<todo>).map(m => m.value)
  let probes = query(<probe-run>).map(m => m.value)
  let deltas = query(<delta>).map(m => m.value)

  let res = evaluate-all(
    phase: phase,
    strict: strict,
    goals: goals,
    evidences: evidences,
    algos: algos,
    layers: layers,
    modules: modules,
    reqs: reqs,
    todos: todos,
    probes: probes,
    deltas: deltas,
  )

  [
    #metadata(res.report) <check-report>
    #metadata(res.vcrm) <vcrm>
    #metadata(res.rvtm) <rvtm>
    #metadata(res.metrics) <metrics>
    #render-dashboard(res.report, res.metrics)
    == VCRM (Verification Cross-Reference Matrix — IADT)
    #render-vcrm(res.vcrm)
    == RVTM (Requirements Verification Traceability Matrix)
    #render-rvtm(res.rvtm)
    == Coupling & Cohesion Diagnostics
    #render-coupling(res.metrics)
  ]
}

#pagebreak()
#include "spec/00-goal.typ"
#include "spec/10-evidence.typ"
#pagebreak(weak: true)
#include "spec/20-algorithm.typ"
#pagebreak(weak: true)
#include "spec/30-topology.typ"
#pagebreak(weak: true)
#include "spec/40-requirements.typ"
#pagebreak(weak: true)
#include "spec/50-audit-findings.typ"
#pagebreak(weak: true)
#include "spec/60-supplemented-spec.typ"
#pagebreak(weak: true)
#include "spec/70-commit-chain.typ"
#pagebreak(weak: true)
#include "state/todo.typ"
#include "state/probes.typ"
#include "state/changelog.typ"
