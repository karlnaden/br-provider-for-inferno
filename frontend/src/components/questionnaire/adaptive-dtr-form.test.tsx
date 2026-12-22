import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render as rtlRender, waitFor } from "@testing-library/react";
import type { Questionnaire, QuestionnaireResponse, ValueSet } from "fhir/r4";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loggedFetch } from "@/lib/logged-fetch";
import { AdaptiveDtrForm } from "./adaptive-dtr-form";

vi.mock("@/lib/logged-fetch", () => ({ loggedFetch: vi.fn() }));
vi.mock("@/lib/api", () => ({ fhirProxyUrl: (url: string) => url }));

function render(ui: ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return rtlRender(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
}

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

  it("renders options the payer expands for a package ValueSet sent unexpanded", async () => {
    const toppingsUrl = "http://payer.example/ValueSet/toppings";
    const toppings: ValueSet = {
      resourceType: "ValueSet",
      url: toppingsUrl,
      status: "active",
      compose: { include: [{ system: "http://payer.example/toppings" }] },
    };
    vi.mocked(loggedFetch).mockResolvedValue(
      new Response(
        JSON.stringify({
          ...toppings,
          expansion: {
            timestamp: "2026-12-21T00:00:00Z",
            contains: [
              { system: "http://payer.example/toppings", code: "olives" },
            ],
          },
        }),
        { status: 200 },
      ),
    );
    const draft = structuredClone(payerDraft);
    const seed = draft.contained?.[0] as Questionnaire;
    seed.item?.push({
      linkId: "toppings",
      type: "choice",
      answerValueSet: toppingsUrl,
    });

    render(
      <AdaptiveDtrForm
        questionnaire={searchQuestionnaire}
        prepopulated={draft}
        packageValueSets={[toppings]}
        onSave={vi.fn()}
        payerFhirUrl="http://payer.example/fhir"
      />,
    );

    await waitFor(() => expect(rendererProps).toHaveBeenCalled());
    const item = lastRendererProps().questionnaire.item?.find(
      (i) => i.linkId === "toppings",
    );
    expect(item?.answerOption?.map((o) => o.valueCoding?.code)).toEqual([
      "olives",
    ]);
    const [url] = vi.mocked(loggedFetch).mock.calls[0];
    expect(String(url)).toContain(
      "http://payer.example/fhir/ValueSet/$expand?url=",
    );
  });
});
