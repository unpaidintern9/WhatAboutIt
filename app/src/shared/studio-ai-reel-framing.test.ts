import {describe,it,expect} from "vitest";
import {faceCropExpressions} from "./studio-ai-reel";
import type {ReelFaceTrack,ReelShot} from "./studio-ai-reel-types";
const t:ReelFaceTrack={cameraId:"a",method:"windows-face-geometry-v1",sampleCount:8,singleFaceSamples:8,points:[{atMs:0,x:.25,y:.5},{atMs:2000,x:.55,y:.5},{atMs:4000,x:.65,y:.5}]};
const shot:ReelShot={startMs:1000,endMs:3000,layout:"speaker-a",reason:"reviewed"};
describe("frame-clock face crop",()=>{
 it("interpolates only within the exact shot interval and generates bounded numeric expressions",()=>{const r=faceCropExpressions(t,shot,4000);expect(r.x).toContain("0.40000");expect(r.x).toContain("clip((n-0.000)/30.000");expect(r.y).toContain("0.50000");});
 it("holds incomplete or ambiguous face evidence and malformed coordinates",()=>{expect(()=>faceCropExpressions({...t,singleFaceSamples:1},shot,4000)).toThrow();expect(()=>faceCropExpressions({...t,points:[{...t.points[0],x:Infinity},...t.points.slice(1)]},shot,4000)).toThrow();});
});
