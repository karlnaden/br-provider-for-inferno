import { describe, expect, it } from "vitest";
import {
  buildNonSteadyStateOutcome,
  questionnaireCanonical,
} from "./use-calculation-issue-reporter";

describe("buildNonSteadyStateOutcome", () => {
  it("reports one error per unsettled item", () => {
    const outcome = buildNonSteadyStateOutcome({
      unsettledLinkIds: ["no-steady-state-a", "no-steady-state-b"],
    });
    expect(outcome.issue).toHaveLength(2);
    expect(outcome.issue[0]).toMatchObject({
      severity: "error",
      code: "processing",
      expression: [
        "Questionnaire.repeat(item).where(linkId = 'no-steady-state-a')",
      ],
    });
  });

  it("reports a single error when no item is known", () => {
    const outcome = buildNonSteadyStateOutcome({ unsettledLinkIds: [] });
    expect(outcome.issue).toHaveLength(1);
    expect(outcome.issue[0].expression).toBeUndefined();
  });
});

describe("questionnaireCanonical", () => {
  it("includes the version when present", () => {
    expect(
      questionnaireCanonical({
        resourceType: "Questionnaire",
        status: "draft",
        url: "urn:q",
        version: "1.0.0",
      }),
    ).toBe("urn:q|1.0.0");
  });

  it("is undefined without a url", () => {
    expect(
      questionnaireCanonical({
        resourceType: "Questionnaire",
        status: "draft",
      }),
    ).toBeUndefined();
  });
});
