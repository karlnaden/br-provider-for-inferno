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

describe("postProviderPopulate response", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function respondWith(body: unknown) {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: () => Promise.resolve(body),
        clone() {
          return this;
        },
      }),
    );
  }

  it("reads candidates and both issue sources from a Parameters response", async () => {
    respondWith({
      resourceType: "Parameters",
      parameter: [
        {
          name: "response",
          resource: {
            resourceType: "QuestionnaireResponse",
            status: "in-progress",
            contained: [
              {
                resourceType: "OperationOutcome",
                issue: [{ severity: "error", code: "exception" }],
              },
            ],
          },
        },
        {
          name: "candidates",
          part: [
            { name: "linkId", valueString: "q1" },
            { name: "value", valueString: "alpha" },
            { name: "value", valueString: "beta" },
          ],
        },
        {
          name: "issues",
          resource: {
            resourceType: "OperationOutcome",
            issue: [{ severity: "warning", code: "exception" }],
          },
        },
      ],
    });
    const result = await postProviderPopulate(params);
    expect(result.response?.resourceType).toBe("QuestionnaireResponse");
    expect(result.candidates.get("q1")).toEqual([
      { valueString: "alpha" },
      { valueString: "beta" },
    ]);
    expect(result.issues?.issue?.map((i) => i.severity)).toEqual([
      "warning",
      "error",
    ]);
  });

  it("has no candidates for a bare QuestionnaireResponse", async () => {
    respondWith({ resourceType: "QuestionnaireResponse", status: "completed" });
    const result = await postProviderPopulate(params);
    expect(result.candidates.size).toBe(0);
  });
});
