import type { Questionnaire, QuestionnaireItem } from "fhir/r4";
import { describe, expect, it } from "vitest";
import {
  applyCandidates,
  CANDIDATE_EXPRESSION_URL,
  type CandidateMap,
  openCandidateLinkIds,
  openLformsItems,
  parseCandidates,
} from "./questionnaire-candidates";

const candidateExt = [
  {
    url: CANDIDATE_EXPRESSION_URL,
    valueExpression: { language: "text/cql", expression: '"Lib"."X"' },
  },
];

function questionnaire(...items: QuestionnaireItem[]): Questionnaire {
  return { resourceType: "Questionnaire", status: "active", item: items };
}

const coding = (code: string, display?: string) => ({
  valueCoding: { system: "http://example.org", code, display },
});

describe("parseCandidates", () => {
  it("collects value parts per linkId and skips empty or unknown ones", () => {
    const candidates = parseCandidates([
      { name: "response" },
      {
        name: "candidates",
        part: [
          { name: "linkId", valueString: "a" },
          { name: "value", valueCoding: { code: "x" } },
          { name: "value", valueBoolean: true },
        ],
      },
      {
        name: "candidates",
        part: [{ name: "linkId", valueString: "empty" }],
      },
    ]);
    expect([...candidates.keys()]).toEqual(["a"]);
    expect(candidates.get("a")).toEqual([{ valueCoding: { code: "x" } }]);
  });
});

describe("applyCandidates", () => {
  it("puts candidates first among a choice item's options, keeping the rest", () => {
    const q = questionnaire({
      linkId: "c",
      type: "choice",
      answerOption: [coding("a", "A"), coding("b", "B"), coding("c", "C")],
    });
    const candidates: CandidateMap = new Map([
      ["c", [coding("c"), coding("new", "New")]],
    ]);
    const options = applyCandidates(q, candidates).item?.[0].answerOption;
    expect(options?.map((o) => o.valueCoding?.code)).toEqual([
      "c",
      "new",
      "a",
      "b",
    ]);
    // A candidate already listed keeps the listed option's display.
    expect(options?.[0].valueCoding?.display).toBe("C");
  });

  it("gives a nested string item its string candidates", () => {
    const q = questionnaire({
      linkId: "g",
      type: "group",
      item: [{ linkId: "s", type: "string", extension: candidateExt }],
    });
    const result = applyCandidates(
      q,
      new Map([["s", [{ valueString: "alpha" }, coding("ignored")]]]),
    );
    expect(result.item?.[0].item?.[0].answerOption).toEqual([
      { valueString: "alpha" },
    ]);
    expect(q.item?.[0].item?.[0].answerOption).toBeUndefined();
  });

  it("leaves items it cannot render candidates for unchanged", () => {
    const q = questionnaire(
      { linkId: "i", type: "integer" },
      { linkId: "v", type: "choice", answerValueSet: "http://vs" },
      { linkId: "c", type: "choice" },
    );
    const result = applyCandidates(
      q,
      new Map([
        ["i", [{ valueInteger: 1 }]],
        ["v", [coding("x")]],
        ["c", [{ valueString: "not a coding" }]],
      ]),
    );
    expect(result).toBe(q);
  });
});

describe("openCandidateLinkIds / openLformsItems", () => {
  it("opens string items whose options come from a candidateExpression", () => {
    const q = questionnaire(
      {
        linkId: "s",
        type: "string",
        extension: candidateExt,
        answerOption: [{ valueString: "alpha" }],
      },
      { linkId: "plain", type: "string", answerOption: [{ valueString: "x" }] },
      { linkId: "noOptions", type: "string", extension: candidateExt },
    );
    const linkIds = openCandidateLinkIds(q);
    expect(linkIds).toEqual(["s"]);

    interface Item {
      linkId: string;
      answerConstraint?: string;
      items?: Item[];
    }
    const formDef: { items: Item[] } = {
      items: [{ linkId: "g", items: [{ linkId: "s" }] }, { linkId: "plain" }],
    };
    openLformsItems(formDef, linkIds);
    expect(formDef.items[0].items).toEqual([
      { linkId: "s", answerConstraint: "optionsOrString" },
    ]);
    expect(formDef.items[1].answerConstraint).toBeUndefined();
  });
});
