import { useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { useTranslation } from "react-i18next";

import { a11yState } from "@/lib/a11y-state";
import { useTheme, nativeFontFamily, READING_START } from "@/theme";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { directionProps, directionStyle } from "@/i18n";
import type { Isc2025Result } from "../../types";
import type { SpectrumCodeValues } from "../types";
import { CHART_DEFAULT_T_MAX, CHART_EXTENDED_T_MAX } from "../config";
import { computeSpectrumParameters, governingCs } from "../compute";
import { buildEc8Curve, ec8Parameters, type Ec8GroundType } from "../ec8";
import { methodDuplicatesIsc, spectrumMethod, SPECTRUM_METHODS } from "../methods";
import { canPrintReport, downloadReport, printReport } from "../print-report";
import { allowableDrift } from "../drift";
import { computePeriod } from "../period";
import { buildSpectrumCurve } from "../curve";
import { formatCodeCoefficient, formatCoefficient, formatPeriodSeconds } from "../format";
import { iscSiteClassFromVs30 } from "../isc-site-class";
import {
  DEFAULT_HAZARD_SOURCE,
  HAZARD_SOURCES,
  readHazard,
  readingFromIsc2025,
  type HazardSourceId,
} from "../../hazard-source";
import { districtDisplayName } from "../../isc2025";
import { buildCalculationSheet } from "../calculation-sheet";
import { checkHeight } from "../structural-systems";
import { SpectrumChart } from "./SpectrumChart";
import { SpectrumControlPointTable } from "./SpectrumControlPointTable";
import { SpectrumInputsForm } from "./SpectrumInputsForm";
import { useSpectrumInputsState } from "./use-spectrum-inputs-state";

interface SpectrumSectionProps {
  /** The coordinate lookup's sampled Vs30, `null` when the coordinate falls
   * outside the bundled grid — mirrors `HandbookLookupResult.vs30MS`
   * exactly so the section can sit directly below the existing result
   * table with no extra plumbing. */
  vs30MS: number | null;
  /** EC8 ground type from the same Vs30 sample, for the optional Eurocode 8
   * comparison. Null where there is no Vs30 to classify from. */
  ec8GroundType: Ec8GroundType | null;
  /** The coordinate's ISC-2025 lookup, used to pre-fill `Ss`/`S1`. */
  isc2025: Isc2025Result;
  /** The looked-up point, carried so the calculation sheet can name the
   * site it belongs to. */
  lat: number;
  lon: number;
  locale: string;
}

/** The interpolated values at the queried point, or null outside the code's
 * coverage — where the form opens empty and the engineer supplies both,
 * which is the honest state for a site the code does not cover. */
function toCodeValues(
  reading: ReturnType<typeof readHazard>,
  isc2025: Isc2025Result,
  locale: string,
): SpectrumCodeValues | null {
  // The district is provenance from the 2025 table and is shown whichever
  // source is selected: it is the nearest place either edition prints a
  // number outright, which is the anchor a checker looks for.
  const nearest = isc2025.nearestDistrict;
  if (!reading.values || !nearest) {
    return null;
  }
  return {
    ss: reading.values.ss2475,
    s1: reading.values.s12475,
    // Which return period this `ag` is depends on the source; see
    // `hazard-source.ts`. 2025 offers 1000, 2017 only 2475.
    ag: reading.ec8Ag?.valueG ?? reading.values.pga2475,
    districtName: districtDisplayName(nearest.district, locale),
    distanceKm: nearest.distanceKm,
  };
}

/**
 * The first spectrum calculator — lives inside the handbook screen as a
 * section below the existing coordinate lookup result table (not a new
 * tab, not a new route). Renders
 * nothing until the engineer has entered valid `Ss`/`S1` — this is a
 * professional deep-dive tool one step past the lookup table, not
 * something that competes with it for attention on first paint.
 */
export function SpectrumSection({
  vs30MS,
  ec8GroundType,
  isc2025,
  lat,
  lon,
  locale,
}: SpectrumSectionProps) {
  const { t, i18n } = useTranslation();
  const { colors, typography, spacing } = useTheme();
  // Notes that open with a Latin token ("ASCE 7-10 …", "R … · Ω0 …",
  // "ag … · S …") follow the app language's direction, not that token (B-7).
  const dirProps = directionProps(locale);
  const dirStyle = directionStyle(locale);
  const [showFullRange, setShowFullRange] = useState(false);
  const [sheetCopied, setSheetCopied] = useState(false);
  const [buildingPdf, setBuildingPdf] = useState(false);
  // The headline warning stays visible always; its three supporting
  // paragraphs fold away. Collapsing the DETAIL is fine, collapsing the
  // warning itself would not be — the first line is the one that has to be
  // read, the rest explains it.
  const [bannerOpen, setBannerOpen] = useState(false);
  const [sourceId, setSourceId] = useState<HazardSourceId>(DEFAULT_HAZARD_SOURCE);
  // 2025 comes from the lookup the screen already did and passed in; only
  // 2017 needs resolving here. See `readingFromIsc2025`.
  const reading =
    sourceId === "isc2025" ? readingFromIsc2025(isc2025) : readHazard(sourceId, lat, lon);

  function sheetData() {
    if (!state.inputs || !params) {
      return null;
    }
    const nearest = isc2025.nearestDistrict;
    return {
      lat,
      lon,
      ss2475: reading.values?.ss2475 ?? state.inputs.ss,
      s12475: reading.values?.s12475 ?? state.inputs.s1,
      pga2475: reading.values?.pga2475 ?? 0,
      nearestDistrict: nearest
        ? {
            name: districtDisplayName(nearest.district, locale),
            distanceKm: nearest.distanceKm,
          }
        : null,
      zone: reading.zoneLabel,
      vs30MS,
      inputs: state.inputs,
      params,
      system: state.system,
      heightM: state.heightM,
    };
  }

  function reportPayload() {
    const base = sheetData();
    if (!base) {
      return null;
    }
    // The printed curve is the very points that are on screen, not a
    // recomputation, so the report can never disagree with the chart.
    const series = curve
      ? [
          {
            points: curve.code.map((p) => ({ t: p.t, sa: p.sa })),
            label: t("handbook.spectrum.legend.code"),
          },
          ...(curve.reduced.length > 1
            ? [
                {
                  points: curve.reduced.map((p) => ({ t: p.t, sa: p.sa })),
                  dashed: true,
                  label: t("handbook.spectrum.legend.reduced"),
                },
              ]
            : []),
        ]
      : [];

    return {
      ...base,
      locale: i18n.language,
      hazardSource: sourceId,
      resolution: reading.source.resolution,
      method: state.method,
      ec8GroundType,
      ag: state.agValue,
      generatedAt: new Date().toISOString().slice(0, 16).replace("T", " "),
      chartSeries: series,
      chartTMax: tMax,
    };
  }

  function handleDownloadReport() {
    const payload = reportPayload();
    if (!payload || buildingPdf) {
      return;
    }
    // Rasterising an A4 page takes a moment. Without a busy flag a second
    // tap starts a second render and the engineer gets two files.
    setBuildingPdf(true);
    void downloadReport(payload, t).finally(() => setBuildingPdf(false));
  }

  function handlePrintReport() {
    const payload = reportPayload();
    if (payload) {
      printReport(payload, t);
    }
  }

  async function copyCalculationSheet() {
    if (!state.inputs || !params) {
      return;
    }
    const nearest = isc2025.nearestDistrict;
    await Clipboard.setStringAsync(
      buildCalculationSheet(
        {
          lat,
          lon,
          ss2475: reading.values?.ss2475 ?? state.inputs.ss,
          s12475: reading.values?.s12475 ?? state.inputs.s1,
          pga2475: reading.values?.pga2475 ?? 0,
          nearestDistrict: nearest
            ? {
                name: districtDisplayName(nearest.district, locale),
                distanceKm: nearest.distanceKm,
              }
            : null,
          zone: reading.zoneLabel,
          vs30MS,
          inputs: state.inputs,
          params,
          system: state.system,
          heightM: state.heightM,
        },
        t,
      ),
    );
    setSheetCopied(true);
  }

  const derivedSiteClass = vs30MS === null ? null : iscSiteClassFromVs30(vs30MS);
  const state = useSpectrumInputsState(
    derivedSiteClass ?? "D",
    toCodeValues(reading, isc2025, locale),
  );

  const tMax = showFullRange ? CHART_EXTENDED_T_MAX : CHART_DEFAULT_T_MAX;

  const params = state.inputs ? computeSpectrumParameters(state.inputs) : null;
  const iscCurve =
    state.inputs && params ? buildSpectrumCurve(params, state.inputs.r, tMax) : null;

  // EC8 replaces the curve rather than overlaying it: the engineer picked a
  // method, so that method's spectrum is THE spectrum. It has no reduced
  // counterpart here because EC8 reduces by the behaviour factor `q`
  // (§3.2.2.5), which is not `R` and which this tool does not ask for.
  const isEc8 = state.method === "ec8";
  const ec8Curve =
    isEc8 && ec8GroundType && state.agValue !== null
      ? { code: buildEc8Curve(state.agValue, ec8GroundType, tMax), reduced: [] }
      : null;
  const curve = isEc8 ? ec8Curve : iscCurve;

  return (
    <View style={{ gap: spacing[4] }}>
      <Text
        accessibilityRole="header"
        style={{
          color: colors.text.primary,
          fontSize: typography.h2.fontSize,
          fontFamily: nativeFontFamily(typography.h2),
          ...READING_START,
          lineHeight: typography.h2.lineHeight,
          fontWeight: typography.h2.fontWeight,
        }}
      >
        {t("handbook.spectrum.sectionTitle")}
      </Text>

      {/* Source selector: WHICH published map the values are read off.
       * 2017 is the edition in force, 2025 the forthcoming one, and
       * practice is split — so this is the engineer's call, not ours. Sits
       * above the method selector because it decides the inputs the method
       * then operates on. */}
      <View style={{ gap: spacing[2] }}>
        <Text
          style={{
            color: colors.text.secondary,
            fontSize: typography.bodyMeta.fontSize,
            fontFamily: nativeFontFamily(typography.bodyMeta),
            ...READING_START,
          }}
        >
          {t("handbook.spectrum.sourceLabel")}
        </Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing[2] }}>
          {HAZARD_SOURCES.map((source) => {
            const selected = sourceId === source.id;
            return (
              <Pressable
                key={source.id}
                accessibilityRole="button"
                {...a11yState({ selected })}
                onPress={() => setSourceId(source.id)}
                style={{
                  borderWidth: 1,
                  borderRadius: 999,
                  paddingVertical: spacing[2],
                  paddingHorizontal: spacing[3],
                  minHeight: 44,
                  justifyContent: "center",
                  borderColor: selected ? colors.brand.primary : colors.border.default,
                  backgroundColor: selected ? colors.brand.primary : "transparent",
                }}
              >
                <Text
                  style={{
                    color: selected ? colors.brand.onPrimary : colors.text.primary,
                    fontSize: typography.labelButton.fontSize,
                    fontFamily: nativeFontFamily(typography.labelButton),
                    ...READING_START,
                    fontWeight: typography.labelButton.fontWeight,
                  }}
                >
                  {t(`handbook.spectrum.sources.${source.id}`)}
                </Text>
              </Pressable>
            );
          })}
        </View>
        <Text
          style={{
            color: colors.text.tertiary,
            fontSize: typography.bodyMeta.fontSize,
            fontFamily: nativeFontFamily(typography.bodyMeta),
            ...READING_START,
          }}
        >
          {t(`handbook.spectrum.sourceNote.${sourceId}`)}
        </Text>
      </View>

      {/* Method selector: whose EQUATIONS turn those mapped values into a
       * spectrum. Orthogonal to the source above. */}
      <View style={{ gap: spacing[2] }}>
        <Text
          style={{
            color: colors.text.secondary,
            fontSize: typography.bodyMeta.fontSize,
            fontFamily: nativeFontFamily(typography.bodyMeta),
            ...READING_START,
          }}
        >
          {t("handbook.spectrum.methodLabel")}
        </Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing[2] }}>
          {SPECTRUM_METHODS.map((m) => {
            const selected = state.method === m.id;
            const disabled = m.id === "ec8" && !ec8GroundType;
            return (
              <Pressable
                key={m.id}
                accessibilityRole="button"
                {...a11yState({ selected, disabled })}
                disabled={disabled}
                onPress={() => state.setMethod(m.id)}
                style={{
                  borderWidth: 1,
                  borderRadius: 999,
                  paddingVertical: spacing[2],
                  paddingHorizontal: spacing[3],
                  minHeight: 44,
                  justifyContent: "center",
                  opacity: disabled ? 0.4 : 1,
                  borderColor: selected ? colors.brand.primary : colors.border.default,
                  backgroundColor: selected ? colors.brand.primary : "transparent",
                }}
              >
                <Text
                  style={{
                    color: selected ? colors.brand.onPrimary : colors.text.primary,
                    fontSize: typography.labelButton.fontSize,
                    fontFamily: nativeFontFamily(typography.labelButton),
                    ...READING_START,
                    fontWeight: typography.labelButton.fontWeight,
                  }}
                >
                  {t(`handbook.spectrum.methods.${m.id}`)}
                </Text>
              </Pressable>
            );
          })}
        </View>
        <Text
          style={{
            color: colors.text.tertiary,
            fontSize: typography.bodyMeta.fontSize,
            fontFamily: nativeFontFamily(typography.bodyMeta),
            ...READING_START,
          }}
        >
          {t("handbook.spectrum.methodReturnPeriod", {
            // Localized, not interpolated raw: a bare 2475 renders in Latin
            // digits inside an otherwise Eastern Arabic-Indic Sorani or
            // Arabic sentence. Caught in RTL verification, 2026-08-31.
            years: formatCodeCoefficient(
              spectrumMethod(state.method).returnPeriodYears,
              locale,
            ),
          })}
        </Text>
        {methodDuplicatesIsc(state.method) ? (
          <Text
            {...dirProps}
            style={{
              color: colors.text.tertiary,
              fontSize: typography.bodyMeta.fontSize,
              fontFamily: nativeFontFamily(typography.bodyMeta),
              ...dirStyle,
            }}
          >
            {t("handbook.spectrum.methodNote.asce710")}
          </Text>
        ) : null}
        {isEc8 && reading.ec8Ag ? (
          <Text
            style={{
              color: colors.text.tertiary,
              fontSize: typography.bodyMeta.fontSize,
              fontFamily: nativeFontFamily(typography.bodyMeta),
              ...READING_START,
            }}
          >
            {t("handbook.spectrum.methodNote.ec8Ag", {
              years: formatCodeCoefficient(reading.ec8Ag.returnPeriodYears, locale),
            })}
          </Text>
        ) : null}
      </View>

      {/* Persistent framing banner (§6.1 proxy-Vs30 note, §7's "not a
       * design spectrum of record" instruction) — attached to the
       * feature, not tucked into an About screen. */}
      <View
        style={{
          borderWidth: 1,
          borderRadius: 12,
          borderColor: colors.status.warning,
          backgroundColor: colors.surface.raised,
          padding: spacing[4],
          gap: spacing[2],
        }}
      >
        <Text
          style={{
            color: colors.text.primary,
            fontSize: typography.bodyMeta.fontSize,
            fontFamily: nativeFontFamily(typography.bodyMeta, "600"),
            ...READING_START,
            fontWeight: "600",
          }}
        >
          {t("handbook.spectrum.banner.title")}
        </Text>
        {bannerOpen ? (
          <>
            <Text
              style={{
                color: colors.text.secondary,
                fontSize: typography.bodyMeta.fontSize,
                fontFamily: nativeFontFamily(typography.bodyMeta),
                ...READING_START,
              }}
            >
              {t("handbook.spectrum.banner.notOfRecord")}
            </Text>
            <Text
              style={{
                color: colors.text.secondary,
                fontSize: typography.bodyMeta.fontSize,
                fontFamily: nativeFontFamily(typography.bodyMeta),
                ...READING_START,
              }}
            >
              {t(
                state.codeValues
                  ? "handbook.spectrum.banner.ssS1FromCode"
                  : "handbook.spectrum.banner.ssS1Source",
              )}
            </Text>
            <Text
              style={{
                color: colors.text.secondary,
                fontSize: typography.bodyMeta.fontSize,
                fontFamily: nativeFontFamily(typography.bodyMeta),
                ...READING_START,
              }}
            >
              {t("handbook.spectrum.banner.vs30Proxy")}
            </Text>
          </>
        ) : null}
        <Pressable
          accessibilityRole="button"
          {...a11yState({ expanded: bannerOpen })}
          onPress={() => setBannerOpen((open) => !open)}
          hitSlop={8}
        >
          <Text
            style={{
              color: colors.text.link,
              fontSize: typography.bodyMeta.fontSize,
              fontFamily: nativeFontFamily(typography.bodyMeta),
              ...READING_START,
            }}
          >
            {t(
              bannerOpen
                ? "handbook.spectrum.banner.hide"
                : "handbook.spectrum.banner.show",
            )}
          </Text>
        </Pressable>
      </View>

      <SpectrumInputsForm
        state={state}
        derivedSiteClass={derivedSiteClass}
        locale={locale}
      />

      {/* --- System coefficients and the height-limit check ---
       * The height limit is the part an arithmetic calculator cannot give:
       * the app already knows this site's design category, so it can say
       * the chosen system is not permitted here at all, which is a
       * compliance answer rather than a number. */}
      {!isEc8 && params && (state.system || state.heightM !== null)
        ? (() => {
            const check = state.system
              ? checkHeight(state.system, params.seismicDesignCategory, state.heightM)
              : null;
            const blocked =
              check?.status === "notPermitted" || check?.status === "overLimit";
            return (
              <View
                style={{
                  borderWidth: 1,
                  borderRadius: 12,
                  borderColor: blocked ? colors.status.danger : colors.border.default,
                  backgroundColor: colors.surface.raised,
                  padding: spacing[4],
                  gap: spacing[2],
                }}
              >
                {/* The system's NAME is not repeated here: the picker above
                 * already shows it, and this block is about what follows from
                 * it. */}
                {state.system ? (
                  <Text
                    {...dirProps}
                    style={{
                      color: colors.text.primary,
                      fontSize: typography.bodyMeta.fontSize,
                      fontFamily: nativeFontFamily(typography.bodyMeta, "600"),
                      fontWeight: "600",
                      ...dirStyle,
                    }}
                  >
                    {t("handbook.spectrum.systemCoefficients", {
                      r: formatCodeCoefficient(state.system.r, locale),
                      omega0: formatCodeCoefficient(state.system.omega0, locale),
                      cd: formatCodeCoefficient(state.system.cd, locale),
                    })}
                  </Text>
                ) : null}
                {check ? (
                  <Text
                    accessibilityRole={blocked ? "alert" : undefined}
                    style={{
                      color: blocked ? colors.status.danger : colors.text.secondary,
                      fontSize: typography.bodyMeta.fontSize,
                      fontFamily: nativeFontFamily(typography.bodyMeta),
                      ...READING_START,
                    }}
                  >
                    {check.status === "notPermitted"
                      ? t("handbook.spectrum.heightCheck.notPermitted", {
                          sdc: params.seismicDesignCategory,
                        })
                      : check.status === "unlimited"
                        ? t("handbook.spectrum.heightCheck.unlimited", {
                            sdc: params.seismicDesignCategory,
                          })
                        : check.status === "overLimit"
                          ? t("handbook.spectrum.heightCheck.overLimit", {
                              sdc: params.seismicDesignCategory,
                              limit: formatCodeCoefficient(check.limitM, locale),
                            })
                          : t("handbook.spectrum.heightCheck.withinLimit", {
                              sdc: params.seismicDesignCategory,
                              limit: formatCodeCoefficient(check.limitM, locale),
                            })}
                  </Text>
                ) : null}
                {/* Period and the governing Cs, both of which need a height.
                 * Without one the app shows neither rather than guessing a
                 * building size. */}
                {state.heightM !== null && state.inputs ? (
                  (() => {
                    const period = computePeriod(state.system, state.heightM, params.sd1);
                    // Designed at Ta itself, which the code permits and which
                    // is the conservative choice: Cu*Ta is only a ceiling for
                    // a period obtained by modal analysis, which this app does
                    // not do.
                    const cs = governingCs(params, state.inputs.r, period.ta);
                    return (
                      <View style={{ gap: spacing[1] }}>
                        <Text
                          style={{
                            color: colors.text.secondary,
                            fontSize: typography.bodyMeta.fontSize,
                            fontFamily: nativeFontFamily(typography.bodyMeta),
                            ...READING_START,
                          }}
                        >
                          {t("handbook.spectrum.period.ta", {
                            ta: formatPeriodSeconds(period.ta, locale),
                            ct: formatCodeCoefficient(period.ct, locale),
                            x: formatCodeCoefficient(period.x, locale),
                          })}
                        </Text>
                        <Text
                          style={{
                            color: colors.text.secondary,
                            fontSize: typography.bodyMeta.fontSize,
                            fontFamily: nativeFontFamily(typography.bodyMeta),
                            ...READING_START,
                          }}
                        >
                          {t("handbook.spectrum.period.cuTa", {
                            cuTa: formatPeriodSeconds(period.cuTa, locale),
                            cu: formatCodeCoefficient(period.cu, locale),
                          })}
                        </Text>
                        <Text
                          style={{
                            color: colors.text.primary,
                            fontSize: typography.bodyMeta.fontSize,
                            fontFamily: nativeFontFamily(typography.bodyMeta, "600"),
                            ...READING_START,
                            fontWeight: "600",
                          }}
                        >
                          {t("handbook.spectrum.period.cs", {
                            cs: formatCoefficient(cs.cs, locale),
                            governedBy: t(
                              `handbook.spectrum.period.governedBy.${cs.governedBy}`,
                            ),
                          })}
                        </Text>
                      </View>
                    );
                  })()
                ) : (
                  <Text
                    style={{
                      color: colors.text.tertiary,
                      fontSize: typography.bodyMeta.fontSize,
                      fontFamily: nativeFontFamily(typography.bodyMeta),
                      ...READING_START,
                    }}
                  >
                    {t("handbook.spectrum.period.needsHeight")}
                  </Text>
                )}

                <Text
                  style={{
                    color: colors.text.secondary,
                    fontSize: typography.bodyMeta.fontSize,
                    fontFamily: nativeFontFamily(typography.bodyMeta),
                    ...READING_START,
                  }}
                >
                  {t("handbook.spectrum.driftLimit", {
                    ratio: formatCodeCoefficient(
                      allowableDrift(state.system, state.occupancy).ratio,
                      locale,
                    ),
                  })}
                </Text>

                <Text
                  style={{
                    color: colors.text.tertiary,
                    fontSize: typography.bodyMeta.fontSize,
                    fontFamily: nativeFontFamily(typography.bodyMeta),
                    ...READING_START,
                    fontStyle: "italic",
                  }}
                >
                  {t("handbook.spectrum.systemCitation")}
                </Text>
              </View>
            );
          })()
        : null}

      {state.inputs && params && curve ? (
        <View style={{ gap: spacing[4] }}>
          <ErrorBoundary
            fallback={() => (
              <Text
                style={{
                  color: colors.status.danger,
                  fontSize: typography.bodyDefault.fontSize,
                  fontFamily: nativeFontFamily(typography.bodyDefault),
                  ...READING_START,
                }}
              >
                {t("handbook.spectrum.chartError")}
              </Text>
            )}
          >
            <SpectrumChart
              curve={curve}
              params={params}
              tMax={tMax}
              locale={locale}

              accessibilityLabel={t("handbook.spectrum.chartA11yLabel", {
                plateau: formatCoefficient(params.sds, locale),
                t0: formatPeriodSeconds(params.t0, locale),
                ts: formatPeriodSeconds(params.ts, locale),
                sd1: formatCoefficient(params.sd1, locale),
              })}
            />
          </ErrorBoundary>

          <Text
            {...dirProps}
            style={{
              color: colors.text.tertiary,
              fontSize: typography.bodyMeta.fontSize,
              fontFamily: nativeFontFamily(typography.bodyMeta),
              ...dirStyle,
            }}
          >
            {t(`handbook.spectrum.methodNote.${state.method}`, {
              groundType: ec8GroundType ?? "-",
              // The ISC note names the maps the values came off, which is
              // the selected source, not a fixed edition.
              source: t(`handbook.spectrum.sourceShort.${sourceId}`),
            })}
          </Text>

          <Pressable
            accessibilityRole="button"
            {...a11yState({ selected: showFullRange })}
            onPress={() => setShowFullRange((value) => !value)}
            hitSlop={8}
          >
            <Text
              style={{
                color: colors.text.link,
                fontSize: typography.bodyMeta.fontSize,
                fontFamily: nativeFontFamily(typography.bodyMeta),
                ...READING_START,
              }}
            >
              {t(
                showFullRange
                  ? "handbook.spectrum.rangeToggle.showDefault"
                  : "handbook.spectrum.rangeToggle.showFull",
              )}
            </Text>
          </Pressable>

          {isEc8 && ec8GroundType && state.agValue !== null ? (
            <View style={{ gap: spacing[1] }}>
              <Text
                style={{
                  color: colors.text.primary,
                  fontSize: typography.bodyMeta.fontSize,
                  fontFamily: nativeFontFamily(typography.bodyMeta, "600"),
                  ...READING_START,
                  fontWeight: "600",
                }}
              >
                {t("handbook.spectrum.ec8.paramsTitle")}
              </Text>
              <Text
                {...dirProps}
                style={{
                  color: colors.text.secondary,
                  fontSize: typography.bodyMeta.fontSize,
                  fontFamily: nativeFontFamily(typography.bodyMeta),
                  ...dirStyle,
                }}
              >
                {t("handbook.spectrum.ec8.params", {
                  ag: formatCoefficient(state.agValue, locale),
                  groundType: ec8GroundType,
                  s: formatCodeCoefficient(ec8Parameters(ec8GroundType).s, locale),
                  tb: formatCodeCoefficient(ec8Parameters(ec8GroundType).tb, locale),
                  tc: formatCodeCoefficient(ec8Parameters(ec8GroundType).tc, locale),
                  td: formatCodeCoefficient(ec8Parameters(ec8GroundType).td, locale),
                  plateau: formatCoefficient(
                    state.agValue * ec8Parameters(ec8GroundType).s * 2.5,
                    locale,
                  ),
                })}
              </Text>
            </View>
          ) : (
            <SpectrumControlPointTable
              inputs={state.inputs}
              params={params}
              locale={locale}
            />
          )}

          {/* The whole parameter set as pasteable text, each line naming its
           * clause. This is what gets the tool into a real calculation
           * report: the saving is not the arithmetic, it is the fifteen
           * lookups and having to justify each one. */}
          <Pressable
            accessibilityRole="button"
            onPress={copyCalculationSheet}
            style={{
              borderWidth: 1,
              borderRadius: 12,
              borderColor: colors.border.default,
              padding: spacing[3],
              alignItems: "center",
              minHeight: 44,
              justifyContent: "center",
            }}
          >
            <Text
              style={{
                color: colors.text.link,
                fontSize: typography.bodyDefault.fontSize,
                fontFamily: nativeFontFamily(typography.bodyDefault),
                ...READING_START,
              }}
            >
              {t(sheetCopied ? "handbook.sheet.copied" : "handbook.sheet.copy")}
            </Text>
          </Pressable>

          {/* Printable report: a PDF download and the print dialog on the
           * web; on a phone the PDF goes to the share sheet and the print line
           * opens the system print panel (print-report.ts). */}
          {canPrintReport ? (
            <Pressable
              accessibilityRole="button"
              onPress={handleDownloadReport}
              {...a11yState({ disabled: buildingPdf, busy: buildingPdf })}
              style={{
                borderWidth: 1,
                borderRadius: 12,
                borderColor: colors.brand.primary,
                backgroundColor: colors.brand.primary,
                padding: spacing[3],
                alignItems: "center",
                minHeight: 44,
                justifyContent: "center",
              }}
            >
              <Text
                style={{
                  color: colors.brand.onPrimary,
                  fontSize: typography.bodyDefault.fontSize,
                  fontFamily: nativeFontFamily(typography.bodyDefault, "600"),
                  ...READING_START,
                  fontWeight: "600",
                }}
              >
                {t(buildingPdf ? "handbook.report.building" : "handbook.report.action")}
              </Text>
            </Pressable>
          ) : null}

          {canPrintReport ? (
            <Pressable
              accessibilityRole="button"
              onPress={handlePrintReport}
              hitSlop={8}
              // A 44 pt row on the phone; the web line is unchanged.
              style={
                Platform.OS === "web"
                  ? undefined
                  : { minHeight: 44, justifyContent: "center" }
              }
            >
              {/* The web's line explains why to print rather than download
               * (its PDF is a picture of the page); a phone's PDF keeps live
               * text, so there it is simply "Or print it". */}
              <Text
                style={{
                  color: colors.text.link,
                  fontSize: typography.bodyMeta.fontSize,
                  fontFamily: nativeFontFamily(typography.bodyMeta),
                  textAlign: "center",
                }}
              >
                {t(
                  Platform.OS === "web"
                    ? "handbook.report.print"
                    : "handbook.report.printNative",
                )}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
