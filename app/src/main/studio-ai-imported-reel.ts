import fs from "node:fs/promises";
import path from "node:path";
import {createHash} from "node:crypto";
import type {ReviewMediaAsset} from "../shared/review-media";
import {safeFile,child,idle} from "./studio-ai-local-v26";
type Entry={relativePath:string;sizeBytes:number;sha256:string};
type Manifest=Record<string,Entry>;
/** Import manifest proves protected original identity, not that a transcoded editor copy has the original clock.
 * For explicitly accepted derived-copy rendering, the reviewed editor copy itself is the time authority. */
export async function readImportedReelBindings(root:string):Promise<Manifest|undefined>{
 const file=path.join(root,"Session","imported-media.json");
 try{await fs.lstat(file);}catch(e){if((e as NodeJS.ErrnoException).code==="ENOENT")return undefined;throw e;}
 const safe=await safeFile(root,file);
 if((await fs.stat(safe)).size>64*1024)throw Error("Import manifest exceeds bound.");
 const v=JSON.parse(await fs.readFile(safe,"utf8")) as {version?:number;assets?:Record<string,unknown>};
 if(v.version!==2||!v.assets||Array.isArray(v.assets)||typeof v.assets!=="object")throw Error("Verify/relink protected imports before AI reels.");
 const keys=Object.keys(v.assets);
 if(!keys.length||keys.length>6||keys.some(k=>!["camera-1","camera-2","camera-3","morgan-mic","guest-mic","extra-mic"].includes(k)))throw Error("Invalid imported source inventory.");
 const out:Manifest={};
 for(const k of keys){const e=v.assets[k] as Partial<Entry>|null;
 if(!e||typeof e.relativePath!=="string"||!e.relativePath||path.isAbsolute(e.relativePath)||!child(path.join(root,"Originals"),path.resolve(root,e.relativePath))||typeof e.sha256!=="string"||!/^[a-f0-9]{64}$/.test(e.sha256)||!Number.isSafeInteger(e.sizeBytes)||e.sizeBytes!<=0)throw Error("Protected original has no trustworthy fingerprint. Relink before editing.");
 out[k]={relativePath:e.relativePath,sha256:e.sha256,sizeBytes:e.sizeBytes!};}
 return out;
}
export async function protectedOriginalForEditor(root:string,inventoryRoot:string,asset:ReviewMediaAsset,manifest:Manifest,signal:AbortSignal){
 const e=manifest[asset.id];
 if(!e){if(asset.originalFilePath)throw Error("Imported asset is absent from the protected manifest.");return undefined;}
 if(!asset.originalFilePath||!asset.filePath||asset.status!=="ready"||path.relative(root,await fs.realpath(inventoryRoot))!=="")throw Error("Reload the verified local imported sources.");
 const mapped=(f:string)=>{if(!child(path.resolve(inventoryRoot),path.resolve(f)))throw Error("Imported source escaped its episode.");return path.join(root,path.relative(path.resolve(inventoryRoot),path.resolve(f)));};
 const original=await safeFile(root,path.resolve(root,e.relativePath));
 if(path.relative(original,await safeFile(root,mapped(asset.originalFilePath)))!=="")throw Error("Protected original identity changed.");
 const editor=await safeFile(root,mapped(asset.filePath));
 const expected=asset.kind==="audio"?path.join(root,"Audio",asset.id+".m4a"):path.join(root,"Cameras",asset.id+".webm");
 if(path.relative(editor,expected)!==""||path.relative(editor,original)==="")throw Error("Only the canonical reviewed editor copy is eligible; a preview proxy is not.");
 const h=await fs.open(original,"r");
 try{const first=await h.stat();if(first.size!==e.sizeBytes)throw Error("Protected original size changed.");const hash=createHash("sha256"),buf=Buffer.allocUnsafe(1024*1024);let pos=0;
 while(pos<first.size){idle(signal);const n=Math.min(buf.length,first.size-pos),r=await h.read(buf,0,n,pos);if(r.bytesRead!==n)throw Error("Protected original changed during verification.");hash.update(buf.subarray(0,n));pos+=n;}
 idle(signal);const last=await h.stat(),current=await fs.stat(await safeFile(root,original));const same=(s:typeof first)=>s.size===first.size&&s.mtimeMs===first.mtimeMs&&s.ctimeMs===first.ctimeMs&&s.ino===first.ino&&s.dev===first.dev;
 if(!same(last)||!same(current)||hash.digest("hex")!==e.sha256)throw Error("Protected original no longer matches its fingerprint.");
 return {sha256:e.sha256,bytes:e.sizeBytes};
 }finally{await h.close();}
}
