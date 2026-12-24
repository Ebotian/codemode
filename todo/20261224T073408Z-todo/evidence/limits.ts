import {truncateLinesBudget} from "../../../src/pty/sanitize.ts";
import {CM_PTY_DESCRIPTION} from "../../../integrations/pi/codemode/src/pty/spec.ts";
import {buildGateSection} from "../../../integrations/pi/codemode/src/gate/prompt.ts";
const sizes=[1,2,3,4,5,8,64], widths=[1,80,1000,16384], caps=[1,120,1024,8192];
let overflow=0,duplicated=0,phantom=0, count=0;
for(const n of sizes)for(const width of widths)for (const cap of caps){
 const input=Array.from({length:n},(_,i)=>String(i).padEnd(width,"x"));
 const r=truncateLinesBudget(input,80,cap,"sample",1);
 const body=r.lines.filter(l=>!l.startsWith("... [omitted "));
 count++;
 if(Buffer.byteLength(r.lines.join("\n"))>cap) overflow++;
 if(new Set(body).size!==body.length) duplicated++;
 if(r.omittedLines!==n-new Set(body).size) phantom++;
}
console.log(JSON.stringify({sizes,widths,caps,count,overflow,duplicated,phantom,
 description:Buffer.byteLength(CM_PTY_DESCRIPTION),
 gateSoft:Buffer.byteLength(buildGateSection({hasRo:true,hasPty:true,toolGate:"soft",availableTools:undefined}))},null,2));
