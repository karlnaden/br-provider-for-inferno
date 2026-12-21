import { render } from "@testing-library/react";
import type { Questionnaire, QuestionnaireResponse } from "fhir/r4";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AdaptiveDtrForm } from "./adaptive-dtr-form";

const rendererProps = vi.fn();

vi.mock("./lhc-form-renderer", () => ({
  LhcFormRenderer: (props: Record<string, unknown>) => {
    rendererProps(props);
    return null;
  },
}));
vi.mock("@/hooks/use-questionnaire", () => ({
  useNextQuestion: () => ({ isPending: false, mutateAsync: vi.fn() }),
}));
vi.mock("@/hooks/use-calculation-issue-reporter", () => ({
  useCalculationIssueReporter: () => ({
    issue: null,
    logStatus: undefined,
    onCalculationIssue: vi.fn(),
  }),
}));

const searchQuestionnaire: Questionnaire = {
  resourceType: "Questionnaire",
  url: "http://payer.example/Questionnaire/adaptive",
  status: "active",
  extension: [
    {
      url: "http://hl7.org/fhir/StructureDefinition/cqf-library",
      valueCanonical: "http://payer.example/Library/adaptive",
    },
  ],
};

// A payer package draft whose contained Questionnaire carries an initial
// question to pre-populate before the first $next-question (DTR spec-26).
const payerDraft: QuestionnaireResponse = {
  resourceType: "QuestionnaireResponse",
  status: "in-progress",
  questionnaire: "#adaptive-1",
  contained: [
    {
      resourceType: "Questionnaire",
      id: "adaptive-1",
      status: "active",
      derivedFrom: ["http://payer.example/Questionnaire/adaptive"],
      item: [
        {
          linkId: "age",
          type: "integer",
          text: "Patient age",
          extension: [
            {
              url: "http://hl7.org/fhir/uv/sdc/StructureDefinition/sdc-questionnaire-initialExpression",
              valueExpression: {
                language: "text/cql-identifier",
                expression: "AgeInYears",
              },
            },
          ],
        },
      ],
    },
  ],
  item: [{ linkId: "age", answer: [{ valueInteger: 64 }] }],
};

function lastRendererProps() {
  return rendererProps.mock.calls.at(-1)?.[0] as {
    questionnaire: Questionnaire;
    recalculateOnLoad: boolean;
  };
}

describe("AdaptiveDtrForm", () => {
  beforeEach(() => rendererProps.mockClear());

  it("renders the payer draft's initial questions and recalculates them", () => {
    render(
      <AdaptiveDtrForm
        questionnaire={searchQuestionnaire}
        prepopulated={payerDraft}
        onSave={vi.fn()}
        payerFhirUrl="http://payer.example/fhir"
      />,
    );

    const props = lastRendererProps();
    expect(props.questionnaire.item?.map((i) => i.linkId)).toEqual(["age"]);
    expect(props.recalculateOnLoad).toBe(true);
  });

  it("keeps saved values over calculated ones when resuming a saved draft", () => {
    render(
      <AdaptiveDtrForm
        questionnaire={searchQuestionnaire}
        prepopulated={payerDraft}
        resumed
        onSave={vi.fn()}
        payerFhirUrl="http://payer.example/fhir"
      />,
    );

    const props = lastRendererProps();
    expect(props.questionnaire.item?.map((i) => i.linkId)).toEqual(["age"]);
    expect(props.recalculateOnLoad).toBe(false);
  });
});
