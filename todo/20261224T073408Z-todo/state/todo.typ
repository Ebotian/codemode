#import "../lib/schema.typ": todo
= 可并行执行的工作单
#let task(id,title,reqs,modules,deps)=todo(id:id,title:title,reqs:reqs,modules:modules,deps:deps,status:"pending")
#task("T0","基线与验证器 · 实现 verify.ts、清单和反例检查",("R-01",),("sample","window"),())
#task("T1","记录模型最终看到的字节 · 校准盲标及任务簇",("R-02",),("window","trial"),("T0",))
#task("T2","先消除少行超限 · 证明切片与预算",("R-03",),("octet","slice"),("T0",))
#task("T2B","打通日志定位和 TUI 恢复",("R-04",),("slice","frame"),("T2","T3"))
#task("T3","写入事实与事件等待 · 接入进度、断线与缓存",("R-05","R-06"),("receipt","batch"),("T0",))
#task("T4","验证旧准入并缩短未执行反馈 · 保持已有否决",("R-07","R-08"),("admit","deny"),("T1",))
#task("T5","宿主合并与兼容 · 核对脚本和提示的最终投影",("R-09","R-10"),("facts","hint","outer"),("T1","T2B","T3","T4"))
#task("T6","留出试验 · 分解各改动对模型行为的贡献",("R-11",),("window","trial"),("T5",))
#task("T7","回滚演练与交付 · 归档双图、验证矩阵和版本",("R-12",),("trial","frame"),("T6",))
