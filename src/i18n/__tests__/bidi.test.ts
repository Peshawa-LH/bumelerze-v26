import { firstStrongDirection, leadWithRtlMark } from "../bidi";

describe("firstStrongDirection", () => {
  it("takes the direction of the first letter", () => {
    expect(firstStrongDirection("سڵاو، چۆنی؟")).toBe("rtl");
    expect(firstStrongDirection("مرحبا")).toBe("rtl");
    expect(firstStrongDirection("Silav, tu çawa yî?")).toBe("ltr");
    expect(firstStrongDirection("Hello سڵاو")).toBe("ltr");
    expect(firstStrongDirection("سڵاو Hello")).toBe("rtl");
  });

  it("skips digits (also Eastern Arabic-Indic ones), punctuation and emoji", () => {
    expect(firstStrongDirection("١٢ کم")).toBe("rtl");
    expect(firstStrongDirection("12 km")).toBe("ltr");
    expect(firstStrongDirection("😮 !! Hello")).toBe("ltr");
    expect(firstStrongDirection("(٣) ٪")).toBeNull();
  });

  it("skips @usernames and isolated runs, as a browser skips isolates", () => {
    expect(firstStrongDirection("@shirin سڵاو")).toBe("rtl");
    expect(firstStrongDirection("\u2066bml20170001\u2069 بوومەلەرزە")).toBe("rtl");
  });

  it("has no direction for text without letters", () => {
    expect(firstStrongDirection("")).toBeNull();
    expect(firstStrongDirection("12:30 · 45%")).toBeNull();
  });
});

describe("leadWithRtlMark (A2-1, Android parity sweep 2026-12-03)", () => {
  const RLM = "‏";

  it("starts a right-to-left sentence that opens with a Latin word with a right-to-left mark", () => {
    expect(leadWithRtlMark("PGA ی دیزاین")).toBe(`${RLM}PGA ی دیزاین`);
    expect(leadWithRtlMark("Sa لە T = ١.٠ چرکە")).toBe(`${RLM}Sa لە T = ١.٠ چرکە`);
    expect(leadWithRtlMark("٠.٥g (ناوچەی V)")).toBe(`${RLM}٠.٥g (ناوچەی V)`);
    expect(leadWithRtlMark("USGS ئەم ڕووداوە تۆمار دەکات")).toBe(
      `${RLM}USGS ئەم ڕووداوە تۆمار دەکات`,
    );
  });

  it("leaves text that already starts right to left alone", () => {
    expect(leadWithRtlMark("کەمترین Cs = ٠.٠٤٤·SDS·I")).toBe("کەمترین Cs = ٠.٠٤٤·SDS·I");
    expect(leadWithRtlMark("١٢ کم لە هەولێرەوە")).toBe("١٢ کم لە هەولێرەوە");
    expect(leadWithRtlMark("⁦MP.KIR1⁩ · ٩٤ کم")).toBe("⁦MP.KIR1⁩ · ٩٤ کم");
  });

  it("leaves text without any right-to-left letter alone (codes, addresses, English)", () => {
    expect(leadWithRtlMark("Ss (g)")).toBe("Ss (g)");
    expect(leadWithRtlMark("EC8 B")).toBe("EC8 B");
    expect(leadWithRtlMark("name@example.com")).toBe("name@example.com");
    expect(leadWithRtlMark("Ss ١.٢٢g / S1 ٠.٤٩g")).toBe("Ss ١.٢٢g / S1 ٠.٤٩g");
    expect(leadWithRtlMark("")).toBe("");
  });

  it("does not add a second mark", () => {
    expect(leadWithRtlMark(`${RLM}PGA ی دیزاین`)).toBe(`${RLM}PGA ی دیزاین`);
  });
});
