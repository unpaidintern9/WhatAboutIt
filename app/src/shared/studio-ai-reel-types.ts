/** Dedicated derived portrait reel. Never modifies a saved episode draft. */
export type ReelLayout="speaker-a"|"speaker-b"|"stack"|"wide";
export type ReelMode=ReelLayout|"auto";
export type ReelRequest={episodeId:string;expectedIdentity:string;startMs:number;endMs:number;cameraA:string;cameraB:string;micA:string;micB:string;wideCamera?:string;mode:ReelMode;syncConfirmed:true;captions:boolean};
export type ReelSource={id:string;kind:"audio"|"video";durationMs:number;offsetMs:number;focusX:number;focusY:number;gain?:number;brightness?:number;sha256:string;bytes:number};
export type ReelShot={startMs:number;endMs:number;layout:ReelLayout;reason:string};
export type ReelCaption={startMs:number;endMs:number;text:string};
export type ReelPlan={id:string;episodeId:string;draftVersion:number;sourceRevision:string;startMs:number;endMs:number;cameraA:string;cameraB:string;micA:string;micB:string;wideCamera?:string;mode:ReelMode;sourceChecks:ReelSource[];shots:ReelShot[];captions:ReelCaption[];captionReview?:{status:string;concerns:ReadonlyArray<{kind:string;start_ticks:number;end_ticks:number;automatic_correction:false}>;additional_concerns:number;listening_performed:false;word_accuracy_verified:false;automatic_word_removal:false};captionTiming:"centisecond-nearest";audio:"continuous-two-microphone-mix";width:1080;height:1920;fps:30;qualityStatus:"EDITORIAL_REVIEW_REQUIRED";planHash:string;expiresAt:number};
export type ReelReceipt={id:string;episodeId:string;planHash:string;sha256:string;bytes:number;width:number;height:number;fps:number;durationMs:number;playbackUrl:string;qualityStatus:"EDITORIAL_REVIEW_REQUIRED";technicalStatus:"TECHNICALLY_VERIFIED";ownerApproved:false;audio:"continuous-two-microphone-mix";shotCount:number;captionCount:number};
