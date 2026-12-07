import {defaultDeviceDefaults} from './device-config';
import {createTimelineDraft} from "./timeline";
import {applyRatedFinish,fitReelPreference,reelFeatures,scoreReelPreference} from "./reel-preference";
import {describe,it,expect} from "vitest";
import {buildReelRanking,parseReelRanking,shorterReelChoice,uncutReelPassages} from "./studio-ai-reel-ranking";
const nonce="12345678-1234-1234-1234-123456789abc";
const cues=Array.from({length:32},(_,i)=>({id:"secret-"+i,startMs:i*5000,endMs:(i+1)*5000,text:"Actual dialogue "+i}));
describe("comparative local reel ranking",()=>{
 it("samples retained whole-caption ranges across a bounded episode and only exposes text aliases",()=>{const c=buildReelRanking(cues,160000,[{startMs:0,endMs:30000},{startMs:40000,endMs:160000}],15000,"funny standalone moments",nonce);expect(c.candidates.length).toBeGreaterThan(2);expect(c.eligibleCount).toBeGreaterThanOrEqual(c.candidates.length);expect(c.prompt.length).toBeLessThanOrEqual(3900);expect(c.prompt).not.toContain("secret-");expect(c.candidates.every(x=>x.endMs<=30000||x.startMs>=40000)).toBe(true);const p=parseReelRanking(JSON.stringify({schema:"studio.local-ranking.v1",nonce,choices:[{ref:c.candidates[1].ref,opening:c.cueRanges[c.candidates[1].ref][0].text,payoff:c.cueRanges[c.candidates[1].ref].at(-1)!.text}]}),c);expect(p[0]).toMatchObject(c.candidates[1]);});
 it("finds a complete exchange that begins between the initial sample boundaries",()=>{
  const script=Array.from({length:96},(_,i)=>({id:String(i),startMs:i*5000,endMs:(i+1)*5000,text:"more chatter"}));
  script[1].text="What did the fundraiser pay for?";
  script[2].text="It paid for";
  script[3].text="every student's lunch.";
  const result=buildReelRanking(script,480000,[{startMs:0,endMs:480000}],15000,"fundraiser",nonce);
  expect(result.candidates[0]).toMatchObject({startMs:5000,endMs:20000});
  expect(result.candidates.every((candidate,i)=>i===0||candidate.startMs>=result.candidates[i-1].endMs)).toBe(true);
 });
 it("rejects invented refs, stale responses and extra timing; allows a genuine shortfall",()=>{const c=buildReelRanking(cues,160000,[{startMs:0,endMs:160000}],15000,"funny",nonce);const reply=(choices:unknown[],n=nonce)=>JSON.stringify({schema:"studio.local-ranking.v1",nonce:n,choices});expect(parseReelRanking(reply([]),c)).toEqual([]);expect(()=>parseReelRanking(reply([{ref:"fake",reason:"bad"}]),c)).toThrow();expect(()=>parseReelRanking(reply([{ref:"clip-1",reason:"bad",startMs:0}]),c)).toThrow();expect(()=>parseReelRanking(reply([],"stale"),c)).toThrow();});
 it("learns from ratings and changes which passage enters the editorial comparison",()=>{
  const positive="How many people? We served 500 guests twice.";
  const negative="Um, you know, we were kind of just there.";
  const example=(text:string,rating:"more"|"less")=>({rating,features:reelFeatures(text,10000)});
  const trained=fitReelPreference([example(positive,"more"),example(negative,"less")]);
  const opposite=fitReelPreference([example(negative,"more"),example(positive,"less")]);
  expect(scoreReelPreference(reelFeatures(positive,10000),trained)).toBeGreaterThan(scoreReelPreference(reelFeatures(negative,10000),trained));
  expect(fitReelPreference([example(positive,"more")])).toBeUndefined();
  const rows=Array.from({length:64},(_,i)=>({id:String(i),startMs:i*10000,endMs:(i+1)*10000,text:i%2?positive:negative}));
  const rank=(profile:typeof trained)=>buildReelRanking(rows,640000,[{startMs:0,endMs:640000}],10000,"standalone",nonce,profile).candidates[0];
  expect(rank(trained).text).toBe(positive);expect(rank(opposite).text).toBe(negative);
 });
 it("turns ordered source quotes into cut points and drops a payoff borrowed from another story",()=>{
  const texts=["Earlier chatter.","The date was a buggy ride.","He took me home.","He never even came inside.","Later chatter."];
  const rows=texts.map((text,i)=>({id:String(i),text,startMs:i*2000,endMs:(i+1)*2000}));
  rows[1].startMs+=60; rows[3].endMs-=30;
  const c=buildReelRanking(rows,10000,[{startMs:0,endMs:10000}],10000,"date",nonce);
  const choose=(opening:string,payoff:string)=>parseReelRanking(JSON.stringify({schema:"studio.local-ranking.v1",nonce,choices:[{ref:"clip-1",opening,payoff}]}),c);
  expect(choose("a buggy ride","never even came inside")[0]).toMatchObject({startMs:2100,endMs:7900});
  expect(choose("a buggy ride","her parents were home")).toEqual([]);
  expect(choose("never even came inside","a buggy ride")).toEqual([]);
 });
 it("keeps new reel suggestions out of already exported passages, including overlapping versions",()=>{
   expect(uncutReelPassages([{startMs:10,endMs:100},{startMs:120,endMs:160}],[{startMs:0,endMs:15},{startMs:30,endMs:45},{startMs:36,endMs:55},{startMs:100,endMs:140}])).toEqual([{startMs:15,endMs:30},{startMs:55,endMs:100},{startMs:140,endMs:160}]);
 });
 it("applies the approved reel finish while keeping per-shot geometry and existing exposure edits",()=>{
   const draft=createTimelineDraft({episodeId:"a",durationMs:6000,deviceDefaults:{...defaultDeviceDefaults,cameras:{...defaultDeviceDefaults.cameras,camera2:"host-camera"}}});
   draft.tracks=draft.tracks.map(t=>t.kind==="camera"?{...t,includedInProgram:true,positionX:32,brightness:4,contrast:109}:t);
   const more={rating:"more" as const,features:[],finish:{contrast:106,saturation:104,sharpness:29,denoise:12}};
   const less={rating:"less" as const,features:[],finish:{contrast:88,saturation:50,sharpness:1,denoise:2}};
   const camera=applyRatedFinish(draft,[more,less]).tracks.find(t=>t.kind==="camera");
   expect(camera).toMatchObject({positionX:32,brightness:4,contrast:109,saturation:104,sharpness:29,denoise:12});
 });
});

it("holds back a dangling payoff and shortens a selected moment without moving its ending",()=>{
 const rows=["We made the trip.","I got the call.","We had enough for dinner.","Because they believe that"].map((text,i)=>({text,id:String(i),startMs:2000*i,endMs:2000*i+2000}));
 const c=buildReelRanking(rows,8000,[{startMs:0,endMs:8000}],8000,"dinner",nonce);
 const choice=(payoff:string)=>parseReelRanking(JSON.stringify({schema:"studio.local-ranking.v1",nonce,choices:[{ref:"clip-1",opening:"We made the trip",payoff}]}),c);
 expect(choice("they believe that")).toEqual([]);
 const original=choice("enough for dinner")[0];
 expect(shorterReelChoice(original,rows,4000)).toMatchObject({startMs:2000,endMs:6000,text:"I got the call. We had enough for dinner."});
 expect(original.startMs).toBe(0);
});
