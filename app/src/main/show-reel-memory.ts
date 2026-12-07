import { createHash } from "node:crypto";
import { showReelPreferences } from "../shared/show-reel-style";
type Data = Record<string, unknown>;
type Memory = {
  id: string;
  scope: string;
  category: string;
  approved: boolean;
  revision: number;
  value?: Data;
};
type Preference = (typeof showReelPreferences)[number];
type Call = (path: string, body?: Data) => Promise<Data>;

function matchingMemory(data: Data, preference: Preference) {
  const records: Memory[] = Array.isArray(data.memories) ? data.memories : [];
  return records.find(
    (memory) =>
      memory?.scope === "brand" &&
      memory.category === preference.category &&
      Object.keys(memory.value ?? {}).length ===
        Object.keys(preference.value).length &&
      Object.entries(preference.value).every(
        ([key, val]) => memory.value?.[key] === val,
      ),
  );
}

export async function rememberShowReelStyle(call: Call) {
  const route = "/v1/memories";
  let data = await call(route);
  for (const preference of showReelPreferences) {
    let memory = matchingMemory(data, preference);
    if (!memory) {
      // Retried saves of the same approved wording share a backend idempotency key.
      const idempotencyKey = createHash("sha256")
        .update(JSON.stringify(preference))
        .digest("hex");
      await call(route, {
        ...preference,
        scope: "brand",
        project: null,
        source: { kind: "explicit-user-preference" },
        idempotency_key: idempotencyKey,
      });
      data = await call(route);
      memory = matchingMemory(data, preference);
    }
    if (
      !memory ||
      !/^[a-f0-9]{32}$/.test(memory.id) ||
      !Number.isSafeInteger(memory.revision)
    )
      throw Error("Studio couldn’t verify the saved reel preference.");
    if (!memory.approved) {
      await call(route + "/" + memory.id + "/approve", {
        expected_revision: memory.revision,
      });
      data = await call(route);
    }
    if (
      !matchingMemory(data, preference)?.approved ||
      !Array.isArray(data.active) ||
      !data.active.some((row) => row.id === memory.id)
    )
      throw Error("The reel preference is saved but has not become active.");
  }
  return data;
}
