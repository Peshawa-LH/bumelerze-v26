import { usePathname, useRouter } from "expo-router";
import { useEffect } from "react";
import { BackHandler } from "react-native";

/**
 * Android: when the screen showing has nothing beneath it, the phone's Back
 * button goes Home instead of closing the app, as the screen's own back
 * arrow does (`HeaderBackButton`).
 *
 * A screen outside the tabs opened straight from a link or a notification
 * (Feedback, I'm safe, sign-in, Join a home, the felt report, a 404, an admin
 * page) is the only screen in the stack. Its back arrow went Home, but
 * Android's Back closed the app (A2-7, Android parity sweep 2026-12-03). Home
 * itself and the onboarding keep Android's usual Back, which leaves the app.
 *
 * Mounted once, in the root layout. It only acts when nothing can go back,
 * so screens that handle Back themselves (`useHardwareBack`) and the
 * navigator's own back step come first whatever the listening order. iOS and
 * the web have no Back button; the listener never fires there.
 */
export function useHardwareBackGoesHome(): void {
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      if (router.canGoBack() || pathname === "/" || pathname.startsWith("/onboarding")) {
        return false;
      }
      router.replace("/");
      return true;
    });
    return () => subscription.remove();
  }, [router, pathname]);
}
