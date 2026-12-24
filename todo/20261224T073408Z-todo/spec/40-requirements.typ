#import "../lib/schema.typ": req
= 验收合同
以下命令相对仓库根目录，是待开发的验收入口，首个里程碑负责实现。每个子命令读取同版冻结清单，检查输入和阈值，缺文件、空样本、未知求解结果或失败均非零退出。二进制边界必须实际运行。与公式有关的要求同时执行形式化及实测，形式化只覆盖可判定不变量。
#let require(id,a,owners,e,cmd,text,formal:false,level:"integration")={
  let base="bun scripts/verify/behavior/verify.ts "
  let live=base+"live "+cmd
  req(id:id,goal:"G-ACT",rfc:"MUST",owners:owners,algo:a,evidence:e,statement:text,
    binary:true,formula:formal,verify-method:if formal {("A","T")} else {("I","T")},
    verify-tier:if formal {("fv","live")} else {("live",)},verify-level:level,
    probe:if formal {""} else {live},probes:if formal {(fv:base+"fv "+cmd,live:live)} else {(:)},probe-rev:1)
}
== 数据与字节预算
#require("R-01","A-WIN",("sample","window"),("C-DATA","P-QW","P-NEXT"),"freeze",
"冻结原始文件范围、散列、版本、策略和投影器。两次只读运行的分组与计数逐字节相同。关联键冲突、派生重复、跨组泄漏和缺失当零各注入一例，必须全部拒绝。",formal:true)
#require("R-02","A-WIN",("window","trial"),("P-CHAIN","P-NEXT","L-ACI"),"ledger",
"独立记录最终请求和返回投影。验证重叠窗口唯一归属、父子不重计、补读与重发不漏计。至少 60 个双人盲标窗口，硬事实一致率 ≥ 95%，保留分歧和未知。对已知序列字节误差为零。",formal:true)
#require("R-03","A-CUT",("octet","slice"),("P-CUT","P-FV","C-CUT","L-JSON"),"budget",
"112 格固定矩阵全部满足正文与行数限制，零重叠、零虚构遗漏。再测空行、纯换行、长 ID、控制字符、组合字符、转义、位数进位和极小上限。证明多段互斥、完整分区和数值无溢出，并与最终编码器逐字节差分。",formal:true)
#require("R-04","A-CUT",("frame","slice"),("P-REAL","C-CUT","O-PI"),"recover",
"真实 CLI、Pi、流式和 TUI 均复现单行样本并取回原净化证据。至少 32 组含陈旧游标、同名重开、日志轮转和满屏。不可恢复时显式过期，无错位、跨会话读取或静默丢失。",formal:true)
#pagebreak(weak:true)
== 执行状态与准入
#require("R-05","A-STATE",("receipt","batch"),("C-STEP","P-REAL","O-EXPECT"),"events",
"实测匹配、回退提示符、静默、超时、EOF、非零退出、取消、迟到数据、分块和提示符伪回显。证明终态、匹配、等待三个维度不互推。用户显式条件不降级，额外盲发为零。",formal:true)
#require("R-06","A-STATE",("receipt","batch"),("P-CHAIN","C-IO","L-RETRY"),"writes",
"真实 daemon 与客户端在写前、部分写、写后、回执前后断开。三步批次逐位置注入，核对独立副作用计数器及前缀。执行未知不重发，未发尾段不越界。同会话顺序、异会话隔离、缓存失效和单调序号必须成立。",formal:true)
#require("R-07","A-GATE",("admit","deny"),("C-GATE","P-NEXT"),"rewrite",
"在冻结 v2-r11 及当前树分别重放已有证据。旧 53 项准入不缩分母，复核原 ≥51 项目标，保留原 FV 和管道对照。当前树按同版可修复集计算，不降低既有通过数。越权、漏拦、部分提交、重复执行各为零。")
#require("R-08","A-GATE",("deny","admit"),("C-HOST","P-NEXT"),"diagnose",
"对 E004、E101、E106、W203、W204 和混合拒绝各测至少 12 组。首因、原文位置、未执行范围和能力匹配全部正确。原失败不变时只呈现差异，硬边界永不提示绕开。完整审计可查。")
#pagebreak(weak:true)
== 模型接口与发布
#require("R-09","A-VIEW",("outer","hint"),("C-HOST","P-CHAIN","C-PI"),"nested",
"实测已恢复、已呈现、未呈现、并发、异常、缺字段及宿主二次截断。确认未呈现的阻塞在最终可见层恰好一次，恢复与正常路径零新增字节。保留父脚本返回契约，缺证据不改变 isError。")
#require("R-10","A-VIEW",("hint","facts"),("P-CUT","C-PI","C-HOST"),"surface",
"对旧新 CLI、daemon、Pi 交叉配对，原机器字段可解析，无新必填参数。工具说明与 gate 软模式同配置各不超过 669 B、610 B。新增动作提示每次至多 1 条且 ≤ 96 B（含分隔与转义）。常态提示增量为零。")
#require("R-11","A-WIN",("window","trial"),("P-NEXT","P-QW","L-ACI"),"paired",
"执行预注册配对试验，满足目标和下节护栏。逐模型报告，窗口及整任务同时记账。验证计数守恒、非负、配对唯一和缺失边界。不得用形式证明替代模型效应实测。",formal:true,level:"system")
#require("R-12","A-VIEW",("trial","frame"),("C-DATA","P-REAL"),"release",
"从同一工作树构建隔离产物，真实 socket、PTY、Pi 及任务端到端通过。达到时空及静态预算，检查导入与调用双图、既有 CI 和回滚。缺平台、失败、样本不足均保留旧默认。",level:"system")
