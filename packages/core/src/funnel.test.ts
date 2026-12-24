import { describe, expect, test } from "vitest";
import { FUNNEL_STEPS, stepsReachedOnHome } from "./funnel";

describe("funnel steps", () => {
  test("are in the order a newcomer reaches them", () => {
    expect(FUNNEL_STEPS).toEqual([
      "signed_up",
      "email_confirmed",
      "first_account",
      "enough_history",
      "first_answer",
    ]);
  });
});

describe("stepsReachedOnHome", () => {
  test("asking for an account or for more history is not an answer", () => {
    expect(stepsReachedOnHome("no_accounts", 0)).toEqual([]);
    expect(stepsReachedOnHome("needs_history", 59)).toEqual([]);
  });

  test("sixty days of history is enough, and covered is an answer", () => {
    expect(stepsReachedOnHome("covered_until_month_end", 60)).toEqual([
      "enough_history",
      "first_answer",
    ]);
  });

  test("a shortfall is an answer before there is enough history", () => {
    expect(stepsReachedOnHome("short", 3)).toEqual(["first_answer"]);
    expect(stepsReachedOnHome("covered_until_payday", 30)).toEqual(["first_answer"]);
  });
});
