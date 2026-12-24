#import "../lib/schema.typ": layer, module
= 目标模块和调用图
以下是拟新增或拆出的行为相关模块。范围为这些文件间的直接导入与调用。旧入口在下方列为接入点，不能把该子图的通过当成全库证明。导入方向由高到低，离线工具不进入产品包。跨进程仅共享版本化字段，Pi 单独发布时由本地适配层消费，不从扩展反向引用宿主源码。
#layer(id:"L0", rank:0,name:"事实与计量",dir:"src/pty",responsibility:"纯值，无项目依赖")
#layer(id:"L1", rank:1,name:"策略与切片",dir:"src/core",responsibility:"独立裁决与预算")
#layer(id:"L2", rank:2,name:"交互与归因",dir:"src/pty/session",responsibility:"收集终端或轨迹证据")
#layer(id:"L3", rank:3,name:"消费边界",dir:"scripts/verify/behavior",responsibility:"消费记录、核对外部行为")
#let f(name,..ds)=(name:name,deps:ds.pos())
#let m(id,l,path,role,deps,..fs)=module(id:id,layer:l,path:path,responsibility:role,deps:deps,fns:fs.pos())
#m("octet","L0","src/pty/output/octets.ts","ASCII 与转义长度",(),f("unitWidth"),f("measureUnits","unitWidth"))
#m("receipt","L0","src/pty/session/receipt.ts","写入证据、退出与匹配正交",(),f("joinEvidence"),f("stepReceipt","joinEvidence"))
#m("admit","L0","src/core/autofix/reason.ts","消费已有准入结果与原文位置",(),f("sourceSpan"),f("firstVeto","sourceSpan"))
#m("sample","L0","scripts/verify/behavior/sample.ts","只读关联与分组",(),f("cohortKey"),f("joinEvents","cohortKey"))
#m("facts","L0","integrations/pi/codemode/src/pty/facts.ts","解码版本化字段及旧版缺值",(),f("decodeStatus"),f("readFacts","decodeStatus"))
#m("slice","L1","src/pty/output/budget.ts","正文分割与日志范围",("octet",),f("reserve","octet::measureUnits"),f("fitSlices","reserve"))
#m("batch","L1","src/pty/session/progress.ts","单会话步骤边界",("receipt",),f("updatePrefix","receipt::stepReceipt"),f("mayAdvance","updatePrefix"))
#m("deny","L1","src/cli/hooks/pi/decision.ts","拒绝根因与局部替代",("admit",),f("decideFix","admit::firstVeto"),f("renderDeny","decideFix"))
#m("hint","L1","integrations/pi/codemode/src/pty/hint.ts","去重与只读续点",("facts",),f("pickAction","facts::readFacts"),f("formatHint","pickAction"))
#m("frame","L2","src/pty/output/frame.ts","统一流式与屏幕的预算终审",("slice","batch"),f("frameParts","batch::mayAdvance"),f("emitFrame","frameParts","slice::fitSlices"))
#m("outer","L2","integrations/pi/codemode/src/gate/result.ts","按 call ID 合并父子事实",("hint",),f("collectUnresolved"),f("projectResult","collectUnresolved","hint::formatHint"))
#m("window","L2","scripts/verify/behavior/window.ts","因果窗口与字节归属",("sample",),f("anchor","sample::joinEvents"),f("scoreWindow","anchor"))
#m("trial","L3","scripts/verify/behavior/trial.ts","留出、配对和阈值裁决",("window",),f("pairTasks","window::scoreWindow"),f("judgeRelease","pairTasks"))

== 必查接入点
- cm 从 autofix、evaluate 到 gate/handlers，在现有判定后消费 deny。prompt.ts 与 pty/spec.ts 只发布共有入口。
- cm-pty 的 helpers、io、session 记录事实与停止条件，sanitize、tui-diff、cli/format 在最终输出前接 frame。转移由会话唯一写者提交，frame 只读进度。protocol 与 Pi schema 同步协商。
- Pi 的 socket-client、router、pty/core、tool 与 gate/handlers 分别管传输、缓存、结构化回执和外层可见性。工具层不改变脚本控制流。
- 使用 TypeScript compiler API 扫描目标文件、接入点和传递闭包。解析别名、重导出、类型导入和回调。导出新增边、未解析边、实际 SCC 与旧图差分，未决边必须人工归属。新图精确比对，既有递归单独列示，禁止用折叠隐藏新增环。
