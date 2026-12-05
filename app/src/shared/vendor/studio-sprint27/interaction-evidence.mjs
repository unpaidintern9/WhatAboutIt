// Advisory interpretation of already supplied synchronized observations. No media inference.
export function interactionEvidence(accepted,{source_revision,clock_id,camera_map,microphone_map,duration_ticks}={}){
 const valid=accepted.filter(o=>o.source_revision===source_revision&&o.clock_id===clock_id&&Number.isSafeInteger(o.start_ticks)&&Number.isSafeInteger(o.end_ticks)&&o.start_ticks>=0&&o.end_ticks>o.start_ticks&&(!duration_ticks||o.end_ticks<=duration_ticks));
 const mic=valid.filter(o=>o.kind==='microphone-activity'&&o.confidence>=.75&&o.microphone_id&&microphone_map[o.microphone_id]===o.speaker);
 const speech=mic.filter(o=>o.signal==='speech'),bounds=[...new Set([...speech,...valid.filter(o=>['diarization','mouth-activity'].includes(o.kind)&&o.confidence>=.75)].flatMap(o=>[o.start_ticks,o.end_ticks]))].sort((a,b)=>a-b),intervals=[];
 for(let i=0;i<bounds.length-1;i++){
  const start=bounds[i],end=bounds[i+1],active=speech.filter(o=>o.start_ticks<end&&o.end_ticks>start),speakers=[...new Set(active.map(o=>o.speaker))];
  if(!speakers.length)continue;
  const sustained=active.filter(o=>o.end_ticks-o.start_ticks>=.7*90000),sustainedSpeakers=[...new Set(sustained.map(o=>o.speaker))];
  const brief=active.filter(o=>o.end_ticks-o.start_ticks<.7*90000);
  let kind=speakers.length===1?'active-speaker':'brief-acknowledgment',camera=null,wide=false;
  if(sustainedSpeakers.length>1&&end-start>=.7*90000){kind='meaningful-overlap';wide=true;}
  else if(sustainedSpeakers.length===1)camera=camera_map[sustainedSpeakers[0]];
  else if(speakers.length===1)kind='brief-utterance';
  const visual=valid.filter(o=>o.kind==='mouth-activity'&&o.active===true&&o.confidence>=.75&&speakers.includes(o.speaker)&&o.camera_id===camera_map[o.speaker]&&o.start_ticks<end&&o.end_ticks>start);
  const conflicting=valid.filter(o=>o.kind==='diarization'&&o.confidence>=.75&&o.speaker&&!speakers.includes(o.speaker)&&o.start_ticks<end&&o.end_ticks>start);
  if(conflicting.length&&!visual.length){kind='uncertain-attribution';camera=null;wide=false;}
  intervals.push({start_ticks:start,end_ticks:end,kind,speakers,evidence_references:[...new Set([...active,...visual,...conflicting].map(o=>o.evidence_reference))],suggested_camera:camera,prefer_two_person:wide,brief_acknowledgments:brief.map(o=>o.speaker),visual_corroboration:visual.length,conflicting_attribution:conflicting.length,confidence:Math.min(...active.map(o=>o.confidence)),execution_authorized:false});
 }
 const rapidExchanges=[];for(let i=0;i<intervals.length-2;i++){const group=intervals.slice(i,i+3);if(group.at(-1).end_ticks-group[0].start_ticks<=6*90000&&group.every(x=>x.speakers.length===1)&&group[0].speakers[0]!==group[1].speakers[0]&&group[1].speakers[0]!==group[2].speakers[0])rapidExchanges.push({start_ticks:group[0].start_ticks,end_ticks:group.at(-1).end_ticks,evidence_references:[...new Set(group.flatMap(x=>x.evidence_references))],advice:'Consider a stable two-person view rather than repeated close-up cuts',execution_authorized:false});}
 const reactions=valid.filter(o=>o.kind==='reviewed-visual-reaction'&&o.reviewed===true&&o.confidence>=.75&&o.speaker&&o.camera_id===camera_map[o.speaker]&&speech.some(s=>s.speaker!==o.speaker&&s.start_ticks<o.end_ticks&&s.end_ticks>o.start_ticks)).map(o=>({start_ticks:o.start_ticks,end_ticks:o.end_ticks,speaker:o.speaker,camera_id:o.camera_id,evidence_reference:o.evidence_reference,status:'CLIENT_REVIEWED_CUE_REQUIRES_EDITORIAL_REVIEW',execution_authorized:false}));
 const potentialSharedLaughter=mic.filter(o=>o.signal==='laughter'&&o.bleed_suppressed===true).filter(o=>mic.some(s=>s!==o&&s.speaker!==o.speaker&&s.signal==='laughter'&&s.bleed_suppressed===true&&s.start_ticks<o.end_ticks&&s.end_ticks>o.start_ticks)).map(o=>o.evidence_reference);
 return{schema_version:'whataboutit.human-interaction.v1',source_revision,clock_id,intervals,rapid_exchange_opportunities:rapidExchanges,reaction_opportunities:reactions,potential_shared_laughter:[...new Set(potentialSharedLaughter)],ignored_bleed_observations:mic.filter(o=>o.signal==='bleed').length,pacing:'Protect corroborated reactions and overlap; no silence/filler cut authority inferred',caption_advice:'Use supported source-time speaker transitions as candidate grouping boundaries; retain actual words',attribution:'Client-attested synchronized signals; not independent listening labels or professional camera acceptance',emotion_or_intent_inferred:false,execution_authorized:false};
}
