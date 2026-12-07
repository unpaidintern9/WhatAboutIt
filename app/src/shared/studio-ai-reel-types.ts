/** Dedicated derived portrait reel. Never modifies a saved episode draft. */
export type ReelLayout="speaker-a"|"speaker-b"|"stack"|"wide";
export type ReelMode=ReelLayout|"auto";
export type ReelCaptionSize="standard"|"compact";
export type ReelAudioTreatment=Pick<import("./timeline").TimelineTrack,"audioPreset"|"noiseReduction"|"noiseGateDb"|"deEsser"|"compression"|"eqLowDb"|"eqMidDb"|"eqHighDb">;
export type ReelMastering={targetLufs:number;truePeakDb:number};
export type ReelLoudness={integratedLufs:number;truePeakDb:number;targetLufs:number;targetTruePeakDb:number;withinTolerance:boolean};
export type ReelAudioAssessment={measurement:"sample-dbfs"|"unavailable";meanDbfs?:number;peakDbfs?:number;samples?:number;flags:("measurement-unavailable"|"quiet-mix"|"peak-near-full-scale"|"revision-quieter")[]};
export type ReelSourceBasis="native-original"|"verified-editor-copy";
export type ReelSpeechEvidence={method:"isolated-whisper-speech-v1";model:string;intervalsA:{startMs:number;endMs:number}[];intervalsB:{startMs:number;endMs:number}[]};
export type ReelFaceTrack={cameraId:string;method:"windows-face-geometry-v1";sampleCount:number;singleFaceSamples:number;points:{atMs:number;x:number;y:number}[]};
export type ReelRequest={episodeId:string;expectedIdentity:string;startMs:number;endMs:number;cameraA:string;cameraB:string;micA:string;micB:string;wideCamera?:string;mode:ReelMode;syncConfirmed:true;captions:boolean;captionSize?:ReelCaptionSize;enhanceAudio?:boolean;sourceBasis?:ReelSourceBasis;speechAware?:boolean;faceCenter?:boolean;priorReelId?:string};
export type ReelPictureTreatment = Omit<import("./studio-picture-treatment").PictureTreatment, "brightness">;
export type ReelSource={id:string;kind:"audio"|"video";durationMs:number;offsetMs:number;focusX:number;focusY:number;gain?:number;brightness?:number;pictureTreatment?:ReelPictureTreatment;audioTreatment?:ReelAudioTreatment;protectedOriginal?:{sha256:string;bytes:number};sha256:string;bytes:number};
export type ReelShot={startMs:number;endMs:number;layout:ReelLayout;reason:string};
export type ReelCaption={startMs:number;endMs:number;text:string};
export type ReelPlan={id:string;episodeId:string;draftVersion:number;sourceRevision:string;priorReelId?:string;startMs:number;endMs:number;cameraA:string;cameraB:string;micA:string;micB:string;wideCamera?:string;mode:ReelMode;sourceChecks:ReelSource[];shots:ReelShot[];captions:ReelCaption[];mastering?:ReelMastering;speechEvidence?:ReelSpeechEvidence;faceTracks?:ReelFaceTrack[];sourceBasis?:ReelSourceBasis;captionSize?:ReelCaptionSize;captionReview?:{status:string;concerns:ReadonlyArray<{kind:string;start_ticks:number;end_ticks:number;automatic_correction:false}>;additional_concerns:number;listening_performed:false;word_accuracy_verified:false;automatic_word_removal:false};captionTiming:"centisecond-nearest";audio:"continuous-two-microphone-mix";width:1080;height:1920;fps:30;qualityStatus:"EDITORIAL_REVIEW_REQUIRED";planHash:string;expiresAt:number};
export type ReelRevisionSource=Pick<ReelPlan,"draftVersion"|"sourceRevision"|"startMs"|"endMs"|"cameraA"|"cameraB"|"micA"|"micB"|"wideCamera"|"mode">&{captions:boolean;captionSize?:ReelCaptionSize;enhanceAudio?:boolean;sourceBasis?:ReelSourceBasis;speechAware?:boolean;faceCenter?:boolean};
export type ReelReceipt={id:string;episodeId:string;planHash:string;sha256:string;bytes:number;width:number;height:number;fps:number;durationMs:number;playbackUrl:string;qualityStatus:"EDITORIAL_REVIEW_REQUIRED";technicalStatus:"TECHNICALLY_VERIFIED";ownerApproved:false;audio:"continuous-two-microphone-mix";shotCount:number;captionCount:number;audioAssessment?:ReelAudioAssessment;loudness?:ReelLoudness;revisionSource?:ReelRevisionSource;priorReelId?:string};

export type ReelBatchItem={plan:ReelPlan;status:"prepared"|"rendering"|"completed"|"failed"|"cancelled";message?:string;receipt?:ReelReceipt};
export type ReelBatch={id:string;episodeId:string;batchHash:string;items:ReelBatchItem[];expiresAt:number;status:"prepared"|"running"|"finished"};
