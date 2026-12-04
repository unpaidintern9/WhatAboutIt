import {useState,useEffect} from "react";
import type {StudioAiCommand,StudioAiSnapshot} from "../../shared/studio-ai";
export function StudioAiUploadPanel({state,busy,act,attach}:{state:StudioAiSnapshot;busy:boolean;act:(command:StudioAiCommand)=>void;attach:(id:string)=>void}){
 const [resume,setResume]=useState(""),[transferring,setTransferring]=useState(false);
 const u=state.upload;
 useEffect(()=>{if(state.error||u?.status==="complete"||u?.status==="aborted")setTransferring(false);},[state.error,u?.status]);
 useEffect(()=>{if(!transferring||busy||state.error||u?.status!=="uploading")return;const timer=window.setTimeout(()=>act({type:"upload-next"}),180);return()=>window.clearTimeout(timer);},[transferring,busy,state.error,u?.status,u?.sent,act]);
 return <section className="studio-ai-drawer" aria-label="Optional cloud recording upload"><small>Only files you explicitly select and approve are transferred. Local files are not changed.</small>
 <button type="button" disabled={busy||transferring||u?.status==="uploading"} onClick={()=>act({type:"upload-choose"})}>Choose audio or video</button>
 {u&&<><strong>{u.name}</strong><small>{(u.bytes/1048576).toFixed(1)} MB · {u.status}</small>{u.id&&<details><summary>Resume reference</summary><code>{u.id}</code></details>}
 {u.status!=="complete"&&u.status!=="aborted"&&<><label>Existing upload reference (optional)<input value={resume} onChange={e=>setResume(e.target.value)} disabled={!!u.id||busy||transferring}/></label><progress aria-label="Upload progress" max={u.bytes} value={u.sent}/><div className="studio-ai-inline">{transferring?<button type="button" onClick={()=>setTransferring(false)}>Pause after current part</button>:<button type="button" disabled={busy} onClick={()=>{if(window.confirm("Transfer this selected original to the private AI service? Only this file will be uploaded.")){setTransferring(true);act({type:"upload-begin",...(resume.trim()&&!u.id?{resumeId:resume.trim()}:{})});}}}>{u.id?"Resume upload":"Start upload"}</button>}{u.id&&<button type="button" disabled={busy||transferring} onClick={()=>{if(window.confirm("Abort the incomplete cloud upload? The local file remains untouched."))act({type:"upload-abort"});}}>Abort</button>}</div></>}
 {u.status==="complete"&&(u.kind==="audio"?<button type="button" disabled={busy} onClick={()=>attach(u.id!)}>Use verified audio in chat</button>:<p>Video is verified and retained. Multi-track episode preparation requires the supported production workflow.</p>)}</>}
 </section>;
}
