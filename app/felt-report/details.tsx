import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import * as ImagePicker from "expo-image-picker";

import { KEYBOARD_AWARE_SCROLL } from "@/lib/keyboard-scroll";
import { isPhotoUnusableError, toDurablePhotoUri } from "@/lib/durable-photo-uri";
import {
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useTranslation } from "react-i18next";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  enqueueTier2Report,
  sendChosenDamage,
  takeFlowTap,
  useTier2Draft,
  FELT_COMMENT_MAX_LENGTH,
  useCloseFeltFlow,
  useTier2DraftStore,
} from "@/features/felt";
import { useTheme, nativeFontFamily, READING_START } from "@/theme";

/**
 * Window 3 of 3 — optional comment + photo, then Submit (2026-08-15 flow
 * restructure, owner directive). Submitting here completes the BASELINE
 * report (damage from window 2 + whatever's collected on this screen) —
 * the questionnaire behind "Add more detail" is a further, still-optional
 * upgrade on top of this same submission, not a requirement to reach it.
 *
 * Uses React Native's built-in `Image`, not `expo-image`, for the photo
 * preview thumbnail: `LevelTile.tsx`'s own doc comment documents that
 * `expo-image@57.0.2` currently crashes under this project's
 * `jest-expo@57.0.3` on a bare import — pulling it in here would break this
 * screen's own test suite for a preview thumbnail that doesn't need
 * `expo-image`'s caching/`contentFit` features (it's a same-session local
 * file:// URI, never a remote/cached one). Revisit once that incompatibility
 * is resolved.
 */
export default function DetailsReportScreen() {
  const { feltReportId, eventId } = useLocalSearchParams<{
    feltReportId: string;
    eventId?: string;
  }>();
  const { t } = useTranslation();
  const { colors, typography, spacing } = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const closeFlow = useCloseFeltFlow();

  const answers = useTier2DraftStore((state) => state.answers);
  const setAnswer = useTier2DraftStore((state) => state.setAnswer);
  const photoUri = useTier2DraftStore((state) => state.photoUri);
  const setPhotoUri = useTier2DraftStore((state) => state.setPhotoUri);

  // What is being typed; until then what the draft holds.
  const [typed, setComment] = useState<string | null>(null);
  const comment = typed ?? answers.comment ?? "";
  // A photo that could not be re-saved without its location (audit APP-10).
  const [photoRefused, setPhotoRefused] = useState(false);

  useTier2Draft(feltReportId, eventId);

  function commitComment() {
    setAnswer("comment", comment.trim().length > 0 ? comment.trim() : null);
  }

  async function handleAddPhoto() {
    // The photo is taken at full quality and made small once, by
    // `toDurablePhotoUri` (longest edge 1600 px, JPEG 0.72, on the phone and
    // in the browser alike); a JPEG squeezed by the picker first and then
    // re-encoded lost detail twice. Library first (most common path), no
    // editing UI (a felt report shouldn't ask the user to crop anything
    // mid-aftershock).
    setPhotoRefused(false);
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        quality: 1,
        allowsEditing: false,
        allowsMultipleSelection: false,
      });
      if (!result.canceled && result.assets[0]) {
        // Read at pick time: a web `blob:` uri does not survive to the queued
        // upload (see `toDurablePhotoUri`).
        setPhotoUri(await toDurablePhotoUri(result.assets[0]));
      }
    } catch (error) {
      // The report goes on without the photo. One that could not be re-saved
      // (which drops the place it was taken) is refused, and said so.
      setPhotoRefused(isPhotoUnusableError(error));
    }
  }

  function handleRemovePhoto() {
    setPhotoRefused(false);
    setPhotoUri(null);
  }

  function handleAddMoreDetail() {
    if (!takeFlowTap()) {
      return;
    }
    commitComment();
    router.push({
      pathname: "/felt-report/step/[step]",
      params: { step: "0", feltReportId, eventId: eventId ?? "" },
    });
  }

  async function handleSubmit() {
    if (!takeFlowTap()) {
      return;
    }
    commitComment();
    const finalComment = comment.trim().length > 0 ? comment.trim() : null;
    await enqueueTier2Report({
      feltReportId,
      answers: { ...answers, comment: finalComment },
      photoUri,
    });
    // The draft stays: the browser's Back after "Thank you" shows what was
    // sent, not an empty form (FR-5). The next report starts its own.
    router.replace({
      pathname: "/felt-report/done",
      params: { feltReportId, eventId: eventId ?? "" },
    });
  }

  function handleClose() {
    void sendChosenDamage(feltReportId);
    closeFlow();
  }

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: colors.surface.base,
          paddingTop: insets.top + spacing[4],
          paddingBottom: insets.bottom + spacing[5],
          paddingStart: spacing[5],
          paddingEnd: spacing[5],
        },
      ]}
    >
      <View style={styles.topRow}>
        <Text
          accessibilityRole="header"
          style={{
            // Wraps beside "Close" as in the browser (Yoga does not shrink
            // a text by default; a long Sorani title ran into the link).
            flexShrink: 1,
            color: colors.text.primary,
            fontSize: typography.h1.fontSize,
            fontFamily: nativeFontFamily(typography.h1),
            ...READING_START,
            lineHeight: typography.h1.lineHeight,
            fontWeight: typography.h1.fontWeight,
          }}
        >
          {t("felt.details.title")}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("felt.tier1.close")}
          onPress={handleClose}
          style={styles.closeButton}
        >
          <Text
            style={{
              color: colors.text.link,
              fontSize: typography.labelButton.fontSize,
              fontFamily: nativeFontFamily(typography.labelButton),
              ...READING_START,
              fontWeight: typography.labelButton.fontWeight,
            }}
          >
            {t("felt.tier1.close")}
          </Text>
        </Pressable>
      </View>

      <ScrollView
        {...KEYBOARD_AWARE_SCROLL}
        contentContainerStyle={{ gap: spacing[3], paddingTop: spacing[3] }}
      >
        <Text
          style={{
            color: colors.text.secondary,
            fontSize: typography.bodyDefault.fontSize,
            fontFamily: nativeFontFamily(typography.bodyDefault),
            ...READING_START,
            lineHeight: typography.bodyDefault.lineHeight,
          }}
        >
          {t("felt.details.commentDescription")}
        </Text>
        <TextInput
          value={comment}
          onChangeText={setComment}
          onBlur={commitComment}
          placeholder={t("felt.details.commentPlaceholder")}
          placeholderTextColor={colors.text.tertiary}
          multiline
          maxLength={FELT_COMMENT_MAX_LENGTH}
          accessibilityLabel={t("felt.details.title")}
          style={[
            styles.input,
            {
              color: colors.text.primary,
              borderColor: colors.border.default,
              backgroundColor: colors.surface.raised,
              fontSize: typography.bodyDefault.fontSize,
              fontFamily: nativeFontFamily(typography.bodyDefault),
              padding: spacing[3],
            },
          ]}
        />

        {photoUri ? (
          <View style={{ gap: spacing[2] }}>
            <Image
              source={{ uri: photoUri }}
              style={styles.photoPreview}
              accessibilityIgnoresInvertColors
              accessibilityLabel={t("felt.details.photo.hint")}
            />
            <Pressable
              accessibilityRole="button"
              onPress={handleRemovePhoto}
              style={styles.addMoreDetailButton}
            >
              <Text
                style={{
                  color: colors.text.link,
                  fontSize: typography.labelButton.fontSize,
                  fontFamily: nativeFontFamily(typography.labelButton),
                  ...READING_START,
                  fontWeight: typography.labelButton.fontWeight,
                }}
              >
                {t("felt.details.photo.removeLabel")}
              </Text>
            </Pressable>
          </View>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityHint={t("felt.details.photo.hint")}
            onPress={() => void handleAddPhoto()}
            style={[styles.photoButton, { borderColor: colors.border.default }]}
          >
            <Text
              style={{
                color: colors.text.link,
                fontSize: typography.labelButton.fontSize,
                fontFamily: nativeFontFamily(typography.labelButton),
                ...READING_START,
                fontWeight: typography.labelButton.fontWeight,
              }}
            >
              {t("felt.details.photo.addLabel")}
            </Text>
          </Pressable>
        )}
        {photoRefused && !photoUri ? (
          <Text
            accessibilityRole="alert"
            testID="felt-photo-refused"
            // Calm, like the feedback screen's own "couldn't be read" line:
            // the felt flow may be used seconds after shaking.
            style={{
              color: colors.text.secondary,
              fontSize: typography.bodyMeta.fontSize,
              fontFamily: nativeFontFamily(typography.bodyMeta),
              lineHeight: typography.bodyMeta.lineHeight,
              ...READING_START,
            }}
          >
            {t("felt.details.photo.unusable")}
          </Text>
        ) : null}

        <Pressable
          accessibilityRole="button"
          onPress={handleAddMoreDetail}
          style={styles.addMoreDetailButton}
        >
          <Text
            style={{
              color: colors.text.link,
              fontSize: typography.labelButton.fontSize,
              fontFamily: nativeFontFamily(typography.labelButton),
              ...READING_START,
              fontWeight: typography.labelButton.fontWeight,
            }}
          >
            {t("felt.details.addMoreDetail")}
          </Text>
        </Pressable>
      </ScrollView>

      <Pressable
        accessibilityRole="button"
        onPress={() => void handleSubmit()}
        style={[
          styles.primaryButton,
          { backgroundColor: colors.brand.primary, paddingVertical: spacing[3] },
        ]}
      >
        <Text
          style={{
            color: colors.brand.onPrimary,
            fontSize: typography.labelButton.fontSize,
            fontFamily: nativeFontFamily(typography.labelButton),
            ...READING_START,
            fontWeight: typography.labelButton.fontWeight,
          }}
        >
          {t("felt.tier2.submit")}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  // 44 pt box for the text link (review A-9/B-12: "Close" measured 43 x 18
  // with a hitSlop that stopped at 42). The text keeps its place at the end
  // of the row; only the tap area grew.
  closeButton: {
    minHeight: 44,
    minWidth: 44,
    justifyContent: "center",
    alignItems: "flex-end",
  },
  input: {
    borderWidth: 1,
    borderRadius: 10,
    minHeight: 96,
    textAlignVertical: "top",
  },
  photoPreview: {
    width: "100%",
    aspectRatio: 4 / 3,
    borderRadius: 10,
  },
  photoButton: {
    borderWidth: 1,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    minHeight: 48,
  },
  addMoreDetailButton: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 48,
  },
  primaryButton: {
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    minHeight: 48,
  },
});
