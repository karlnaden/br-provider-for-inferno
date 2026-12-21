import { describe, expect, it, vi } from "vitest";
import {
  installInitialExpressionGuard,
  isBlankExpressionResult,
} from "./lhc-initial-expression-guard";

const INITIAL =
  "http://hl7.org/fhir/uv/sdc/StructureDefinition/sdc-questionnaire-initialExpression";
const CALCULATED =
  "http://hl7.org/fhir/uv/sdc/StructureDefinition/sdc-questionnaire-calculatedExpression";

interface FakeItem {
  value: unknown;
}

/**
 * Mimics LHC-Forms' SDC ExpressionProcessor._updateItemFromExp: writes the
 * expression result over the item's value and reports whether it changed.
 */
function makeLForms() {
  const update = vi.fn(
    (
      item: FakeItem,
      _url: string,
      _varName: string | undefined,
      newVal: unknown[],
    ) => {
      const next = newVal.length ? newVal[0] : null;
      const changed = item.value !== next;
      item.value = next;
      return changed;
    },
  );
  function ExpressionProcessor() {}
  ExpressionProcessor.prototype = { _updateItemFromExp: update };
  const lforms = { FHIR: { R4: { SDC: { ExpressionProcessor } } } };
  installInitialExpressionGuard(lforms);
  const processor = new (
    ExpressionProcessor as unknown as new () => {
      _updateItemFromExp: (
        item: FakeItem,
        url: string,
        varName: string | undefined,
        newVal: unknown[],
      ) => boolean;
    }
  )();
  return { processor, update, lforms };
}

describe("installInitialExpressionGuard", () => {
  it("keeps a payer-supplied answer when an initialExpression is blank", () => {
    const { processor, update } = makeLForms();
    const item = { value: "payer answer" };

    expect(processor._updateItemFromExp(item, INITIAL, undefined, [])).toBe(
      false,
    );
    expect(item.value).toBe("payer answer");
    expect(update).not.toHaveBeenCalled();
  });

  it("applies a non-empty initialExpression result", () => {
    const { processor } = makeLForms();
    const item = { value: "payer answer" };

    expect(
      processor._updateItemFromExp(item, INITIAL, undefined, ["ehr value"]),
    ).toBe(true);
    expect(item.value).toBe("ehr value");
  });

  it("leaves blank calculatedExpression results to LHC-Forms", () => {
    const { processor } = makeLForms();
    const item = { value: 3 };

    expect(processor._updateItemFromExp(item, CALCULATED, undefined, [])).toBe(
      true,
    );
    expect(item.value).toBeNull();
  });

  it("patches each prototype once", () => {
    const { processor, update, lforms } = makeLForms();
    installInitialExpressionGuard(lforms);

    processor._updateItemFromExp({ value: null }, INITIAL, undefined, ["x"]);
    expect(update).toHaveBeenCalledTimes(1);
  });

  it("warns and leaves LHC-Forms alone when the internals are missing", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    function ExpressionProcessor() {}
    ExpressionProcessor.prototype = {};
    installInitialExpressionGuard({
      FHIR: { R4: { SDC: { ExpressionProcessor } } },
    });
    expect(warn).toHaveBeenCalled();
    expect(ExpressionProcessor.prototype).toEqual({});
    warn.mockRestore();
  });
});

describe("isBlankExpressionResult", () => {
  it.each([
    [[], true],
    [[null], true],
    [[undefined, ""], true],
    [[[]], true],
    [[{}], true],
    [undefined, true],
    [["  "], true],
    [[0], false],
    [[false], false],
    [["x"], false],
    [[{ code: "a" }], false],
    [[null, "x"], false],
  ])("%j -> %s", (result, blank) => {
    expect(isBlankExpressionResult(result)).toBe(blank);
  });
});
