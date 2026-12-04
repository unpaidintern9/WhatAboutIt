import {createHash} from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";
const root=fileURLToPath(new URL("..",import.meta.url));
const vendor=path.join(root,"src","shared","vendor","studio-sprint27");
const target=path.join(root,"dist","shared","vendor","studio-sprint27");
const expected={
  "studio-editing-contract.mjs": "16c5cc57862e6b8a0a901204d1dfa3120fc617eceb5c718f1cd4ca8fdc4351d8",
  "production-profile.mjs": "28706b37b3d2d46ddf503cee8deee7c5bbac782c658c4e540030a7bb4a90403d",
  "production-presets.mjs": "90ae2d282b0de75a65cc97645f7a1e426d85d56ae0f6ce33c0c09221ac1d8829",
  "edit-timeline.mjs": "dab1ee2ae8dafec6cadc08ee76bc163bdc683655584564af1ba9cff3e983e271",
  "framing-controller.mjs": "fef69e6b5667cc31c096e722f20574f6d8ccec2ad3473ffe6c296067ff6f8e7a",
  "camera-director.mjs": "fd44ecd2bd68586ef21c361e02b96ee997bf4d1025f5b8ee4b492e38dde9783f",
  "production-captions.mjs": "541d35ff0efa55f5416cacc254c6c5721d8802f2d452c7920fd2a016eb48cef7"
};
const copy=process.argv.includes("--copy");
const files=new Map();
for(const [name,hash] of Object.entries(expected)){
 const bytes=await fs.readFile(path.join(vendor,name));
 if(createHash("sha256").update(bytes).digest("hex")!==hash)throw Error("Canonical Studio module integrity mismatch: "+name);
 files.set(name,bytes);
}
if(copy){await fs.mkdir(target,{recursive:true});for(const [name,bytes] of files)await fs.writeFile(path.join(target,name),bytes);}
console.log("Studio Sprint 27 canonical modules: "+files.size+"/7 checksum verified"+(copy?"; copied to main build":""));
