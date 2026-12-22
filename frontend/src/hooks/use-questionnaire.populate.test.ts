import type { QuestionnaireResponse } from "fhir/r4";
import { afterEach, describe, expect, it, vi } from "vitest";
import { postProviderPopulate } from "./use-questionnaire";

const params = {
  questionnaire: {
    resourceType: "Questionnaire" as const,
    status: "draft" as const,
  },
  packageBundle: {
    resourceType: "Bundle" as const,
    type: "collection" as const,
  },
  subject: "Patient/pat1",
};

async function populateBodyParameterNames(
  extra: { questionnaireResponse?: QuestionnaireResponse } = {},
): Promise<{ name: string; resource?: unknown }[]> {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    headers: new Headers(),
    json: () => Promise.resolve({ resourceType: "QuestionnaireResponse" }),
    clone() {
      return this;
    },
  });
  vi.stubGlobal("fetch", fetchMock);
  await postProviderPopulate({ ...params, ...extra });
  const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  return JSON.parse(init.body as string).parameter;
}

describe("postProviderPopulate", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends the current QuestionnaireResponse so it is bound as %resource", async () => {
    const questionnaireResponse: QuestionnaireResponse = {
      resourceType: "QuestionnaireResponse",
      status: "in-progress",
      item: [{ linkId: "1", answer: [{ valueString: "payer" }] }],
    };
    const parameters = await populateBodyParameterNames({
      questionnaireResponse,
    });
    expect(parameters.find((p) => p.name === "questionnaire-response")).toEqual(
      {
        name: "questionnaire-response",
        resource: questionnaireResponse,
      },
    );
  });

  it("omits questionnaire-response when there is none", async () => {
    const parameters = await populateBodyParameterNames();
    expect(parameters.map((p) => p.name)).not.toContain(
      "questionnaire-response",
    );
  });
});
