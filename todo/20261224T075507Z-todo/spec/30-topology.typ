#import "../lib/schema.typ": layer,module
= 实施边界与目标双图
目标为可复用的纯 TypeScript 内核。每个宿主拥有自己的事件桥和渲染位置。适配器仅依赖公共契约，不能互相导入。已实施的 Python 研究脚本只读使用本机索引，不进入产品。这一子图描述新模块，外部 I/O 及现有挂接点在独立接入检查中展开。
#let l(n,d,r)=layer(id:"L"+str(n),rank:n,name:r,dir:d,responsibility:r)
#l(0,"src/interaction/base","证据身份、边界和计量")
#l(1,"src/interaction/ops","六个互不依赖的算子")
#l(2,"src/interaction/plan","执行与投影候选")
#l(3,"src/interaction/policy","一次裁决和原路旁路")
#l(4,"src/interaction/host","不同宿主的入口")
#l(5,"scripts/verify/interaction","独立验证与交付")
#let f(name,..ds)=(name:name,deps:ds.pos())
#let m(id,n,s,role,deps,..fs)=module(id:id,layer:"L"+str(n),path:if n==5 {"scripts/verify/interaction/"+s+".ts"}else{"src/interaction/"+s+".ts"},responsibility:role,deps:deps,fns:fs.pos())
#m("scope",0,"base/scope","有效期、权限和对象身份",(),f("sameEpoch"),f("bindObject","sameEpoch"))
#m("ledger",0,"base/ledger","因果 ID 与双向投影",(),f("eventKey"),f("countOnce","eventKey"))
#m("metric",0,"base/metric","目标向量与上界",(),f("validEndpoint"),f("dominates","validEndpoint"))
#m("repair",1,"ops/repair","受限改写",("scope",),f("witness","scope::bindObject"),f("repairOnce","witness"))
#m("focus",1,"ops/focus","保护旧证据的条件投影",("ledger",),f("protectedSet","ledger::countOnce"),f("extraEvidence","protectedSet"))
#m("watch",1,"ops/watch","事件与提交进度",("scope",),f("writeState","scope::sameEpoch"),f("nextEvent","writeState"))
#pagebreak(weak:true)
#m("codec",1,"ops/codec","字节预算与恢复",("ledger",),f("fitFrame","ledger::countOnce"),f("packDelta","fitFrame"))
#m("compose",1,"ops/compose","快照上的纯操作组合",("scope",),f("validateRead","scope::bindObject"),f("fuseRead","validateRead"))
#m("args",1,"ops/args","唯一绑定与展开",("scope",),f("bindingSet","scope::bindObject"),f("expand","bindingSet"))
#m("intent",2,"plan/intent","只构建候选，禁止二次执行",("repair","compose","args"),f("expandInput","args::expand"),f("candidate","expandInput","compose::fuseRead","repair::repairOnce"),f("stage","candidate"))
#m("observe",2,"plan/observe","从事件得出最小必要回执",("focus","watch","codec"),f("readyFacts","watch::nextEvent"),f("primary","readyFacts","focus::extraEvidence"),f("frame","primary","codec::packDelta"))
#m("switch",3,"policy/switch","前置证书、一次提交和旁路",("metric","intent","observe"),f("authorized","metric::dominates"),f("selectPath","authorized","intent::stage"),f("render","selectPath","observe::frame"))
#m("direct",4,"host/direct","直接函数与命令",("switch",),f("normalizeDirect"),f("invokeDirect","normalizeDirect","switch::selectPath","switch::render"))
#m("async",4,"host/async","流与后台任务",("switch",),f("normalizeJob"),f("invokeJob","normalizeJob","switch::selectPath","switch::render"))
#m("script",4,"host/script","父子调用与分支",("switch",),f("normalizeTree"),f("invokeTree","normalizeTree","switch::selectPath","switch::render"))
#m("oracle",5,"oracle","独立核算，不导入产品",(),f("readWitness"),f("checkReceipt","readWitness"))
#m("verify",5,"verify","编排真实进程及交付证据",("metric",),f("freezeRun"),f("judge","freezeRun","metric::dominates"))
#pagebreak(weak:true)
== 接入与漂移
验证编排用独立进程调用 oracle。分离导入图与 IPC，后者另检查回调和等待环。selectPath 为纯函数，执行排他提交在宿主事务边界，render 只能读已选快照。跨进程使用带版本的事件契约。所有宿主新增模块须纳入实际 TypeScript 导入和调用边检查，不能把原有递归分析器隐藏在新图内部。

#table(columns:(1.2fr,2.3fr,2.2fr),inset:5pt,stroke:0.4pt+luma(200),
 [*接入面*],[*发现或执行位置*],[*最低可用能力*],
 [本机语料],[Documents/traces/local，独立只读采集。],[版本、谱系、观测层、缺口。],
 [直接调用],[Qwen Code 或其他支持工具回执的宿主。],[真实调用 ID、原始 schema 与最终模型投影。],
 [异步作业],[任务启动、写入与事件订阅边界。],[取消、截止、对象代际、写入确认。],
 [脚本及分支],[编排器工具执行前和结果交给模型前。],[父子 ID、消费证明、分支权限。],
 [已有 cm],[src/cli/hooks/pi/evaluate.ts 与 core/autofix。],[保留现有策略、环境复核、事务提交和拒绝。],
 [已有 cm-pty],[src/pty/session 及 Pi 工具、缓存与返回适配。],[真实 PTY 与 daemon，兼容旧版字段和命令。])
*边界约束*　不得修改受保护的测试、配置、契约与钉住的基准。允许写入范围以实施时仓库约束为准。当前是独立设计工作区。接入其他工程另按实际授权，不凭本计划安装、改远端服务或发起收费调用。

*验收拓扑*　用 TypeScript compiler API 提取真实路径、解析别名、重导出、动态边和回调，对照每个新增文件和函数的直接边。输出两个精确 SCC 清单、未解析项与传递闭包。新增环、越层、越界依赖、遗漏入口、未解释漂移或隐藏 IPC 循环一律失败。宿主写边和最终投影用计数器独立校验。
