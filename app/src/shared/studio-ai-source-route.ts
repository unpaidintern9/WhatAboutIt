/** A local Studio episode is never a cloud media source until catalog ownership is verified. */
export function cloudEpisodeContext<T extends {id:string}>(selected:T|undefined,explicit:T|undefined,verifiedId:string|undefined):T|undefined {
  if(!selected)return undefined;
  return explicit?.id===selected.id||verifiedId===selected.id?selected:undefined;
}

export function localReelIntent(text:string):boolean {
  return /\b(?:make|create|generate|render|find|pick|pull|give|choose|prepare|propose|plan|need|want)\b.{0,160}\b(?:reels?|shorts?|clips?|highlights?)\b/i.test(text);
}
