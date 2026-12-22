/**
 * Makes LHC-Forms export free text typed into a string item that has an
 * answer list and accepts other values (answerConstraint optionsOrString).
 *
 * The renderer opens string items this way when their answer options are
 * candidateExpression suggestions (see questionnaire-candidates.ts). The form
 * accepts the typed text and shows it in italics as "not on list", but before
 * export LHC-Forms reduces such a value to a bare string, and its R4
 * exporter (_lfItemValueToFhirAnswer) only turns bare strings into
 * valueString for coded items. For a string item the answer is dropped.
 * Options picked from the list are objects ({text}) and export as
 * valueString, so this hands the exporter the typed text in that same shape.
 *
 * _lfItemValueToFhirAnswer is not public API, so the patch checks that it
 * exists and does nothing (with a warning) if a future version renames it.
 */

interface LformsExportItem {
  dataType?: string;
  answers?: unknown;
  answerConstraint?: string;
  value?: unknown;
}

type ToFhirAnswer = (this: unknown, item: LformsExportItem) => unknown;

interface SdcExporter {
  _lfItemValueToFhirAnswer?: ToFhirAnswer;
  __openStringExport?: boolean;
}

const asOption = (value: unknown) =>
  typeof value === "string" ? { text: value } : value;

/**
 * The item with typed text wrapped as {text}, when it is an open string item
 * with an answer list; otherwise the item itself.
 */
export function withTypedTextAsOptions(
  item: LformsExportItem,
): LformsExportItem {
  if (
    item.dataType !== "ST" ||
    !item.answers ||
    item.answerConstraint !== "optionsOrString"
  ) {
    return item;
  }
  const value = Array.isArray(item.value)
    ? item.value.map(asOption)
    : asOption(item.value);
  return { ...item, value };
}

/** Patches every FHIR version's SDC exporter that LHC-Forms loaded. */
export function installOpenStringExport(lforms: unknown): void {
  const fhir = (lforms as { FHIR?: Record<string, unknown> } | undefined)?.FHIR;
  if (!fhir) return;
  for (const [version, support] of Object.entries(fhir)) {
    const sdc = (support as { SDC?: SdcExporter } | undefined)?.SDC;
    if (!sdc || sdc.__openStringExport) continue;
    const toAnswer = sdc._lfItemValueToFhirAnswer;
    if (typeof toAnswer !== "function") {
      console.warn(
        `[lhc-open-string-export] LHC-Forms ${version} internals changed; free text in open string items will not export.`,
      );
      continue;
    }
    sdc._lfItemValueToFhirAnswer = function (item) {
      return toAnswer.call(this, withTypedTextAsOptions(item));
    };
    sdc.__openStringExport = true;
  }
}
