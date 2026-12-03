/**
 * A2-1 (Android parity sweep 2026-12-03): Android ignores `writingDirection`;
 * a paragraph takes its direction from its first letter. A Sorani or Arabic
 * sentence that opens with a Latin word ("PGA ی دیزاین", "Sa لە T = …",
 * "{{network}} ئەم ڕووداوە …") was laid out left to right, its words in the
 * wrong order. On the phones every translation in a right-to-left language
 * that opens with a Latin word now starts with a right-to-left mark. The web
 * pins direction with `dir` instead and is left as it is.
 */
import { Platform } from "react-native";

import i18n from "@/i18n";

const RLM = "‏";

describe("right-to-left mark in front of Latin-first translations", () => {
  const original = Platform.OS;
  afterEach(() => {
    Platform.OS = original;
  });

  it.each(["android", "ios"] as const)(
    "%s: Sorani and Arabic sentences that open with a Latin word",
    (os) => {
      Platform.OS = os;
      expect(i18n.t("handbook.rows.pga.label", { lng: "ckb" })).toBe(
        `${RLM}PGA ی دیزاین`,
      );
      expect(
        i18n.t("handbook.spectrum.table.saAtOneSecond", { lng: "ckb" }).startsWith(RLM),
      ).toBe(true);
      expect(
        i18n.t("eventDetail.sourceProviderTitle", {
          lng: "ckb",
          network: "USGS",
          title: "29 km S of Halabja",
        }),
      ).toMatch(new RegExp(`^${RLM}USGS `));
      expect(i18n.t("handbook.rows.pga.label", { lng: "ar" }).startsWith(RLM)).toBe(
        /^[A-Za-z]/.test(
          i18n.t("handbook.rows.pga.label", { lng: "ar" }).replace(RLM, ""),
        ),
      );
    },
  );

  it("leaves Sorani sentences that open with a Sorani word, and English, alone", () => {
    Platform.OS = "android";
    expect(i18n.t("handbook.rows.pga.label", { lng: "en" }).startsWith(RLM)).toBe(false);
    expect(i18n.t("tabs.settings", { lng: "ckb" }).startsWith(RLM)).toBe(false);
  });

  it("leaves the web alone (it pins direction with dir)", () => {
    Platform.OS = "web";
    expect(i18n.t("handbook.rows.pga.label", { lng: "ckb" })).toBe("PGA ی دیزاین");
  });
});
