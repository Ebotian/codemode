#import "../lib/schema.typ": evidence
= 证据与边界
#let ev(id, kind, source, summary, metrics: (:)) = evidence(id:id,kind:kind,goals:("G-ACT",),source:source,summary:summary,metrics:metrics)
#ev("C-GATE","code","src/core/autofix/autofix.ts:18–42,199,378 · src/cli/hooks/pi/evaluate.ts:197–291",
"已有 E106、W203 与受限 TS 擦除。E004/E101 属于安全否决，W204 需人工判断。继承前一计划的 v2-r11 证据与 53 项历史准入集，重新跑当前树，不把历史阻断全算作新增收益。")
#ev("C-HOST","code","integrations/pi/codemode/src/gate/handlers.ts:143–301,301–348 · gate/prompt.ts:63–87",
"Pi 有分阶段变更与免除清理。codemode 结果分支清理后返回，bash 分支能追加路由提示。需先定位宿主最终投影与嵌套字段可见性。")
#ev("C-STEP","code","src/pty/session/helpers.ts:101–170,197–206 · session.ts:318–368 · io.ts:174–196",
"显式 expect 与回退提示符不同。批次只在最后一步保留 expect，超时或状态切换能中止后续发送。当前聚合丢失逐项完成边界，不能由输出回显反推。")
#ev("C-CUT","code","src/pty/sanitize.ts:286–338 · src/pty/session/helpers.ts:378–400 · src/pty/tui-diff.ts:106–154",
"首尾各至少保留两行，标志预估 80 B。少行长行会重叠。收缩反复扫描，TUI 与流式路径要单独检查最终封装。")
#ev("C-PI","code","integrations/pi/codemode/src/pty/core.ts:333–427,448–476 · pty/tool.ts:32–46 · router/router.ts:289–345",
"step 的 ok 取决于超时，进程退出码另列。read 可由上一步缓存短路，旧输出包含字面量不构成新匹配。content、details、structuredContent 有不同消费者，不能相加推算线上字节。")
#ev("C-IO","code","src/pty/rpc/client.ts:130–187 · integrations/pi/codemode/src/pty/socket-client.ts:187–246",
"连接建立前失败、写后未收到响应与进程结束分别建模。CLI 仅在连接类异常尝试拉起 daemon，Pi 有 reqId 与 pending，均需验证写入边界。")
#ev("C-DATA","code","src/corpus/replay.ts:55–171 · scripts/verify/pi/autofix-replay.ts:1–32 · AGENTS.md §2–4",
"沿用诊断回放和独立 witness，增加事件窗口与模型可见边界。基线为 af02a55 加当前工作树，文件散列见 evidence/tree.sha256。版本 0.3.0 不保证 dist 与源码一致。")

#ev("P-NEXT","probe","evidence/windows.ts → windows.json · Harbor Pi",
"仅下一顶层请求在结果之后才入分母。同诊断再次阻断 E106 为 13/145，W204 为 8/55，W203 为 0/128。W203 仍有 139 次首阻断。不按频次扩大改写。相邻同码仅作筛查，不能证明意图相同。",
metrics:(trials:182,cm:10156,large:438,largeBytes:7170437,resultBytes:19264114))
#pagebreak(weak:true)
#ev("P-CHAIN","probe","evidence/windows.json · pty / outer",
"113 次 send 错误之后，同记录同句柄的下一次操作有 68 次为 send，其中 50 次再次标错，39 次父脚本相同、11 次不同。100 个含 PTY 错误的父调用中 85 个外层正常。序号只给记录顺序，需剔除并发、句柄重用和已恢复样本。",
metrics:(ptyParents:511,send:662,sendError:113))
#ev("P-QW","probe","evidence/windows.json · qwen / pairs / qwenShell",
"Qwen Code 单 Agent 62 次有摘要，含 8 次原生，另 2 次仅 hooks。双 Agent 27 场单列。19 对同任务中 DeepSeek 端 8 场共命中等待词 85 次，Qwen 端 10 场 32 次。总次数与受影响任务数排序相反，按任务配对。193 步混合信号需核实。",
metrics:(atif:6043,dualCalls:8462,nativeShell:537,large:57,largeBytes:764059))
#ev("P-CUT","probe","bun evidence/limits.ts · 当前 truncateLinesBudget",
"7 种行数、4 种宽度、4 档预算的构造矩阵。按源行唯一标记核对。68 项超限、28 项重复、38 项遗漏计数不符，类别重叠。这是边界覆盖，不代表生产发生率。",
metrics:(cases:112,descriptionBytes:669,softGateBytes:610))
#ev("P-REAL","probe","bun evidence/terminal.ts · Bun.Terminal + Python 3 + Pi normalizeDaemonResponse",
"在进程内调用真实 router。错误 expect 返回 ready 且 timedOut，结果 17 已到。单行 1000 B 在 120 B 限制下返回 2063 B。进程退出 7 时 ok 仍为真。当前环境 Unix listen 返回 EPERM，未覆盖套接字和最终模型。",
metrics:(output:2063,structured:2300,cap:120))
#ev("P-FV","probe","z3 evidence/partition.smt2 · evidence/partition.out",
"整数模型检查三段分割与预算，含可满足前提与故意重叠的阳性对照。仅为抽象算术引理，不证明当前代码及转义长度实现。")

#ev("L-ACI","paper","Yang 等，SWE-agent，NeurIPS 2024，§3 · arxiv.org/abs/2405.15793",
"工具动作和反馈共同构成模型接口。借鉴其接口消融方法。SWE-bench 结果不直接外推到本机终端或用作收益承诺。")
#ev("L-JSON","paper","RFC 8259 §§7–8.1 · rfc-editor.org/rfc/rfc8259",
"按 UTF-8 与 JSON 字符串转义后的实际投影计费。纯 ASCII 是本仓库附加约束，RFC 没有给出字节预算。")
#ev("L-RETRY","paper","RFC 9110 §9.2.2 · rfc-editor.org/rfc/rfc9110",
"仅借鉴非幂等操作的重试前提。PTY 写没有 HTTP 的方法保证，必须另证未写或有去重凭据。")
#ev("O-PI","oss","pi-mono · packages/coding-agent/src/core/tools/truncate.ts:31,75–95",
"上游专门标记首行超过限制的情况。参考显式退路，不引入新依赖。实现链接见 evidence/README.md。")
#ev("O-EXPECT","oss","Pexpect 4.8 · pexpect.readthedocs.io/en/stable/api/pexpect.html",
"expect 可把 EOF、TIMEOUT 和匹配分开处理，参考为事件建模。分块与模式顺序影响匹配，不能把静默视作成功。")
