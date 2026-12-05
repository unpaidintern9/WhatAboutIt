import {createHash} from "node:crypto";
import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {WebContents} from "electron";
import type {ReviewMediaInventory} from "../shared/review-media";
import {createTimelineDraft,undoTimelineEdit} from "../shared/timeline";
import {applyStudioPlan,draftIdentity,localUndoReference,makeStudioPlan,stableJson} from "../shared/studio-ai-v26";
import {LocalStudio26Session} from "./studio-ai-local-v26";
const mocks=vi.hoisted(()=>({root:"",capturing:0,response:1}));
vi.mock("electron",()=>({dialog:{showMessageBox:async()=>({response:mocks.response})},BrowserWindow:{fromWebContents:()=>({isDestroyed:()=>false})}}));
vi.mock("./config-service",()=>({getEpisodesRoot:()=>mocks.root}));
vi.mock("./media-work-scheduler",()=>({mediaWorkStatus:()=>({capturing:mocks.capturing,finalizing:0,running:0})}));
vi.mock("./local-project-save",()=>({withLocalProjectSave:async(_id:string,fn:()=>Promise<unknown>)=>fn()}));
describe("Sprint 26 native source and saved-draft attestation",()=>{
 let root:string,folder:string,original:string,media:ReviewMediaInventory,session:LocalStudio26Session;
 const draft=createTimelineDraft({episodeId:"ep",durationMs:10000,deviceDefaults:{cameras:{},microphones:{}}});
 const ops=[{kind:"cut",start_ticks:90000,end_ticks:180000,reason:"Owner reviewed interval",evidence_reference:"owner-reviewed"}];
 beforeEach(async()=>{
  mocks.capturing=0;mocks.response=1;root=await fs.mkdtemp(path.join(os.tmpdir(),"wai-verified-edit-"));mocks.root=root;folder=path.join(root,"ep");
  await fs.mkdir(path.join(folder,"Session"),{recursive:true});await fs.mkdir(path.join(folder,"Program"));
  original=path.join(folder,"Program","program.webm");await fs.writeFile(original,"native fixture bytes");
  await fs.writeFile(path.join(folder,"metadata.json"),JSON.stringify({id:"ep"}));
  await fs.writeFile(path.join(folder,"Session","draft-timeline.json"),JSON.stringify(draft));
  const stat=await fs.stat(original);media={episodeId:"ep",episodeFolder:folder,loadedAt:"fixture",hasPlayableProgram:true,message:"fixture",program:{id:"program",label:"Program",kind:"program",relativePath:"Program/program.webm",filePath:original,status:"ready",message:"fixture",sourceVersion:[stat.size,stat.mtimeMs,stat.ctimeMs].join(":"),sizeBytes:stat.size,durationMs:10000},cameras:[],audio:[]};
  session=new LocalStudio26Session({} as WebContents,()=>media,new AbortController().signal);
 });
 afterEach(async()=>{await fs.rm(root,{recursive:true,force:true});});
 it("hashes native bytes, approves once, and reads the exact saved result without writing originals",async()=>{
  await session.prepare("ep",draftIdentity(draft),ops,false,"owner");
  const review=session.snapshot().localReview!;expect(review.execution_authorized).toBe(false);expect(review.draft.assets[0].sha256).toMatch(/^[a-f0-9]{64}$/);
  await session.approve(review.id,review.plan_hash,"owner");const auth=session.snapshot().localAuthorization!;
  expect(auth).toBeTruthy();expect(session.snapshot().localReview).toBeUndefined();expect(session.snapshot().localReceipt).toBeUndefined();
  await expect(session.confirmSaved(review.plan_hash,"owner")).rejects.toThrow();
  const next=applyStudioPlan(draft,review.draft,review.plan,false,auth.approved_at);
  await fs.writeFile(path.join(folder,"Session","draft-timeline.json"),JSON.stringify(next));
  await session.confirmSaved(review.plan_hash,"owner");expect(session.snapshot().localReceipt).toMatchObject({save_status:"SAVED",owner_approved:false,quality_status:"EDITORIAL_REVIEW_REQUIRED",undo_reference:localUndoReference(auth.undo_reference)});
  expect(await fs.readFile(original,"utf8")).toBe("native fixture bytes");
 });
 it("converts consented structured model suggestions into actual native saved timeline edits",async()=>{
  const expected=draftIdentity(draft);
  const p=await session.modelContext("ep",expected,"Remove the selected part",{startMs:1000,endMs:2000});
  expect(p.context.prompt).not.toContain(original);expect(p.context.prompt).not.toContain(p.sourceRevision);
  const text=JSON.stringify({schema:"studio.local-suggestion.v1",nonce:p.context.nonce,operations:[{kind:"cut",ref:"selection",reason:"Review selected part"}]});
  await session.prepareModelResult("ep",expected,p.sourceRevision,p.context,text,"owner");
  const review=session.snapshot().localReview!;
  expect(review.execution_authorized).toBe(false);expect(review.plan.operations[0]).toMatchObject({kind:"cut",start_ticks:90000,end_ticks:180000});
  await session.approve(review.id,review.plan_hash,"owner");
  const auth=session.snapshot().localAuthorization!;
  const next=applyStudioPlan(draft,review.draft,review.plan,false,auth.approved_at);
  expect(next.version).toBe(draft.version+1);
  await fs.writeFile(path.join(folder,"Session","draft-timeline.json"),JSON.stringify(next));
  await session.confirmSaved(review.plan_hash,"owner");expect(session.snapshot().localReceipt?.save_status).toBe("SAVED");
  expect(await fs.readFile(original,"utf8")).toBe("native fixture bytes");
 });
 it("does not share context without consent or accept changed sources after a model reply",async()=>{
  const expected=draftIdentity(draft);mocks.response=0;
  await expect(session.modelContext("ep",expected,"Review",{startMs:1000,endMs:2000})).rejects.toThrow("cancelled");
  mocks.response=1;
  const p=await session.modelContext("ep",expected,"Review",{startMs:1000,endMs:2000});
  await fs.writeFile(original,"different bytes");
  const reply=JSON.stringify({schema:"studio.local-suggestion.v1",nonce:p.context.nonce,operations:[{kind:"cut",ref:"selection",reason:"Review"}]});
  await expect(session.prepareModelResult("ep",expected,p.sourceRevision,p.context,reply,"owner")).rejects.toThrow();
  expect(session.snapshot().localReview).toBeUndefined();
 });
 it("withholds a saved receipt if original bytes changed after native approval",async()=>{
  await session.prepare("ep",draftIdentity(draft),ops,false,"owner");const r=session.snapshot().localReview!;
  await session.approve(r.id,r.plan_hash,"owner");const auth=session.snapshot().localAuthorization!;
  const next=applyStudioPlan(draft,r.draft,r.plan,false,auth.approved_at);
  await fs.writeFile(path.join(folder,"Session","draft-timeline.json"),JSON.stringify(next));
  await fs.writeFile(original,"changed after approval");
  await expect(session.confirmSaved(r.plan_hash,"owner")).rejects.toThrow();
  expect(session.snapshot().localReceipt).toBeUndefined();
 });
 it("rejects changed original after review",async()=>{
  await session.prepare("ep",draftIdentity(draft),ops,false,"owner");const r=session.snapshot().localReview!;
  await fs.writeFile(original,"changed source");await expect(session.approve(r.id,r.plan_hash,"owner")).rejects.toThrow();expect(session.snapshot().localAuthorization).toBeUndefined();
 });
 it("holds recording, wrong owner, outside-episode files, and imported source aliases",async()=>{
  mocks.capturing=1;await expect(session.prepare("ep",draftIdentity(draft),ops,false,"owner")).rejects.toThrow();mocks.capturing=0;
  await session.prepare("ep",draftIdentity(draft),ops,false,"owner");const r=session.snapshot().localReview!;await expect(session.approve(r.id,r.plan_hash,"another")).rejects.toThrow();
  media={...media,program:{...media.program,filePath:path.join(root,"outside.webm")}};await expect(session.prepare("ep",draftIdentity(draft),ops,false,"owner")).rejects.toThrow();
  media={...media,program:{...media.program,filePath:original}};await fs.writeFile(path.join(folder,"Session","imported-media.json"),"{}");await expect(session.prepare("ep",draftIdentity(draft),ops,false,"owner")).rejects.toThrow();
 });
 it("does not apply a cancelled approval or a changed persisted draft",async()=>{
  await session.prepare("ep",draftIdentity(draft),ops,false,"owner");const r=session.snapshot().localReview!;mocks.response=0;await expect(session.approve(r.id,r.plan_hash,"owner")).rejects.toThrow();mocks.response=1;
  await fs.writeFile(path.join(folder,"Session","draft-timeline.json"),JSON.stringify({...draft,version:2}));await expect(session.approve(r.id,r.plan_hash,"owner")).rejects.toThrow();expect(session.snapshot().localAuthorization).toBeUndefined();
 });
 it("registers only exact consented metadata/captions and imports an exact canonical plan through Save and Undo",async()=>{
  await fs.writeFile(path.join(folder,"metadata.json"),JSON.stringify({id:"ep",title:"Isolated Studio fixture",createdAt:"2026-12-05T00:00:00Z",folderPath:folder}));
  const expected=draftIdentity(draft),options={shareTranscript:true,reviewSelectionAsCut:false,mappings:{speaker_cameras:{},speaker_microphones:{},wide_camera:null,provenance:"Explicit fixture review"}};
  mocks.response=0;await expect(session.registrationContext("ep",expected,"project",options)).rejects.toThrow("cancelled");mocks.response=1;
  const body=await session.registrationContext("ep",expected,"project",options);expect(JSON.stringify(body)).not.toContain(folder);expect(body.consent.transcript).toBe(true);expect(body.sections).toEqual([]);expect(body.draft.assets[0].sha256).toMatch(/^[a-f0-9]{64}$/);
  const plan=makeStudioPlan(body.draft,ops).plan,hash=(v:unknown)=>createHash("sha256").update(stableJson(v)).digest("hex"),binding={owner:"fixture-owner",project_id:"project",local_episode_id:"a".repeat(32),context_revision:1,source_revision:body.draft.source_revision},identity={...binding,expected_draft_revision:body.draft.draft_revision,asset_identities:body.draft.assets.map(({asset_id,sha256,source_revision})=>({asset_id,sha256,source_revision})),plan_hash:hash(plan)},proposal={schema_version:"whataboutit.local-proposal.v1",...identity,proposal_hash:hash(identity),plan,execution_authorized:false,native_approval_required:true,cloud_media_access:false};
  await expect(session.prepareCanonical("ep",expected,{...proposal,owner:"wrong"},binding)).rejects.toThrow();
  await session.prepareCanonical("ep",expected,proposal,binding);const review=session.snapshot().localReview!;expect(review.plan_hash).toBe(proposal.plan_hash);
  await session.approve(review.id,review.plan_hash,"fixture-owner");const auth=session.snapshot().localAuthorization!;const next=applyStudioPlan(draft,review.draft,review.plan,false,auth.approved_at);await fs.writeFile(path.join(folder,"Session","draft-timeline.json"),JSON.stringify(next));await session.confirmSaved(review.plan_hash,"fixture-owner");expect(session.snapshot().localReceipt?.save_status).toBe("SAVED");const undone=undoTimelineEdit(next);expect(undone.editLog).toEqual(draft.editLog);await fs.writeFile(path.join(folder,"Session","draft-timeline.json"),JSON.stringify(undone));expect(await fs.readFile(original,"utf8")).toBe("native fixture bytes");
 });
 it("holds registered context on capture, unavailable metadata and invalid physical associations",async()=>{const expected=draftIdentity(draft),options={shareTranscript:false,reviewSelectionAsCut:false,mappings:{speaker_cameras:{},speaker_microphones:{},wide_camera:null,provenance:"Reviewed"}};mocks.capturing=1;await expect(session.registrationContext("ep",expected,"project",options)).rejects.toThrow();mocks.capturing=0;await expect(session.registrationContext("ep",expected,"project",options)).rejects.toThrow("metadata");await expect(session.registrationContext("ep",expected,"project",{...options,mappings:{...options.mappings,speaker_cameras:{Guest:"nonexistent"}}})).rejects.toThrow();});

});
