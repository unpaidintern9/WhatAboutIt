// Optional enhancement policy: recommendations never spend compute by themselves.
export const ENHANCEMENT_MODELS={'voice-restoration':'Resemble Enhance','audio-separation':'Demucs','video-upscale':'Real-ESRGAN','subject-segmentation':'SAM 2.1','frame-interpolation':'RIFE'};
const operations=Object.keys(ENHANCEMENT_MODELS);
export function enhancementPolicy(input={}){
 if(!input||typeof input!=='object'||Array.isArray(input))throw Error('Invalid enhancement policy');
 const requested=input.requested??[],disabled=input.disabled??[],quality=input.source_quality??{};
 if(!quality||typeof quality!=='object'||Array.isArray(quality)||Object.keys(quality).some(k=>!['noisy','degraded_voice','music_mix','low_resolution','background_change','motion_smoothing'].includes(k)||typeof quality[k]!=='boolean'))throw Error('Invalid source quality observations');
 if(!Array.isArray(requested)||!Array.isArray(disabled)||[...requested,...disabled].some(x=>!operations.includes(x)))throw Error('Unknown enhancement capability');
 if(input.apply!==undefined&&typeof input.apply!=='boolean')throw Error('Enhancement apply must be explicit boolean');
 const recommendations=[];
 for(const [flag,op] of [['degraded_voice','voice-restoration'],['music_mix','audio-separation'],['low_resolution','video-upscale'],['background_change','subject-segmentation'],['motion_smoothing','frame-interpolation']])if(quality[flag]===true)recommendations.push(op);
 const selected=input.apply===true?[...new Set(requested)].filter(x=>!disabled.includes(x)):[];
 if(selected.length&&(!Number.isFinite(input.budget_usd)||input.budget_usd<=0||input.budget_usd>1))throw Error('Explicit bounded enhancement budget required');
 const maxFrames=input.max_frames??128;if(!Number.isInteger(maxFrames)||maxFrames<2||maxFrames>1024)throw Error('Invalid per-segment frame budget');
 const nfe=input.nfe??8;if(![4,8,16,32,64].includes(nfe))throw Error('Invalid restoration quality profile');
 const stem=input.audio_stem??'original';if(!['original','vocals','accompaniment','bass','drums','other'].includes(stem)||stem!=='original'&&!selected.includes('audio-separation'))throw Error('Explicit separated stem selection requires Demucs');
 if(input.instructions!==undefined&&(typeof input.instructions!=='string'||input.instructions.length>1000))throw Error('Enhancement instructions exceed contract');
 const imageSize=input.image_size??256;if(![256,512,1024].includes(imageSize))throw Error('Invalid segmentation resolution');
 return {schema_version:1,apply:input.apply===true,selected,disabled:[...new Set(disabled)],recommendations:recommendations.filter(x=>!disabled.includes(x)),source_quality:quality,instructions:input.instructions||'',audio_stem:stem,allow_double_denoising:input.allow_double_denoising===true,budget_usd:input.budget_usd??0,max_frames:maxFrames,nfe,image_size:imageSize,preview:input.preview!==false,failure_policy:'retain_last_usable_source',originals:'immutable',expensive_execution:'explicit_requested_only'};
}
export function stageOrder(policy,kind){return (kind==='audio'?['audio-separation','voice-restoration']:['video-upscale','subject-segmentation','frame-interpolation']).filter(x=>policy.selected.includes(x));}
export function validateRecommendations(values){if(!Array.isArray(values)||values.some(x=>!operations.includes(x)))return [];return [...new Set(values)];}
export function shouldDenoise(policy,restorationSucceeded=false){
 if(restorationSucceeded&&!policy.allow_double_denoising)return false;
 if(policy.selected.includes('audio-separation')&&policy.audio_stem==='original'&&policy.source_quality.noisy!==true)return false;
 return policy.source_quality.noisy!==false;
}

// Non-generative, bounded FFmpeg settings. No model is selected by this profile.
export function naturalHDProfile(value={}){
 const allowed=['schema_version','exposure','white_balance','contrast','saturation','denoise','sharpen','scaling','allow_synthetic_detail','allow_synthetic_frames','advanced_models'];
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!allowed.includes(k)))throw Error('NATURAL_HD_OPTION');
 const p={schema_version:1,exposure:true,white_balance:true,contrast:1,saturation:1,denoise:0,sharpen:0,scaling:'lanczos',allow_synthetic_detail:false,allow_synthetic_frames:false,advanced_models:[],...value};
 if(p.schema_version!==1||typeof p.exposure!=='boolean'||typeof p.white_balance!=='boolean'||!Number.isFinite(p.contrast)||p.contrast<.98||p.contrast>1.02||!Number.isFinite(p.saturation)||p.saturation<.96||p.saturation>1.04||!Number.isFinite(p.denoise)||p.denoise<0||p.denoise>1||!Number.isFinite(p.sharpen)||p.sharpen<0||p.sharpen>.25||p.scaling!=='lanczos'||p.allow_synthetic_detail!==false||p.allow_synthetic_frames!==false||!Array.isArray(p.advanced_models)||p.advanced_models.length)throw Error('NATURAL_HD_IDENTITY_OR_BOUNDS');return p;
}

export const VOICE_PRESERVATION=Object.freeze({original_voices:true,voice_cloning:false,synthetic_dialogue:false,pitch_shift:false,voice_transformation:false,meaningful_speech_removal:false});
export function voicePreservation(p=VOICE_PRESERVATION){if(!p||typeof p!=='object'||Array.isArray(p)||Object.keys(p).some(k=>!Object.hasOwn(VOICE_PRESERVATION,k)||p[k]!==VOICE_PRESERVATION[k]))throw Error('VOICE_PRESERVATION');return {...VOICE_PRESERVATION};}
export function audioProcessing(value={}){const defaults={preset:'natural-podcast',microphone_gains:{},highpass_hz:0,lowpass_hz:0,compressor:false,voice_preservation:voicePreservation()},allowed=Object.keys(defaults);if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!allowed.includes(k)))throw Error('AUDIO_PROCESSING_OPTION');const p={...defaults,...value,voice_preservation:voicePreservation(value.voice_preservation)};if(!['natural-podcast','clean-social','microphone-balance','speech-clarity'].includes(p.preset)||!p.microphone_gains||typeof p.microphone_gains!=='object'||Array.isArray(p.microphone_gains)||Object.keys(p.microphone_gains).length>8||Object.entries(p.microphone_gains).some(([id,g])=>!/^[a-zA-Z0-9_-]{1,64}$/.test(id)||!Number.isFinite(g)||g<.5||g>2)||!Number.isFinite(p.highpass_hz)||p.highpass_hz!==0&&(p.highpass_hz<60||p.highpass_hz>140)||!Number.isFinite(p.lowpass_hz)||p.lowpass_hz!==0&&(p.lowpass_hz<8000||p.lowpass_hz>16000)||typeof p.compressor!=='boolean')throw Error('AUDIO_PROCESSING_BOUNDS');return p;}
