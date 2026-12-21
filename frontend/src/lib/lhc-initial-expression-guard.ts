/**
 * Keeps LHC-Forms from clearing an answer when an initialExpression evaluates
 * to nothing.
 *
 * LHC-Forms runs initialExpressions on load whenever the merged data is not
 * flagged as saved, which is how DtrWorkspace has calculatedExpressions
 * recompute. It writes each result over the item's value, so an empty
 * result erases an answer that $populate or the payer already supplied. In
 * this client an empty result is common: LHC-Forms has no launch context, so
 * `%patient` and similar resolve to nothing. An initialExpression only
 * proposes a starting value, so a blank one has nothing to contribute and
 * the item is left as it is. A non-empty result still applies.
 *
 * This patches the SDC ExpressionProcessor's internal _updateItemFromExp,
 * which every initialExpression result passes through, synchronous or not.
 * It is not public API, so the patch checks that it exists and does nothing
 * (with a warning) if a future LHC-Forms version renames it.
 */

const INITIAL_EXPRESSION_URLS = new Set([
  "http://hl7.org/fhir/uv/sdc/StructureDefinition/sdc-questionnaire-initialExpression",
  "http://hl7.org/fhir/StructureDefinition/questionnaire-initialExpression",
]);

type UpdateItemFromExp = (
  this: unknown,
  item: unknown,
  expURL: string,
  varName: string | undefined,
  newVal: unknown,
  ...rest: unknown[]
) => boolean;

interface ProcessorPrototype {
  _updateItemFromExp?: UpdateItemFromExp;
  __blankInitialGuard?: boolean;
}

/**
 * True when an expression result holds no usable value. A FHIRPath result
 * is an array; null, undefined (an evaluation error), empty strings and
 * empty objects in it count as blank.
 */
export function isBlankExpressionResult(result: unknown): boolean {
  const values = Array.isArray(result) ? result.flat(Infinity) : [result];
  return values.every(
    (v) =>
      v === null ||
      v === undefined ||
      (typeof v === "string" && v.trim() === "") ||
      (typeof v === "object" && Object.keys(v as object).length === 0),
  );
}

/** Patches every FHIR version's ExpressionProcessor that LHC-Forms loaded. */
export function installInitialExpressionGuard(lforms: unknown): void {
  const fhir = (lforms as { FHIR?: Record<string, unknown> } | undefined)?.FHIR;
  if (!fhir) return;
  for (const [version, support] of Object.entries(fhir)) {
    const proto = (
      support as { SDC?: { ExpressionProcessor?: { prototype?: unknown } } }
    )?.SDC?.ExpressionProcessor?.prototype as ProcessorPrototype | undefined;
    if (!proto || proto.__blankInitialGuard) continue;
    const update = proto._updateItemFromExp;
    if (typeof update !== "function") {
      console.warn(
        `[lhc-initial-expression-guard] LHC-Forms ${version} internals changed; blank initialExpression guard not installed.`,
      );
      continue;
    }
    proto._updateItemFromExp = function (
      item,
      expURL,
      varName,
      newVal,
      ...rest
    ) {
      if (
        INITIAL_EXPRESSION_URLS.has(expURL) &&
        isBlankExpressionResult(newVal)
      ) {
        return false;
      }
      return update.call(this, item, expURL, varName, newVal, ...rest);
    };
    proto.__blankInitialGuard = true;
  }
}
