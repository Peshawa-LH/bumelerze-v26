import { toCommunityError } from "@/features/community/transport";
import { toHubError } from "@/features/eventhub/transport";

import { toAccountError } from "../auth-errors";
import {
  isTwoStepNeededError,
  noteTwoStepNeeded,
  onTwoStepNeeded,
  signalTwoStepNeeded,
} from "../two-step-needed";

/**
 * Migration 0091: a write refused because this session has not given its
 * 6-digit code carries `two_step_needed`. Every error mapper of a public
 * write passes it on to the code screen and keeps its own wording.
 */

jest.mock("@/lib/supabase", () => ({
  getSupabaseClient: () => null,
  isSupabaseConfigured: () => false,
  signInAnonymously: jest.fn(),
  resetAnonymousSignIn: jest.fn(),
}));

// What PostgREST sends for the trigger's refusal (migration 0091).
const REFUSED = {
  code: "42501",
  message: "event_comments: two_step_needed",
  hint: "Enter the sign-in code on this device first.",
};

describe("the code-needed signal", () => {
  it("recognises the server's token and nothing else", () => {
    expect(isTwoStepNeededError(REFUSED)).toBe(true);
    expect(isTwoStepNeededError({ message: "delete_my_account: two_step_needed" })).toBe(
      true,
    );
    expect(
      isTwoStepNeededError({
        code: "42501",
        message: "new row violates row-level security policy",
      }),
    ).toBe(false);
    expect(isTwoStepNeededError(null)).toBe(false);
    expect(isTwoStepNeededError("two_step_needed")).toBe(false);
  });

  it("reaches every listener until it unsubscribes", () => {
    const first = jest.fn();
    const second = jest.fn();
    const stopFirst = onTwoStepNeeded(first);
    const stopSecond = onTwoStepNeeded(second);
    expect(noteTwoStepNeeded(REFUSED)).toBe(true);
    expect(noteTwoStepNeeded({ message: "rate_limited" })).toBe(false);
    signalTwoStepNeeded();
    expect(first).toHaveBeenCalledTimes(2);
    expect(second).toHaveBeenCalledTimes(2);
    stopFirst();
    signalTwoStepNeeded();
    expect(first).toHaveBeenCalledTimes(2);
    expect(second).toHaveBeenCalledTimes(3);
    stopSecond();
  });
});

describe("the error mappers of public writes", () => {
  const heard = jest.fn();
  let stop: () => void;

  beforeEach(() => {
    heard.mockReset();
    stop = onTwoStepNeeded(heard);
  });

  afterEach(() => stop());

  it("hub comments: the code screen opens, the line under the box says to try again", () => {
    expect(toHubError(REFUSED).code).toBe("unknown");
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("posts and post comments: never 'forbidden', which would say the person may not", () => {
    expect(
      toCommunityError({ ...REFUSED, message: "profile_posts: two_step_needed" }).code,
    ).toBe("unknown");
    expect(heard).toHaveBeenCalledTimes(1);
    // an ordinary refusal is still 'forbidden' and opens nothing
    expect(toCommunityError({ code: "42501", message: "permission denied" }).code).toBe(
      "forbidden",
    );
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("account screens: the existing 'code needed' wording", () => {
    expect(
      toAccountError({ ...REFUSED, message: "profiles: two_step_needed" }).code,
    ).toBe("code_needed");
    expect(heard).toHaveBeenCalledTimes(1);
    expect(toAccountError({ message: "something else" }).code).toBe("unknown");
    expect(heard).toHaveBeenCalledTimes(1);
  });
});
