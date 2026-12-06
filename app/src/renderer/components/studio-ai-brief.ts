import { reviewedReactionRule } from "../../shared/studio-ai-v26-direction";

export const briefs = {
  "Find highlights": {
    task: "Find standalone highlights in the available episode evidence and include source timestamps.",
    questions: [
      { text: "What kind of moment are you looking for?", choices: ["A surprising take", "A funny exchange", "A clear takeaway"] },
      { text: "Who will be watching?", choices: ["New listeners", "Regular listeners", "Both"] }
    ]
  },
  "Create reels": {
    task: "Propose a reel from supported source material and let me review the plan before rendering. " + reviewedReactionRule,
    questions: [
      { text: "What should the reel do?", choices: ["Hook a new listener", "Tell a short story", "Teach one thing"] },
      { text: "How long should the reel be?", choices: ["15 seconds", "30 seconds", "60 seconds"] }
    ]
  },
  "Improve audio": {
    task: "Review available audio evidence and propose supported improvements. Identify any recordings or measurements still needed.",
    questions: [
      { text: "What sounds wrong?", choices: ["Background noise", "Uneven voices", "Speech is hard to hear"] },
      { text: "Where do you hear it?", choices: ["Host microphone", "Guest microphone", "The whole mix"] }
    ]
  }
};
export type Brief = { goal: keyof typeof briefs; answers: string[] };
export function briefMessage(brief: Brief) {
  const spec = briefs[brief.goal];
  return [spec.task, ...brief.answers.map((answer,i) => spec.questions[i].text+" "+answer)].join("\n");
}


export function requestedBrief(input: string): Brief["goal"] | undefined {
  const words = input.toLowerCase().trim().replace(/^(please |can you |could you )/, "").replace(/[.!?]+$/, "");
  if (/^(find|suggest|pick) (some |the )?(best )?highlights$/.test(words)) return "Find highlights";
  if (/^(make|create|plan) (a |some )?(social )?reels?$/.test(words)) return "Create reels";
  if (/^(fix|improve|clean up) (the |my |this )?(audio|sound)$/.test(words)) return "Improve audio";
}
