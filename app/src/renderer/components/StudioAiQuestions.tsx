import { useState } from "react";

export type SetupQuestion = {
  label: string;
  prompt: string;
  value: string;
  choices: { id: string; label: string }[];
  answer: (id: string) => void;
};

export function StudioAiQuestions({ questions, busy }: { questions: SetupQuestion[]; busy: boolean }) {
  const [index, setIndex] = useState(() => {
    const first = questions.findIndex(q => !q.value);
    return first < 0 ? questions.length : first;
  });
  const q = questions[index];
  return <div className="studio-questions">
    {questions.some(item => item.value) && <div className="edit-replies" aria-label="Your answers">
      {questions.map((item,i) => item.value && <button type="button" key={item.label} disabled={busy}
        title={"Change "+item.label} onClick={() => setIndex(i)}>{item.label} · {item.choices.find(c=>c.id===item.value)?.label ?? "Unavailable"}</button>)}
    </div>}
    {q ? <><p>{q.prompt}</p><div className="edit-replies">{q.choices.map(choice =>
      <button type="button" key={choice.id} disabled={busy} aria-pressed={q.value===choice.id}
        onClick={() => { q.answer(choice.id); setIndex(index+1); }}>{choice.label}</button>)}</div>
      {!q.choices.length && <small>No matching recordings in this episode.</small>}
      {index>0&&<button type="button" disabled={busy} onClick={()=>setIndex(index-1)}>Previous question</button>}</> :
      <button type="button" disabled={busy} onClick={()=>setIndex(0)}>Review answers</button>}
  </div>;
}
