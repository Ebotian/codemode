// Run from this plan. Only fixed local Python expressions are sent to the PTY.
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createDaemonRequestHandler} from "../../../src/pty/rpc/router.ts";
import {normalizeDaemonResponse} from "../../../integrations/pi/codemode/src/pty/core.ts";
const logDir=mkdtempSync(join(tmpdir(),"cm-plan-"));
const route=createDaemonRequestHandler({sessions:new Map(),logDir,touchActivity(){}});
const rows=[];
try {
 for (const req of [
  {action:"open",argv:["python3","-I","-q","-i"],profile:"python",cwd:logDir},
  {action:"send",command:"print(17)",expect:"NOT_A_PROMPT_42"},
  {action:"send",command:'print("x"*1000)',maxBytes:120},
  {action:"send",command:"raise SystemExit(7)"},
 ] as const){
   const q={id:"sample",timeoutMs:1800,...req};
   const r=await route(q);
   if(!r.ok || r.kind!=="step")throw Error(JSON.stringify(r));
   const {structured:s,isError}=normalizeDaemonResponse(q.action,{...r},q);
   rows.push({state:s.state,exit:s.exitCode,timeout:r.step.timedOut,cut:r.step.truncated,
      ok:s.ok,isError,hasFix:!!s.fix,bytes:Buffer.byteLength(JSON.stringify(s)),
      outputBytes:Buffer.byteLength(r.step.output),saw17:r.step.output.includes("17")});
 }
 console.log(JSON.stringify(rows,null,2));
} finally {
 await route({action:"close",id:"sample"});
 rmSync(logDir,{recursive:true,force:true});
}
