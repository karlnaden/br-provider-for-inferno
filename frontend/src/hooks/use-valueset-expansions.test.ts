import type { ValueSet } from "fhir/r4";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loggedFetch } from "@/lib/logged-fetch";
import { expandValueSet } from "./use-valueset-expansions";

vi.mock("@/lib/logged-fetch", () => ({
  loggedFetch: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  fhirProxyUrl: (url: string) => url,
}));

const loggedFetchMock = vi.mocked(loggedFetch);

const PAYER = "http://payer.example/fhir";
const TOPPINGS = "http://payer.example/ValueSet/toppings";

const definition: ValueSet = {
  resourceType: "ValueSet",
  url: TOPPINGS,
  status: "active",
  compose: { include: [{ system: "http://payer.example/toppings" }] },
};

const expanded: ValueSet = {
  ...definition,
  expansion: {
    timestamp: "2026-12-21T00:00:00Z",
    contains: [{ system: "http://payer.example/toppings", code: "cheese" }],
  },
};

function respond(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/fhir+json" },
  });
}

describe("expandValueSet", () => {
  beforeEach(() => loggedFetchMock.mockReset());

  it("asks the payer's FHIR endpoint by canonical", async () => {
    loggedFetchMock.mockResolvedValueOnce(respond(200, expanded));

    const result = await expandValueSet(PAYER, {
      ref: TOPPINGS,
      url: TOPPINGS,
      version: "1.0.0",
      valueSet: definition,
    });

    expect(result.expansion?.contains?.[0].code).toBe("cheese");
    expect(loggedFetchMock).toHaveBeenCalledTimes(1);
    const [url, init, meta] = loggedFetchMock.mock.calls[0];
    const requested = new URL(String(url));
    expect(`${requested.origin}${requested.pathname}`).toBe(
      `${PAYER}/ValueSet/$expand`,
    );
    expect(requested.searchParams.get("url")).toBe(TOPPINGS);
    expect(requested.searchParams.get("valueSetVersion")).toBe("1.0.0");
    expect(init?.method).toBe("GET");
    expect(meta).toEqual({ payerUrl: PAYER, operationName: "$expand" });
  });

  it("posts the shipped definition when the payer cannot expand by url", async () => {
    loggedFetchMock
      .mockResolvedValueOnce(respond(404, { resourceType: "OperationOutcome" }))
      .mockResolvedValueOnce(
        respond(200, {
          resourceType: "Parameters",
          parameter: [{ name: "return", resource: expanded }],
        }),
      );

    const result = await expandValueSet(PAYER, {
      ref: TOPPINGS,
      url: TOPPINGS,
      valueSet: { ...definition, expansion: { timestamp: "x" } },
    });

    expect(result.url).toBe(TOPPINGS);
    const [url, init] = loggedFetchMock.mock.calls[1];
    expect(url).toBe(`${PAYER}/ValueSet/$expand`);
    expect(init?.method).toBe("POST");
    const body = JSON.parse(String(init?.body));
    expect(body.parameter[0].name).toBe("valueSet");
    expect(body.parameter[0].resource.expansion).toBeUndefined();
    expect(body.parameter[0].resource.compose).toEqual(definition.compose);
  });

  it("posts a contained ValueSet, which has no canonical", async () => {
    loggedFetchMock.mockResolvedValueOnce(respond(200, expanded));

    const result = await expandValueSet(PAYER, {
      ref: "#local",
      valueSet: { ...definition, url: undefined, id: "local" },
    });

    expect(result.id).toBe("local");
    expect(loggedFetchMock).toHaveBeenCalledTimes(1);
    expect(loggedFetchMock.mock.calls[0][1]?.method).toBe("POST");
  });

  it("fails when the payer returns no expansion", async () => {
    loggedFetchMock.mockResolvedValueOnce(respond(200, definition));
    await expect(
      expandValueSet(PAYER, { ref: TOPPINGS, url: TOPPINGS }),
    ).rejects.toThrow(/no expansion/);
  });
});
