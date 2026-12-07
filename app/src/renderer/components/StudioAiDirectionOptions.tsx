import type {DirectionIntent} from "../../shared/studio-ai-v26-direction";
import {StudioAiQuestions} from "./StudioAiQuestions";

export function StudioAiDirectionOptions({value,onChange,busy,maxSeconds}:{value:DirectionIntent;onChange:(v:DirectionIntent)=>void;busy:boolean;maxSeconds?:number}){
 return <details className="studio-ai-evidence"><summary>Camera direction (optional)</summary>
   <StudioAiQuestions busy={busy} questions={[
     {label:"Framing",prompt:"Who should we see most often?",value:value.wide_preference??"",choices:[{id:"balanced",label:"A balance of shots"},{id:"more",label:"Both speakers together"},{id:"speaker-focus",label:"The active speaker"}],answer:id=>onChange({...value,wide_preference:id as DirectionIntent["wide_preference"]})},
     {label:"Pacing",prompt:"How quickly should shots change?",value:value.switching??"",choices:[{id:"relaxed",label:"Hold shots longer"},{id:"natural",label:"Natural pace"},{id:"responsive",label:"Follow speaker changes"}],answer:id=>onChange({...value,switching:id as DirectionIntent["switching"]})},
     {label:"Reactions",prompt:"Include reaction shots when reviewed cues are available?",value:value.reactions??"",choices:[{id:"reviewed-only",label:"Include reviewed reactions"},{id:"off",label:"Skip reactions"}],answer:id=>onChange({...value,reactions:id as DirectionIntent["reactions"]})}
   ]}/>
   <small>Applies to this request. Source window up to {maxSeconds??90}s.</small>
   {Object.keys(value).length>0&&<button type="button" disabled={busy} onClick={()=>onChange({})}>Clear direction</button>}
 </details>;
}
