import {createHash} from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";
const root=fileURLToPath(new URL("..",import.meta.url));
const vendor=path.join(root,"src","shared","vendor","studio-sprint27");
const target=path.join(root,"dist","shared","vendor","studio-sprint27");
const expected={
  "local-proposal-validation.mjs": "d88ecae94229ea5a1af9572307d65246de1c6c892b51c62981dadddff6380231",
  "studio-editing-contract.mjs": "16c5cc57862e6b8a0a901204d1dfa3120fc617eceb5c718f1cd4ca8fdc4351d8",
  "production-profile.mjs": "2a81334f82a1ce38f2a1537526fc06e04f663447b3edc88c7e63ba74d4b452eb",
  "camera-director.mjs": "e9f879bfbfa9f43cdb28991e8500b28173b359a620c0ebf2fe17e28eca604752",
  "camera-evidence-fusion.mjs": "5725274eb66d51e197b5f5ed96b5caf6203d9fc69e248bdb31313a199d56096e",
  "interaction-evidence.mjs": "473139e071796192fd048791a324154b5418a331b162f88dddaabfe0933478e9",
  "framing-controller.mjs": "fef69e6b5667cc31c096e722f20574f6d8ccec2ad3473ffe6c296067ff6f8e7a",
  "production-presets.mjs": "8a08709749dbf58c68d3cffd0c6ce1c58bd48f146c695450da8c9930ad8c838e",
  "edit-timeline.mjs": "9dc217f7efc20f8a52c4c6b3e148ef6ab058edc4da31cd5554a699994b13c438",
  "enhancement-policy.mjs": "dbc1c526e9cd4dc70cc2a93d316e7ae17fb8f42d99e16420781e559f23bb8425",
  "brand-profile.mjs": "c76fd10220a5589fca523f4076ba483c60c87a1638bb40cc0232f32e0fe6949a",
  "episode-plan.mjs": "de1165efce0f713862006c642d31f60f90f263b3aded2c40ed51176b6835cab5",
  "clock-evidence.mjs": "12b1ebaa3acd78d60ad407ee71059c70c911e83fb8288d034c631f9b9e8e9b9a",
  "timeline.mjs": "d45cf3546b7a6e0cb44895ae5584adcc7f581267ad554b791548100624479faf",
  "production-captions.mjs": "9268cc2d278e3e1b338f4e8491508b88030204237d10df416cb4f262f273a975"
};
const copy=process.argv.includes("--copy");
const files=new Map();
for(const [name,hash] of Object.entries(expected)){
 const bytes=await fs.readFile(path.join(vendor,name));
 if(createHash("sha256").update(bytes).digest("hex")!==hash)throw Error("Canonical Studio module integrity mismatch: "+name);
 files.set(name,bytes);
}
if(copy){await fs.mkdir(target,{recursive:true});for(const [name,bytes] of files)await fs.writeFile(path.join(target,name),bytes);}
console.log("Studio Sprint 37 canonical modules: "+files.size+"/"+Object.keys(expected).length+" checksum verified"+(copy?"; copied to main build":""));
