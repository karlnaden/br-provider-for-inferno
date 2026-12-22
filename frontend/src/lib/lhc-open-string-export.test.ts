import { describe, expect, it, vi } from "vitest";
import {
  installOpenStringExport,
  withTypedTextAsOptions,
} from "./lhc-open-string-export";

const open = { dataType: "ST", answers: [{ text: "alpha" }] };

describe("withTypedTextAsOptions", () => {
  it("wraps typed text in an open string item, keeping picked options", () => {
    expect(
      withTypedTextAsOptions({
        ...open,
        answerConstraint: "optionsOrString",
        value: "typed",
      }).value,
    ).toEqual({ text: "typed" });
    expect(
      withTypedTextAsOptions({
        ...open,
        answerConstraint: "optionsOrString",
        value: [{ text: "alpha" }, "typed"],
      }).value,
    ).toEqual([{ text: "alpha" }, { text: "typed" }]);
  });

  it("leaves other items alone", () => {
    const restricted = { ...open, value: "typed" };
    expect(withTypedTextAsOptions(restricted)).toBe(restricted);
    const coded = {
      dataType: "CODING",
      answers: [],
      answerConstraint: "optionsOrString",
      value: "typed",
    };
    expect(withTypedTextAsOptions(coded)).toBe(coded);
  });
});

describe("installOpenStringExport", () => {
  it("hands the exporter the wrapped value, once", () => {
    const original = vi.fn((item: { value?: unknown }) => item.value);
    const lforms = {
      FHIR: { R4: { SDC: { _lfItemValueToFhirAnswer: original } } },
    };
    installOpenStringExport(lforms);
    installOpenStringExport(lforms);
    const sdc = lforms.FHIR.R4.SDC as {
      _lfItemValueToFhirAnswer: typeof original;
    };
    expect(
      sdc._lfItemValueToFhirAnswer({
        ...open,
        answerConstraint: "optionsOrString",
        value: "typed",
      } as never),
    ).toEqual({ text: "typed" });
    expect(original).toHaveBeenCalledTimes(1);
  });

  it("warns and skips when the internal is missing", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    installOpenStringExport({ FHIR: { R4: { SDC: {} } } });
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
