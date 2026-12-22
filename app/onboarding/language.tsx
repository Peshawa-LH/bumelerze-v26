import { Redirect } from "expo-router";

/**
 * The language step moved to the start of the onboarding (`/onboarding`,
 * app 26.5.14). This address forwards there for anything that still opens
 * it.
 */
export default function OnboardingLanguageRedirect() {
  return <Redirect href="/onboarding" />;
}
