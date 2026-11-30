import i18n from "@/i18n";

import { impactLine } from "../HideSheet";

describe("hidden earthquakes: parts are joined per language", () => {
  afterEach(async () => {
    await i18n.changeLanguage("en");
  });

  it("English keeps the middle dot", async () => {
    await i18n.changeLanguage("en");
    const line = impactLine(i18n.t, "en", { feltReports: 2, safetyCheckins: 1, onHome: true });
    expect(line.split(" · ")).toHaveLength(3);
  });

  it.each(["ckb", "ar"])("%s joins the impact line and the row with the Arabic comma", async (lang) => {
    await i18n.changeLanguage(lang);
    const line = impactLine(i18n.t, lang, { feltReports: 2, safetyCheckins: 1, onHome: true });
    expect(line).not.toContain("·");
    expect(line.split("، ")).toHaveLength(3);
    const row = i18n.t("admin.hiddenEvents.row", { date: "D", reason: "R" });
    expect(row).not.toContain("·");
    expect(row).toContain("D، R");
  });
});
