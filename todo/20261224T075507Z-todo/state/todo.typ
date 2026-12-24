#import "../lib/schema.typ": todo
= 执行依赖与停损
#let t(id,name,reqs,modules,deps)=todo(id:id,title:name,reqs:reqs,modules:modules,deps:deps,status:"pending")
#todo(id:"T12",title:"本地真实推理探针与独立动作评分",reqs:("R17",),modules:("verify","oracle"),deps:(),status:"verified")
#t("T0","实现验证入口与冻结源账本，复核全量计数及反例",("R01",),("ledger","oracle","verify"),())
#t("T1","打通分层投影、谱系、分叉与四格校准，冻结确认集",("R02","R03","R12"),("direct","async","ledger","scope","oracle","verify"),("T0",))
#t("T2","先实现严格准入与反例拒绝，避免按结果改门槛",("R13",),("metric","oracle"),("T0",))
#t("T3","方向一 · 等价纠正及拒绝原因",("R04",),("repair","direct"),("T1","T2"))
#t("T4","方向四 · 可恢复差分及最终字节预算",("R08",),("codec","oracle"),("T1","T2"))
#t("T5","方向二 · 曝光换位与保护性追加",("R05",),("focus","oracle"),("T4",))
#t("T6","方向三 · 订阅、取消、写入未知与批次进度",("R06","R07"),("watch","async","script"),("T1","T2"))
#pagebreak(weak:true)
== 组合、确认与发布
#t("T7","方向六 · 显式值优先的只读引用",("R10",),("args","scope"),("T1","T2"))
#t("T8","方向五 · 快照运算与执行前组合",("R09",),("compose","intent"),("T3","T7"))
#t("T9","合并各协议的事实与模型提示，验证旁路",("R11","R15"),("script","observe","metric","switch"),("T5","T6","T8"))
#t("T10","锁版、分叉对照、完整配对与一致性检查",("R14",),("verify","oracle"),("T9","T12"))
#t("T11","逐域准入、回滚演练与归档",("R16",),("verify","switch"),("T10",))
