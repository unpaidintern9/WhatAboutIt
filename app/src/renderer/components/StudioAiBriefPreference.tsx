import {useState} from "react";
import {briefs,type Brief} from "./studio-ai-brief";

type Props = {brief: Brief; scope: string; busy: boolean; reuse: (brief: Brief) => void};
export function StudioAiBriefPreference({brief,scope,busy,reuse}: Props) {
  const key = JSON.stringify(["studio-editing-answers-v1",scope,brief.goal]);
  const [saved,setSaved] = useState<string[]|undefined>(() => {
    try {
      const answers:unknown = JSON.parse(localStorage.getItem(key) ?? "null");
      if (Array.isArray(answers) && answers.length===briefs[brief.goal].questions.length &&
          answers.every(a=>typeof a==="string" && a.trim() && a.length<=1200)) return answers;
    } catch { /* Preferences are optional on restricted profiles. */ }
  });
  const [notice,setNotice]=useState("");
  const complete=brief.answers.length===briefs[brief.goal].questions.length;
  const same=complete && saved?.every((answer,i)=>answer===brief.answers[i]);
  function save(answers?:string[]) {
    try {
      if(answers)localStorage.setItem(key,JSON.stringify(answers));
      else localStorage.removeItem(key);
      setSaved(answers);setNotice(answers?"Answers saved on this computer.":"Saved answers cleared.");
    } catch { setNotice("Studio couldn’t update these answers on this computer."); }
  }
  if (!complete && !saved) return null;
  return <div className="edit-replies" aria-label="Saved editing answers">
    {!complete && saved && <button type="button" disabled={busy} onClick={()=>reuse({goal:brief.goal,answers:saved})}>Use my saved answers</button>}
    {complete && !same && <button type="button" disabled={busy} onClick={()=>save(brief.answers)}>Remember these answers on this computer</button>}
    {saved && <button type="button" disabled={busy} onClick={()=>save()}>Forget saved answers</button>}
    {notice && <small role="status">{notice}</small>}
  </div>;
}
