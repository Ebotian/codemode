// Read-only, aggregate-only. Never feed historical text to a shell.
import { Database } from "bun:sqlite";
import { homedir } from "node:os";
import { join } from "node:path";
const path=join(homedir(),"Documents/traces/local/catalog.sqlite3");
const db=new Database(path,{readonly:true});
db.exec("BEGIN");
const sql=(q:string)=>db.query(q).all();
const rows = sql("select id,content_hash,bytes from sessions where source='harbor-pi' order by id");
const piHash=new Bun.CryptoHasher("sha256").update(JSON.stringify(rows)).digest("hex");
const calls=`with top as (select *, lead(diagnostic) over w next_code, lead(loc) over w next_loc,
 lead(arg_bytes) over w next_arg,lead(state) over w next_state
 from events where source='harbor-pi' and parent is null window w as (partition by trace_id order by seq))`;
const pty=`with p as (select *,lead(action) over w na,lead(parent) over w np,lead(state) over w ns
 from events where source='harbor-pi' and kind='cm_pty' and handle is not null
 window w as (partition by trace_id,handle order by seq))`;
const report={
  piHash,piTrials:rows.length,
  blocked:sql(calls+` select diagnostic,count(*) n,sum(next_loc>result_loc) observed,
    sum(case when next_loc>result_loc and next_code=diagnostic and next_state='error' then 1 else 0 end) repeated,
    sum(arg_bytes) args,sum(result_bytes) results,sum(case when next_loc>result_loc then next_arg end) nextArgs
    from top where diagnostic is not null and state='error' group by 1 order by 2 desc`),
  pty:sql(pty+` select state,count(*) n,sum(na='read') nextRead,sum(na='send') nextSend,
    sum(na='send' and ns='error') nextSendError,
    sum(na='send' and np=parent and ns='error') sameScriptSendError,
    sum(na='send' and np!=parent and ns='error') differentScriptSendError
    from p where action='send' group by 1`),
  outer:sql(`with batches as (select a.trace_id,a.parent,b.state,b.result_bytes,sum(a.state='error') err
    from events a join calls b on a.trace_id=b.trace_id and b.seq=a.parent
    where a.source='harbor-pi' and a.kind='cm_pty' group by 1,2)
    select state,count(*) n,sum(err>0) withError,sum(err>0 and result_bytes=0) empty from batches group by 1`),
  tails:sql(`select count(*) n,sum(arg_bytes) args,sum(result_bytes) results,sum(result_bytes>=8192) large,
    sum(case when result_bytes>=8192 then result_bytes end) largeBytes from events
    where source='harbor-pi' and parent is null and kind='codemode'`),
  qwen:sql(`select mode,evidence,count(*) runs,sum(atif_calls) atif,sum(top_calls) observed,
    sum(masked_steps) flags from harbor_qwen_runs join sessions on trace_id=id group by 1,2`),
  pairs:sql(`with paired as (select task_group,model,trace_id from harbor_qwen_incident join harbor_qwen_runs using(job,trial)
    where run_idx is not null) select p.model,count(*) tasks,sum(coalesce(n,0)) waitHits,sum(n>0) affected
    from paired p left join harbor_qwen_tools t on p.trace_id=t.trace_id and scope='shell' and name='wait'
    where (select count(*) from paired z where z.task_group=p.task_group)=2 group by 1`),
  qwenShell:sql(`select count(result_bytes) n,sum(result_bytes) results,sum(result_bytes>=8192) large,
    sum(case when result_bytes>=8192 then result_bytes end) largeBytes
    from events where source='harbor-qwen' and tier='trial' and tool='run_shell_command'`),
  other:sql("select source,count(*) records,sum(codemode) cm from sessions where source in ('common','pi','qwen','codex','claude','opencode','agy','kimi') group by 1")
};
db.exec("COMMIT");
db.close();
console.log(JSON.stringify(report,null,2));
