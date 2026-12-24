// L3: Root entry point for an ebt-basic-goal Typst >= 0.15 project.
// Emits static metadata from spec/* and state/*, then runs ONE #context pass
// to derive <check-report>, <vcrm>, <rvtm>, <delivery>, and <metrics> and render live views.

#import "lib/checks.typ": evaluate-all, render-dashboard, render-vcrm, render-rvtm, render-coupling, render-delivery

#set document(title: "Cross-Agent & Cross-Model Behavior Optimization (Unified Backward-Reconstructed Spec)")
#set page(paper: "a4", margin: (x: 16mm, y: 16mm))
#set text(font: ("Libertinus Serif", "Noto Sans CJK SC"), lang: "zh", size: 9pt)
#show raw: set text(font: ("DejaVu Sans Mono", "Noto Sans Mono CJK SC"), size: 7.4pt)
#set heading(numbering: "1.1")

#let phase = sys.inputs.at("phase", default: "pre")
#let strict = sys.inputs.at("strict", default: "false") == "true"

#set page(numbering: "1", footer: context [#text(size: 8pt, fill: luma(100))[Agent Interaction Layer / 20261224T101505Z · #upper(phase)] #h(1fr) #counter(page).display("1")])
#show heading.where(level: 1): set text(fill: rgb("#153454"), size: 14pt)
#show heading.where(level: 2): set text(fill: rgb("#075D57"), size: 10.5pt)

#align(center)[
  #text(size: 16pt, weight: "bold")[跨 Agent 与跨模型行为优化统一方案（逆向重构终版）]
  #v(2pt)
  #text(size: 8.5pt, fill: luma(90))[Schema: `ebt-basic-goal` · Workspace: `todo/20261224T101505Z-todo` · Baseline Audit: `20261224T091815Z`]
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
  let cicds = query(<cicd>).map(m => m.value)
  let commits = query(<commit>).map(m => m.value)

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
    cicds: cicds,
    commits: commits,
  )

  [
    #metadata(res.report) <check-report>
    #metadata(res.vcrm) <vcrm>
    #metadata(res.rvtm) <rvtm>
    #metadata(res.metrics) <metrics>
    #metadata(res.delivery) <delivery>
    #render-dashboard(res.report, res.metrics)
    == VCRM (Verification Cross-Reference Matrix — IADT)
    #render-vcrm(res.vcrm)
    == RVTM (Requirements Verification Traceability Matrix)
    #render-rvtm(res.rvtm)
    == Commit Chain & CI/CD Delivery Matrix
    #render-delivery(res.delivery)
    == Coupling & Cohesion Diagnostics
    #render-coupling(res.metrics)
  ]
}

#pagebreak()

// L1: Low-frequency unified specification layer
#include "spec/00-goal.typ"
#include "spec/10-evidence.typ"
#include "spec/20-algorithm.typ"
#include "spec/30-topology.typ"
#include "spec/40-requirements.typ"
#include "spec/50-delivery.typ"

#pagebreak()

// L2: High-frequency dynamic execution state layer
#include "state/todo.typ"
#include "state/probes.typ"
#include "state/commits.typ"
#include "state/changelog.typ"
