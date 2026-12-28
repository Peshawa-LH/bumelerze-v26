import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import * as Crypto from "expo-crypto";
import * as ImagePicker from "expo-image-picker";

import { KEYBOARD_AWARE_SCROLL } from "@/lib/keyboard-scroll";
import { toDurablePhotoUri } from "@/lib/durable-photo-uri";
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

import { HeaderBackButton } from "@/components/HeaderBackButton";
import { KeyboardAvoidingScreen } from "@/components/KeyboardAvoidingScreen";
import {
  FEEDBACK_PHOTO_MAX_COUNT,
  FeedbackNotSavedError,
  enqueueFeedback,
  keepFeedbackDraft,
  readFeedbackDraft,
  useFeedbackQueueItemState,
} from "@/features/feedback";
import { isRequestableRank } from "@/features/badges";
import { a11yState } from "@/lib/a11y-state";
import { localizeDigits } from "@/lib/format-numbers";
import { leaveScreen } from "@/lib/leave-screen";
import { useTheme, nativeFontFamily, READING_START } from "@/theme";

const MESSAGE_MAX_LENGTH = 4000; // matches feedback.message's CHECK constraint, migration 0020
const CONTACT_MAX_LENGTH = 320; // matches feedback.contact's CHECK constraint, migration 0020

/** One screenshot as picked, before submission — a purely LOCAL id
 * (`Crypto.randomUUID()`, distinct from the eventual `feedback_photos.
 * photo_id` `enqueueFeedback` generates) just so React has a stable key
 * and each thumbnail/remove-button pair can carry its own accessible
 * label without relying on array index (which would shift under removal). */
interface PickedPhoto {
  id: string;
  uri: string;
}

/**
 * Owner directive (see `src/features/feedback/queue.ts`'s own header for
 * the full quote): a Settings-reachable form for daily-use notes and
 * external-tester bug reports, routed to a private Supabase table an
 * uninvolved reviewer never sees. Not a survey — one message field, an
 * optional contact, an optional screenshot, Submit.
 *
 * Uses React Native's built-in `Image` for the screenshot preview
 * thumbnail, not `expo-image` — same reasoning as
 * `app/felt-report/details.tsx`'s own doc comment (a same-session local
 * `file://` uri never needs `expo-image`'s caching/`contentFit`, and
 * `expo-image@57.0.2` crashes under this project's `jest-expo@57.0.3` on a
 * bare import).
 */
export default function FeedbackScreen() {
  const { t, i18n } = useTranslation();
  const digits = (value: number) => localizeDigits(String(value), i18n.language);
  const { colors, typography, spacing } = useTheme();
  // Only the bottom inset: the stack header (shown on both views) already
  // sits below the status bar, so adding the top inset again left an empty
  // band of about 60 pt under it on iPhones (parity review S5, GAP 2). The
  // web's top inset is 0, so it keeps the same 16 px.
  const insets = useSafeAreaInsets();
  const router = useRouter();

  // "Request this badge" on My account opens this screen with the badge
  // request ticked and the rank named in the message (route params). "Forgot
  // your password?" on the sign-in screen opens it with a reset request
  // started in the message (`passwordReset=1`).
  const params = useLocalSearchParams<{
    badgeRequest?: string;
    rank?: string;
    passwordReset?: string;
  }>();
  const requestedRank = isRequestableRank(params?.rank) ? params.rank : null;
  const passwordReset = params?.passwordReset === "1" && !requestedRank;
  const [prefill] = useState(() =>
    requestedRank
      ? t("feedback.badgeRequest.prefill", { rank: t(`eventHub.roles.${requestedRank}`) })
      : passwordReset
        ? t("feedback.passwordReset.prefill")
        : "",
  );
  // What was typed before a step back is still here (review PS-15). A request
  // opened from a badge or "Forgot your password?" starts with its own text.
  const ownDraft = prefill === "" && params?.badgeRequest !== "1";
  const [draft] = useState(() => (ownDraft ? readFeedbackDraft() : null));
  const [message, setMessage] = useState(draft?.message ?? prefill);
  const [contact, setContact] = useState(draft?.contact ?? "");
  const [badgeRequest, setBadgeRequest] = useState(
    draft?.badgeRequest ?? (params?.badgeRequest === "1" || requestedRank !== null),
  );
  const [photos, setPhotos] = useState<PickedPhoto[]>(draft?.photos ?? []);
  const [submittedId, setSubmittedId] = useState<string | null>(null);
  useEffect(() => {
    if (ownDraft) {
      keepFeedbackDraft(
        submittedId === null ? { message, contact, badgeRequest, photos } : null,
      );
    }
  }, [ownDraft, message, contact, badgeRequest, photos, submittedId]);
  const [submitFailed, setSubmitFailed] = useState<"storage" | "other" | null>(null);
  const [sending, setSending] = useState(false);
  // Set at once, so a second tap in the same moment finds it (review PS-4).
  const sendingRef = useRef(false);
  const [unreadablePhotoCount, setUnreadablePhotoCount] = useState(0);

  // Reflects the live queue state of the just-submitted item so the
  // confirmation copy stays honest about whether it actually reached the
  // server yet or is still queued locally — same pattern
  // `app/felt-report/done.tsx` uses `useQueueItemState` for.
  const queueState = useFeedbackQueueItemState(submittedId);

  // A password reset request nobody can answer helps nobody: it needs the
  // account's name or email, and a way to reach the person (review PS-3).
  const missingForReset =
    passwordReset && (message.trim() === prefill.trim() || contact.trim().length === 0);
  const canSubmit = message.trim().length > 0 && !missingForReset && !sending;
  const contactLabel = passwordReset
    ? t("feedback.passwordReset.contactLabel")
    : t("feedback.contactLabel");
  const atPhotoLimit = photos.length >= FEEDBACK_PHOTO_MAX_COUNT;

  async function handleAddPhoto() {
    // Full quality (made small once, by `toDurablePhotoUri`), library-only,
    // no editing UI — identical policy to `app/felt-report/details.tsx`'s own photo
    // picker (well under the 5 MB bucket cap, migration 0020). Multi-select where
    // the platform supports it; a second (or third) tap on "Add more" lets
    // a user top up the set later, since a tester often remembers another
    // screenshot after the first pass — `photos` only ever grows via
    // append, never a full replace, across calls.
    const remainingSlots = FEEDBACK_PHOTO_MAX_COUNT - photos.length;
    if (remainingSlots <= 0) {
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      // Full quality: `toDurablePhotoUri` below makes it small, once.
      quality: 1,
      allowsEditing: false,
      allowsMultipleSelection: true,
      // iOS honors this directly; Android/web may still return more than
      // this, so the slice below is the real enforcement everywhere.
      selectionLimit: remainingSlots,
    });
    if (result.canceled) {
      return;
    }
    // Bytes are read NOW, while the picked file is live — a web `blob:`
    // uri persisted for a later upload is dead by then (see
    // `toDurablePhotoUri`). Native passes the `file://` uri straight through.
    // One unreadable screenshot (Safari can refuse to decode an image it
    // just picked) must not take the whole set — or the message — with it:
    // it is skipped and said so, the others attach as normal.
    const converted = await Promise.all(
      result.assets.slice(0, remainingSlots).map(async (asset) => {
        try {
          return { id: Crypto.randomUUID(), uri: await toDurablePhotoUri(asset) };
        } catch {
          return null;
        }
      }),
    );
    const picked: PickedPhoto[] = converted.filter(
      (photo): photo is PickedPhoto => photo !== null,
    );
    setUnreadablePhotoCount(converted.length - picked.length);
    setPhotos((current) => [...current, ...picked]);
  }

  function handleRemovePhoto(id: string) {
    setPhotos((current) => current.filter((photo) => photo.id !== id));
  }

  async function handleSubmit() {
    const trimmedMessage = message.trim();
    if (!trimmedMessage || sendingRef.current) {
      return;
    }
    const trimmedContact = contact.trim();
    sendingRef.current = true;
    setSending(true);
    setSubmitFailed(null);
    try {
      const submission = await enqueueFeedback({
        message: trimmedMessage,
        contact: trimmedContact.length > 0 ? trimmedContact : null,
        photoUris: photos.map((photo) => photo.uri),
        ...(badgeRequest ? { category: "badge_request" as const } : {}),
      });
      setSubmittedId(submission.feedbackId);
    } catch (error) {
      // The durable write itself failed (storage, identity): keep the form
      // and its text so the person can try again, and say what happened —
      // a silent failure here is a lost report (owner, 2026-09-27).
      setSubmitFailed(error instanceof FeedbackNotSavedError ? "storage" : "other");
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }

  function handleClose() {
    if (router.canDismiss()) {
      router.dismiss();
    } else {
      leaveScreen(router, "/settings");
    }
  }

  if (submittedId) {
    return (
      <View
        style={[
          styles.container,
          {
            backgroundColor: colors.surface.base,
            paddingTop: spacing[4],
            paddingBottom: insets.bottom + spacing[5],
            paddingStart: spacing[5],
            paddingEnd: spacing[5],
            justifyContent: "center",
          },
        ]}
      >
        <Stack.Screen
          options={{
            title: t("feedback.title"),
            headerShown: true,
            headerLeft: () => <HeaderBackButton />,
          }}
        />
        <View style={{ gap: spacing[4] }}>
          <Text
            accessibilityRole="header"
            accessibilityLiveRegion="polite"
            style={{
              color: colors.text.primary,
              fontSize: typography.h1.fontSize,
              fontFamily: nativeFontFamily(typography.h1),
              ...READING_START,
              lineHeight: typography.h1.lineHeight,
              fontWeight: typography.h1.fontWeight,
            }}
          >
            {t("feedback.confirmation.title")}
          </Text>
          <Text
            style={{
              color: colors.text.secondary,
              fontSize: typography.bodyDefault.fontSize,
              fontFamily: nativeFontFamily(typography.bodyDefault),
              ...READING_START,
              lineHeight: typography.bodyDefault.lineHeight,
            }}
          >
            {queueState === "submitted"
              ? t("feedback.confirmation.sentMessage")
              : t("feedback.confirmation.queuedMessage")}
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={handleClose}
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
              {t("feedback.confirmation.close")}
            </Text>
          </Pressable>
        </View>
      </View>
    );
  }

  // The Send button is docked at the bottom: it moves up with the keyboard
  // (Android check A1-5).
  return (
    <KeyboardAvoidingScreen
      bottomInset={insets.bottom}
      style={{
        backgroundColor: colors.surface.base,
        paddingTop: spacing[4],
        paddingBottom: insets.bottom + spacing[5],
        paddingStart: spacing[5],
        paddingEnd: spacing[5],
      }}
    >
      <Stack.Screen
        options={{
          title: t("feedback.title"),
          headerShown: true,
          headerLeft: () => <HeaderBackButton />,
        }}
      />
      {/* The title is the stack header's alone (review B-27); the page
       * opens with what the form is for. */}
      <Text
        style={{
          color: colors.text.secondary,
          fontSize: typography.bodyDefault.fontSize,
          fontFamily: nativeFontFamily(typography.bodyDefault),
          ...READING_START,
          lineHeight: typography.bodyDefault.lineHeight,
          marginTop: spacing[1],
        }}
      >
        {t("feedback.description")}
      </Text>

      <ScrollView
        {...KEYBOARD_AWARE_SCROLL}
        contentContainerStyle={{ gap: spacing[3], paddingTop: spacing[4] }}
      >
        {passwordReset ? null : (
          <Pressable
            accessibilityRole="checkbox"
            {...a11yState({ checked: badgeRequest })}
            accessibilityLabel={t("feedback.badgeRequest.label")}
            onPress={() => setBadgeRequest((value) => !value)}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: spacing[3],
              minHeight: 44,
            }}
            testID="feedback-badge-request"
          >
            <View
              style={{
                width: 28,
                height: 28,
                borderRadius: 6,
                borderWidth: 2,
                alignItems: "center",
                justifyContent: "center",
                borderColor: badgeRequest ? colors.brand.primary : colors.border.default,
                backgroundColor: badgeRequest
                  ? colors.brand.primary
                  : colors.surface.raised,
              }}
            >
              {badgeRequest ? (
                <Text
                  style={{
                    color: colors.brand.onPrimary,
                    fontSize: 16,
                    ...READING_START,
                    fontWeight: "700",
                  }}
                >
                  {"✓"}
                </Text>
              ) : null}
            </View>
            <Text
              style={{
                flex: 1,
                color: colors.text.primary,
                fontSize: typography.bodyDefault.fontSize,
                fontFamily: nativeFontFamily(typography.bodyDefault),
                ...READING_START,
              }}
            >
              {t("feedback.badgeRequest.label")}
            </Text>
          </Pressable>
        )}
        <View style={{ gap: spacing[2] }}>
          <Text
            style={{
              color: colors.text.primary,
              fontSize: typography.bodyDefault.fontSize,
              fontFamily: nativeFontFamily(typography.bodyDefault, "600"),
              ...READING_START,
              fontWeight: "600",
            }}
          >
            {t("feedback.messageLabel")}
          </Text>
          <TextInput
            value={message}
            onChangeText={setMessage}
            placeholder={
              badgeRequest
                ? t("feedback.badgeRequest.hint")
                : t("feedback.messagePlaceholder")
            }
            placeholderTextColor={colors.text.tertiary}
            multiline
            maxLength={MESSAGE_MAX_LENGTH}
            accessibilityLabel={t("feedback.messageLabel")}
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
        </View>

        <View style={{ gap: spacing[2] }}>
          <Text
            style={{
              color: colors.text.primary,
              fontSize: typography.bodyDefault.fontSize,
              fontFamily: nativeFontFamily(typography.bodyDefault, "600"),
              ...READING_START,
              fontWeight: "600",
            }}
          >
            {contactLabel}
          </Text>
          <TextInput
            value={contact}
            onChangeText={setContact}
            placeholder={
              passwordReset
                ? t("feedback.passwordReset.contactPlaceholder")
                : t("feedback.contactPlaceholder")
            }
            placeholderTextColor={colors.text.tertiary}
            maxLength={CONTACT_MAX_LENGTH}
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel={contactLabel}
            style={[
              styles.contactInput,
              {
                color: colors.text.primary,
                borderColor: colors.border.default,
                backgroundColor: colors.surface.raised,
                fontSize: typography.bodyDefault.fontSize,
                fontFamily: nativeFontFamily(typography.bodyDefault),
                paddingHorizontal: spacing[3],
              },
            ]}
          />
        </View>

        <View style={{ gap: spacing[2] }}>
          <Text
            style={{
              color: colors.text.primary,
              fontSize: typography.bodyDefault.fontSize,
              fontFamily: nativeFontFamily(typography.bodyDefault, "600"),
              ...READING_START,
              fontWeight: "600",
            }}
          >
            {t("feedback.photo.label")}
          </Text>

          {photos.length > 0 ? (
            <View style={styles.thumbnailGrid}>
              {photos.map((photo, index) => (
                <View key={photo.id} style={styles.thumbnailWrapper}>
                  <Image
                    source={{ uri: photo.uri }}
                    style={styles.thumbnail}
                    accessibilityIgnoresInvertColors
                    accessibilityLabel={t("feedback.photo.thumbnailLabel", {
                      index: digits(index + 1),
                      count: digits(photos.length),
                    })}
                  />
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t("feedback.photo.removeThumbnailLabel", {
                      index: digits(index + 1),
                    })}
                    onPress={() => handleRemovePhoto(photo.id)}
                    style={styles.removeButton}
                  >
                    <View
                      style={[
                        styles.removeBadge,
                        {
                          backgroundColor: colors.surface.base,
                          borderColor: colors.border.default,
                        },
                      ]}
                    >
                      <Text
                        style={{
                          color: colors.text.primary,
                          fontSize: typography.labelCaption.fontSize,
                          fontFamily: nativeFontFamily(typography.labelCaption, "400"),
                          ...READING_START,
                        }}
                        accessibilityElementsHidden
                        importantForAccessibility="no-hide-descendants"
                      >
                        {t("feedback.photo.removeSymbol")}
                      </Text>
                    </View>
                  </Pressable>
                </View>
              ))}
            </View>
          ) : null}

          {unreadablePhotoCount > 0 ? (
            <Text
              accessibilityRole="alert"
              style={{
                color: colors.text.secondary,
                fontSize: typography.bodyMeta.fontSize,
                fontFamily: nativeFontFamily(typography.bodyMeta),
                ...READING_START,
                lineHeight: typography.bodyMeta.lineHeight,
              }}
            >
              {t("feedback.photo.unreadable", {
                count: unreadablePhotoCount,
                number: digits(unreadablePhotoCount),
              })}
            </Text>
          ) : null}

          {atPhotoLimit ? (
            <Text
              accessibilityLiveRegion="polite"
              style={{
                color: colors.text.secondary,
                fontSize: typography.bodyMeta.fontSize,
                fontFamily: nativeFontFamily(typography.bodyMeta),
                ...READING_START,
                lineHeight: typography.bodyMeta.lineHeight,
              }}
            >
              {t("feedback.photo.limitReached", {
                count: digits(FEEDBACK_PHOTO_MAX_COUNT),
              })}
            </Text>
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityHint={t("feedback.photo.hint", {
                max: digits(FEEDBACK_PHOTO_MAX_COUNT),
              })}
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
                {photos.length > 0
                  ? t("feedback.photo.addMoreLabel")
                  : t("feedback.photo.addLabel")}
              </Text>
            </Pressable>
          )}
        </View>
      </ScrollView>

      {missingForReset ? (
        <Text
          testID="feedback-reset-needed"
          style={{
            color: colors.text.secondary,
            fontSize: typography.bodyMeta.fontSize,
            fontFamily: nativeFontFamily(typography.bodyMeta),
            ...READING_START,
            lineHeight: typography.bodyMeta.lineHeight,
            marginTop: spacing[2],
            marginBottom: spacing[2],
          }}
        >
          {t("feedback.passwordReset.needed")}
        </Text>
      ) : null}

      {submitFailed ? (
        <Text
          accessibilityRole="alert"
          style={{
            color: colors.status.danger,
            fontSize: typography.bodyDefault.fontSize,
            fontFamily: nativeFontFamily(typography.bodyDefault),
            ...READING_START,
            lineHeight: typography.bodyDefault.lineHeight,
            marginTop: spacing[2],
            marginBottom: spacing[2],
          }}
        >
          {submitFailed === "storage"
            ? t("feedback.storageFull")
            : t("feedback.submitFailed")}
        </Text>
      ) : null}

      <Pressable
        accessibilityRole="button"
        {...a11yState({ disabled: !canSubmit })}
        disabled={!canSubmit}
        onPress={() => void handleSubmit()}
        style={[
          styles.primaryButton,
          {
            backgroundColor: canSubmit ? colors.brand.primary : colors.surface.raised,
            paddingVertical: spacing[3],
          },
        ]}
      >
        <Text
          style={{
            color: canSubmit ? colors.brand.onPrimary : colors.text.tertiary,
            fontSize: typography.labelButton.fontSize,
            fontFamily: nativeFontFamily(typography.labelButton),
            ...READING_START,
            fontWeight: typography.labelButton.fontWeight,
          }}
        >
          {t("feedback.submit")}
        </Text>
      </Pressable>
    </KeyboardAvoidingScreen>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  input: {
    borderWidth: 1,
    borderRadius: 10,
    minHeight: 140,
    textAlignVertical: "top",
  },
  contactInput: {
    borderWidth: 1,
    borderRadius: 10,
    minHeight: 48,
  },
  thumbnailGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
  },
  thumbnailWrapper: {
    width: 84,
    height: 84,
  },
  thumbnail: {
    width: "100%",
    height: "100%",
    borderRadius: 10,
  },
  // 44 px to tap, the small cross in its corner (review PS-10).
  removeButton: {
    position: "absolute",
    top: -6,
    end: -6,
    width: 44,
    height: 44,
    alignItems: "flex-end",
  },
  removeBadge: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  photoButton: {
    borderWidth: 1,
    borderRadius: 10,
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
