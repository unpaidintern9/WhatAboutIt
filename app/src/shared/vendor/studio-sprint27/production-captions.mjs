export function productionCaptions(intervals,{boundaries=[]}={}){
 const edges=[...new Set(boundaries)].sort((a,b)=>a-b);if(edges.some(x=>!Number.isSafeInteger(x)||x<0))throw Error('CAPTION_BOUNDARIES');const region=w=>edges.filter(t=>t<=(w.start_ticks+w.end_ticks)/2).length;
 const words=[];for(const raw of [...intervals].filter(w=>w.id!=='utterance').sort((a,b)=>a.start_ticks-b.start_ticks)){const w={...raw,text:raw.text.trim()};const r=region(w),a=edges[r-1],z=edges[r];if(a!==undefined)w.start_ticks=Math.max(w.start_ticks,a);if(z!==undefined)w.end_ticks=Math.min(w.end_ticks,z);w.caption_region=r;if(!w.text||words.some(p=>p.start_ticks===w.start_ticks&&p.end_ticks===w.end_ticks&&p.text===w.text))continue;const prior=words.at(-1);if(prior&&/^['’]/.test(w.text)){prior.text+=w.text;prior.end_ticks=w.end_ticks;}else words.push(w);}
 const out=[];let group=[];const flush=()=>{if(group.length){out.push({start_ticks:group[0].start_ticks,end_ticks:group.at(-1).end_ticks,text:group.map(w=>w.text).join(' '),caption_region:group[0].caption_region});group=[];}};
 for(const w of words){if(group.length&&(w.caption_region!==group[0].caption_region||w.start_ticks-group.at(-1).end_ticks>45000||group.map(x=>x.text).join(' ').length+w.text.length>38||group.length>=7))flush();group.push(w);if(/[.!?]$/.test(w.text)&&w.end_ticks-group[0].start_ticks>=58500)flush();}flush();
 for(let i=0;i<out.length;i++){const c=out[i],p=out[i-1];if(c.end_ticks-c.start_ticks<58500&&p&&c.caption_region===p.caption_region&&c.start_ticks-p.end_ticks<=45000&&p.text.length+c.text.length<55){p.text+=' '+c.text;p.end_ticks=c.end_ticks;out.splice(i--,1);}}return out.map(({caption_region,...c})=>c);
}

// Structural concerns are review evidence, never permission to rewrite spoken words.
export function captionEditorialReview(words,captions){
 const concerns=[],seen=new Map(),plain=s=>String(s).toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');let prior=null;
 for(const w of [...words].sort((a,b)=>a.start_ticks-b.start_ticks)){
  if(w.id==='utterance'||!String(w.text||'').trim())continue;
  if(w.id&&seen.has(w.id)){const old=seen.get(w.id);if(old.start_ticks!==w.start_ticks||old.end_ticks!==w.end_ticks)concerns.push({kind:'source_word_ownership_review',source_ids:[w.id],start_ticks:w.start_ticks,end_ticks:w.end_ticks,automatic_correction:false});}else if(w.id)seen.set(w.id,w);
  if(prior&&plain(prior.text)&&plain(prior.text)===plain(w.text)&&w.start_ticks-prior.end_ticks<=90000&&w.start_ticks>=prior.start_ticks)concerns.push({kind:'repeated_word_requires_source_listening',source_ids:[prior.id,w.id].filter(Boolean),start_ticks:prior.start_ticks,end_ticks:w.end_ticks,text:[prior.text.trim(),w.text.trim()].join(' '),distinct_observations_prove_spoken_repetition:false,automatic_correction:false});
  prior=w;
 }
 for(const c of captions){const text=String(c.text||'');if(/\b[a-z][a-z'’]*\s+(?:That['’]s|Yeah\.|Yes\.|No\.)/.test(text))concerns.push({kind:'possible_mixed_dialogue_fragment',start_ticks:c.start_ticks,end_ticks:c.end_ticks,text,independent_speaker_attribution:false,automatic_correction:false});if(text.trim().split(/\s+/).length>10)concerns.push({kind:'caption_readability_review',start_ticks:c.start_ticks,end_ticks:c.end_ticks,word_count:text.trim().split(/\s+/).length,automatic_correction:false});}
 return{schema_version:1,status:concerns.length?'EDITORIAL_REVIEW_REQUIRED':'NO_STRUCTURAL_CONCERNS_DETECTED',concerns:concerns.slice(0,100),additional_concerns:Math.max(0,concerns.length-100),clock:'output_ticks_90000',listening_performed:false,word_accuracy_verified:false,source_quotations_modified:false,automatic_word_removal:false};
}
