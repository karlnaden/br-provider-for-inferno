import type { Questionnaire, ValueSet } from "fhir/r4";
import { describe, expect, it } from "vitest";
import { inlineValueSets } from "./dtr-ingestion";
import {
  asExpansionFor,
  expansionFromResponse,
  pendingExpansions,
} from "./valueset-expansion";

const TOPPINGS = "http://payer.example/ValueSet/toppings";

const toppingsDefinition: ValueSet = {
  resourceType: "ValueSet",
  id: "toppings",
  url: TOPPINGS,
  version: "1.0.0",
  status: "active",
  compose: {
    include: [{ system: "http://payer.example/toppings" }],
  },
};

const toppingsExpansion: ValueSet = {
  ...toppingsDefinition,
  expansion: {
    timestamp: "2026-12-21T00:00:00Z",
    contains: [
      { system: "http://payer.example/toppings", code: "cheese" },
      { system: "http://payer.example/toppings", code: "olives" },
    ],
  },
};

function questionnaireWith(answerValueSet: string): Questionnaire {
  return {
    resourceType: "Questionnaire",
    status: "active",
    item: [
      {
        linkId: "order",
        type: "group",
        item: [{ linkId: "toppings", type: "choice", answerValueSet }],
      },
    ],
  };
}

describe("pendingExpansions", () => {
  it("requests a package ValueSet shipped without an expansion", () => {
    expect(
      pendingExpansions(questionnaireWith(TOPPINGS), [toppingsDefinition], []),
    ).toEqual([
      {
        ref: TOPPINGS,
        url: TOPPINGS,
        version: "1.0.0",
        valueSet: toppingsDefinition,
      },
    ]);
  });

  it("skips a ValueSet that already has an expansion", () => {
    expect(
      pendingExpansions(questionnaireWith(TOPPINGS), [toppingsExpansion], []),
    ).toEqual([]);
    // An expanded copy wins over an unexpanded one, wherever each came from.
    expect(
      pendingExpansions(
        questionnaireWith(TOPPINGS),
        [toppingsExpansion],
        [toppingsDefinition],
      ),
    ).toEqual([]);
  });

  it("requests a canonical the payer did not ship, by url", () => {
    expect(
      pendingExpansions(questionnaireWith(`${TOPPINGS}|2.0`), [], []),
    ).toEqual([
      { ref: TOPPINGS, url: TOPPINGS, version: "2.0", valueSet: undefined },
    ]);
  });

  it("requests a contained ValueSet by its definition", () => {
    const contained: ValueSet = {
      resourceType: "ValueSet",
      id: "local-toppings",
      status: "active",
      compose: toppingsDefinition.compose,
    };
    expect(
      pendingExpansions(questionnaireWith("#local-toppings"), [], [contained]),
    ).toEqual([
      {
        ref: "#local-toppings",
        url: undefined,
        version: undefined,
        valueSet: contained,
      },
    ]);
  });

  it("skips references it cannot expand or need not", () => {
    expect(pendingExpansions(questionnaireWith("#missing"), [], [])).toEqual(
      [],
    );
    const withOptions = questionnaireWith(TOPPINGS);
    const item = withOptions.item?.[0].item?.[0];
    if (item) item.answerOption = [{ valueCoding: { code: "cheese" } }];
    expect(pendingExpansions(withOptions, [toppingsDefinition], [])).toEqual(
      [],
    );
  });

  it("requests each reference once", () => {
    const q = questionnaireWith(TOPPINGS);
    q.item?.push({ linkId: "more", type: "choice", answerValueSet: TOPPINGS });
    expect(pendingExpansions(q, [toppingsDefinition], [])).toHaveLength(1);
  });
});

describe("expansionFromResponse", () => {
  it("reads a ValueSet or a Parameters wrapper", () => {
    expect(expansionFromResponse(toppingsExpansion)).toBe(toppingsExpansion);
    expect(
      expansionFromResponse({
        resourceType: "Parameters",
        parameter: [{ name: "return", resource: toppingsExpansion }],
      }),
    ).toBe(toppingsExpansion);
  });

  it("returns null without an expansion", () => {
    expect(expansionFromResponse(toppingsDefinition)).toBeNull();
    expect(expansionFromResponse(null)).toBeNull();
  });
});

describe("asExpansionFor", () => {
  it("keys the expansion so inlineValueSets resolves the reference", () => {
    const fromPayer = { ...toppingsExpansion, id: "server-id", url: undefined };
    for (const ref of [TOPPINGS, "#local-toppings"]) {
      const expansion = asExpansionFor({ ref }, fromPayer);
      const inlined = inlineValueSets(questionnaireWith(ref), [], [expansion]);
      expect(
        inlined.item?.[0].item?.[0].answerOption?.map(
          (o) => o.valueCoding?.code,
        ),
      ).toEqual(["cheese", "olives"]);
    }
  });
});
