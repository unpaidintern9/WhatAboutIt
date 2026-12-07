import { describe, expect, it } from "vitest";
import { rememberShowReelStyle } from "./show-reel-memory";

describe("approved reel preferences", () => {
  it("reads both categories back as active and can safely be run twice", async () => {
    const memories: Record<string,unknown>[] = [];
    let writes = 0;
    async function call(path:string, body?:Record<string,unknown>) {
      if (body) {
        writes++;
        if (path.endsWith("/approve")) {
          const row = memories.find(row=>path.includes(String(row.id)));
          expect(body).toEqual({expected_revision:1});
          if (row) row.approved=true;
        } else {
          const note=(body.value as {note:string}).note;
          expect(note.length).toBeLessThanOrEqual(300);
          memories.push({...body,id:String(memories.length+1).padStart(32,"0"),revision:1,approved:false});
        }
      }
      return {memories,active:memories.filter(row=>row.approved).map(row=>({id:row.id}))};
    }
    await rememberShowReelStyle(call);
    await rememberShowReelStyle(call);
    expect(memories.map(x=>x.category)).toEqual(["brand-style","workflow"]);
    expect(writes).toBe(4);
  });
});
