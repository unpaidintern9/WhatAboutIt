// Geometry confidence is a heuristic admission score, not a detector probability.
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const copy=x=>structuredClone(x);
export function framingProfile(input={}){
 const vertical=input.aspect==='9:16';const p={schema_version:1,aspect:vertical?'9:16':'16:9',eye_line:.36,headroom:.06,caption_safe:.18,dead_zone:.08,sustain_seconds:.5,hold_seconds:1.2,max_pan_velocity:.08,max_pan_acceleration:.16,max_zoom_velocity:.03,min_zoom:1,max_zoom:1.6,zoom:vertical?1:1.15,minimum_quality:.6,association_distance:.25,...input};
 if(!['16:9','9:16'].includes(p.aspect))throw Error('FRAMING_ASPECT');
 for(const k of ['eye_line','headroom','caption_safe','dead_zone','sustain_seconds','hold_seconds','max_pan_velocity','max_pan_acceleration','max_zoom_velocity','min_zoom','max_zoom','zoom','minimum_quality','association_distance'])if(!Number.isFinite(p[k])||p[k]<0)throw Error('FRAMING_PARAMETER:'+k);
 if(p.eye_line<.2||p.eye_line>.6||p.dead_zone>.3||p.min_zoom<1||p.max_zoom>2||p.zoom<p.min_zoom||p.zoom>p.max_zoom||p.max_pan_velocity>.5||p.max_pan_acceleration>2||p.sustain_seconds>5||p.hold_seconds>10||p.minimum_quality>1||p.headroom>.25||p.caption_safe>.4)throw Error('FRAMING_RESOURCE_PROFILE');
 return p;
}
function box(face){const b={x_min:face.x_min,x_max:face.x_max,y_min:face.y_min,y_max:face.y_max};if(Object.values(b).some(n=>!Number.isFinite(n)||n<0||n>1)||b.x_max<=b.x_min||b.y_max<=b.y_min)return null;return b;}
const cx=b=>(b.x_min+b.x_max)/2,cy=b=>(b.y_min+b.y_max)/2;
function geometry(width,height,p,zoom){const aspect=p.aspect==='9:16'?9/16:16/9;let h=Math.min(height,width/aspect)/zoom,w=h*aspect;return {w:Math.floor(w/2)*2,h:Math.floor(h/2)*2};}
function target(b,eye,g,width,height,p){const x=cx(b)*width-g.w/2;let y=eye*height-p.eye_line*g.h;y=Math.min(y,b.y_min*height-p.headroom*g.h);return {x:clamp(x,0,width-g.w),y:clamp(y,0,height-g.h)};}
export function trackSubjects(faces,previous=[],nextId=0,camera='camera'){
 const used=new Set(),tracks=[];
 for(const f of faces){const b=box(f);if(!b)continue;const candidates=previous.filter(t=>!used.has(t.id)).map(t=>({t,d:Math.hypot(cx(t.box)-cx(b),cy(t.box)-cy(b))})).sort((a,b)=>a.d-b.d);const best=candidates[0],id=best&&best.d<.25?best.t.id:camera+':subject-'+nextId++;used.add(id);tracks.push({id,box:b,eye_y:Number.isFinite(f.eye_y)?f.eye_y:b.y_min+(b.y_max-b.y_min)*.4,raw_confidence:f.confidence??null,quality:Number.isFinite(f.geometry_quality)?f.geometry_quality:1,landmark_count:f.landmark_count||0});}
 return {tracks,next_id:nextId};
}
export function framingStep(previous,observation,{width,height,camera='camera',profile={},subject_id}={}){
 const p=framingProfile(profile),tick=observation.timestamp_ticks;if(!Number.isSafeInteger(tick)||width<64||height<64)throw Error('FRAMING_GEOMETRY');
 let s=previous?copy(previous):{schema_version:1,camera,subject_id:null,next_subject_id:0,subjects:[],last_tick:null,last_reliable_tick:null,last_reliable_detection:null,crop:null,target_crop:null,velocity:{x:0,y:0},zoom:p.zoom,tracking_quality:0,pending_since:null,loss_since:null};
 if(s.camera!==camera)throw Error('CAMERA_STATE_SCOPE');if(s.last_tick!==null&&tick<=s.last_tick)throw Error('NON_MONOTONIC_CAMERA_TIME');const dt=s.last_tick===null?0:(tick-s.last_tick)/90000;if(dt>2)throw Error('FRAMING_SAMPLE_GAP_REQUIRES_BOUNDED_STEPS');
 const associated=trackSubjects(observation.faces||[],s.subjects,s.next_subject_id,camera);s.next_subject_id=associated.next_id;
 // Keep the same subject through reordered detections; never automatically jump to another face.
 const requested=subject_id||s.subject_id;let subject=requested?associated.tracks.find(t=>t.id===requested):associated.tracks.sort((a,b)=>(b.box.x_max-b.box.x_min)*(b.box.y_max-b.box.y_min)-(a.box.x_max-a.box.x_min)*(a.box.y_max-a.box.y_min))[0];
 const good=subject&&subject.quality>=p.minimum_quality&&(!s.last_reliable_detection||Math.hypot(cx(subject.box)-cx(s.last_reliable_detection.box),cy(subject.box)-cy(s.last_reliable_detection.box))<=p.association_distance);
 let mode='hold';const g=geometry(width,height,p,s.zoom);
 if(good){s.subject_id=subject.id;s.last_reliable_detection=subject;s.last_reliable_tick=observation.source_timestamp_ticks??tick;s.loss_since=null;s.tracking_quality=subject.quality;s.subjects=associated.tracks;const t=target(subject.box,subject.eye_y,g,width,height,p);
  if(!s.crop){s.crop={...t,width:g.w,height:g.h};s.target_crop=copy(s.crop);mode='initial-composition';}
  const anchorX=s.crop.x+s.crop.width/2,errorX=Math.abs(cx(subject.box)*width-anchorX),desiredEye=s.crop.y+p.eye_line*s.crop.height,errorY=Math.abs(subject.eye_y*height-desiredEye),headClipped=subject.box.y_min*height<s.crop.y+p.headroom*s.crop.height;
  if(errorX>p.dead_zone*s.crop.width||errorY>p.dead_zone*s.crop.height||headClipped){s.pending_since??=tick;if((tick-s.pending_since)/90000>=p.sustain_seconds){s.target_crop={...t,width:g.w,height:g.h};mode='intentional-reframe';}}else{s.pending_since=null;s.target_crop={...s.crop};mode='locked';}
 }else{s.loss_since??=tick;s.tracking_quality=0;s.pending_since=null;if(!s.crop){s.crop={x:(width-g.w)/2,y:(height-g.h)/2,width:g.w,height:g.h};s.target_crop=copy(s.crop);}if((tick-s.loss_since)/90000>p.hold_seconds){s.target_crop={x:(width-g.w)/2,y:(height-g.h)/2,width:g.w,height:g.h};mode='slow-fallback';}else mode='tracking-loss-hold';}
 // Zoom is explicit, rate limited and never inferred from temporary face absence.
 const dz=clamp(p.zoom-s.zoom,-p.max_zoom_velocity*dt,p.max_zoom_velocity*dt);s.zoom=clamp(s.zoom+dz,p.min_zoom,p.max_zoom);
 const size=geometry(width,height,p,s.zoom);s.crop.width=size.w;s.crop.height=size.h;
 for(const axis of ['x','y']){const limit=(axis==='x'?width:height)-(axis==='x'?size.w:size.h),distance=clamp(s.target_crop[axis],0,limit)-s.crop[axis],scale=axis==='x'?width:height,amax=p.max_pan_acceleration*scale,vmax=p.max_pan_velocity*scale,desired=Math.sign(distance)*Math.min(vmax,Math.abs(distance)*3,Math.sqrt(2*amax*Math.abs(distance)));const v=clamp(desired,s.velocity[axis]-amax*dt,s.velocity[axis]+amax*dt),next=clamp(s.crop[axis]+v*dt,0,limit);s.velocity[axis]=dt?(next-s.crop[axis])/dt:0;s.crop[axis]=next;}
 s.last_tick=tick;const b=s.last_reliable_detection?.box;
 return {state:s,frame:{timestamp_ticks:tick,subject_id:s.subject_id,crop:copy(s.crop),zoom:s.zoom,velocity:copy(s.velocity),quality:s.tracking_quality,raw_detector_confidence:subject?.raw_confidence??null,confidence_semantics:'landmark_geometry_heuristic_not_probability',mode,headroom_violation:Boolean(good&&b.y_min*height<s.crop.y-1),center_error_crop_width:good?(cx(subject.box)*width-s.crop.x-s.crop.width/2)/s.crop.width:null,eye_line_error_crop_height:good?(subject.eye_y*height-s.crop.y)/s.crop.height-p.eye_line:null}};
}
export function frameCamera(observations,options,previous=null,{start_ticks,end_ticks,fps=30}={}){
 const sorted=[...observations].sort((a,b)=>a.timestamp_ticks-b.timestamp_ticks),step=90000/fps;if(!Number.isInteger(step))throw Error('INTEGER_FRAME_GRID_REQUIRED');let state=previous,index=0,latest={faces:[]};const frames=[];start_ticks??=sorted[0]?.timestamp_ticks??0;end_ticks??=(sorted.at(-1)?.timestamp_ticks??start_ticks)+step;
 for(let t=start_ticks;t<end_ticks;t+=step){while(index<sorted.length&&sorted[index].timestamp_ticks<=t)latest=sorted[index++];const observed=t-latest.timestamp_ticks>90000?{faces:[]}:latest;const r=framingStep(state,{timestamp_ticks:t,source_timestamp_ticks:observed.timestamp_ticks??t,faces:observed.faces||[]},options);state=r.state;frames.push(r.frame);}return {schema_version:1,frames,state,source_geometry:{width:options.width,height:options.height},profile:framingProfile(options.profile),cadence_fps:fps};
}
