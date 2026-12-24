# 基线采集说明

在本目录的上一级执行。所有历史输入通过只读 SQLite 查询汇总，终端实验只运行固定 Python 表达式，使用独立临时目录。没有复制对话正文。以下命令打印结果，不覆盖原快照。

```sh
bun evidence/windows.ts
bun evidence/limits.ts
bun evidence/terminal.ts
z3 evidence/partition.smt2
(cd ../.. && sha256sum -c todo/20261224T073408Z-todo/evidence/tree.sha256)
```

- 基线为 2026-12-24 采样的工作树。HEAD 为 af02a55b8dde9f08719bd15c3f17e8cd6c20b228，已有未提交变更。tree.sha256 覆盖 src、Pi 扩展 src 和 scripts/verify/pi 内 TS 与 SMT2。Bun 1.4.5，Typst 0.15.1。已安装两个 dist 的版本均为 0.3.0，采样直接调用源码。
- windows.json 对应本机 ~/Documents/traces/local/catalog.sqlite3 的一次只读事务，piHash 固定按 id 排序的 Harbor Pi id、主文件内容摘要与长度。活动索引会增长，较早的 181 次快照与本次 182 次不可混用。这个摘要可发现漂移，不能替代实施阶段的全量冻结清单。诊断仅取第一行 blocked=true 单码。相邻顶层请求须严格晚于结果所在行。PTY 按记录内 handle 和 seq 排序，无法消除并发、同名重开或同脚本的不同意图。Pi 结果长度来自采集文本。Qwen 原生 response 为紧凑重编码。两者都不是精确线上成本。
- limits.json 为有唯一标识的矩阵。width 是 padEnd 最小宽度。phantom 统计声明遗漏行数与实际未保留的不同行数不一致的用例。固定矩阵不得用于估计用户流量中缺陷占比。
- terminal.json 是一次真实进程、真实终端、进程内 RPC 路由、Pi 归一化的记录。elapsedMs 位数和退出回调先后可能造成小幅波动。Unix socket 监听在本环境返回 EPERM，未完成独立 daemon 与 Pi 最终模型请求的端到端验证。执行阶段须在支持本地 socket 的环境重测。
- partition.out 的四项依次为前提可满足、分割反例不可满足、超预算反例不可满足、故意重叠示例可满足。该引理依赖片段长度和分配前提，尚未证明真实实现满足前提。不得登记为 R-03 通过。

## 外部依据

- [Yang 等的 SWE-agent 论文](https://arxiv.org/html/2405.15793v3) 涵盖接口动作与反馈的设计及消融。
- [RFC 8259](https://www.rfc-editor.org/rfc/rfc8259.html#section-8.1) 说明 UTF-8 传输边界。[RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html#section-9.2.2) 的重试前提仅用于设计类比。
- [Pexpect 接口](https://pexpect.readthedocs.io/en/stable/api/pexpect.html#pexpect.spawn.expect) 区分匹配、超时与 EOF。[Pi 的 truncate.ts](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/src/core/tools/truncate.ts) 对超长首行单设处理。参考链接随主分支变动，实施时固定所用版本。
