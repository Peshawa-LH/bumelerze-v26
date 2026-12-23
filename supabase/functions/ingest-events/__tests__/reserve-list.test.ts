import { writeReserveList, type ReserveStore } from "../reserve-list";

function store(over: Partial<ReserveStore> = {}) {
  const calls: string[] = [];
  const base: ReserveStore = {
    build: async () => ({ v: 1, builtAt: 42, parts: {} }),
    upload: async (body) => void calls.push(`upload ${body}`),
    markWritten: async (builtAt) => void calls.push(`mark ${builtAt}`),
  };
  return { calls, store: { ...base, ...over } };
}

describe("writeReserveList", () => {
  it("uploads the list as built, then marks it written", async () => {
    const { calls, store: s } = store();
    await expect(writeReserveList(s)).resolves.toBe(true);
    expect(calls).toEqual(['upload {"v":1,"builtAt":42,"parts":{}}', "mark 42"]);
  });

  it("writes nothing while the file is still good", async () => {
    const { calls, store: s } = store({ build: async () => null });
    await expect(writeReserveList(s)).resolves.toBe(false);
    expect(calls).toEqual([]);
  });

  it("does not mark a file whose upload failed", async () => {
    const { calls, store: s } = store({
      upload: async () => {
        throw new Error("storage down");
      },
    });
    await expect(writeReserveList(s)).rejects.toThrow("storage down");
    expect(calls).toEqual([]);
  });
});
