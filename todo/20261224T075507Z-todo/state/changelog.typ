#import "../lib/schema.typ": delta
= 修订与回滚
首次立项。任何清单、语义、验收线或命令变动都须注明原因与受影响需求，必要时提升 probe-rev，保留失败记录。不得回填早期通过状态。
#delta(id:"REV-LIT-02",ts:"20261224T083618Z",targets:("R02","R03","R04","R05","R06","R07","R08","R09","R10","R11","R12","R13","R14","R15"),kind:"amend",reason:"补入跨宿主、曝光偏差、反向结果和本机对照，修订 R02 至 R15 的验收及探针版本至 2。未触发生产变更。",evidence:("H4","Q1","G1","V3","D8","D9","D10"))
#delta(id:"REV-LOCAL-03",ts:"20261224T084005Z",targets:("R17","T12","T10"),kind:"amend",reason:"加入本地模型真实推理测量。小模型测量为完整确认的前置步骤，独立登记，不为产品收益背书。",evidence:("LC1","D10"))
#delta(id:"REV-GPU-04",ts:"20261224T084649Z",targets:("R17",),kind:"amend",reason:"改用已加载的 W6800 本地服务。新增逐请求校验计算计数和前缀命中，R17 升至 2。",evidence:("LC1",))
#delta(id:"REV-CUE-05",ts:"20261224T084947Z",targets:("R02","R10","R11","R17"),kind:"amend",reason:"加入首动词与目标分离的换词实验和测量记录。新增机制对照为探索项，保留既有验收标准。",evidence:("D11","D12"))
