/**
 * Stops LHC-Forms from recalculating forever when calculated items never
 * reach a steady state.
 *
 * LHC-Forms re-runs every expression while any value changed, with no limit
 * on the number of passes, and chains each pass on a microtask. When two
 * calculatedExpressions feed each other (A = B + 1, B = A + 1) the page
 * freezes. DTR requires the client to iterate to a steady state, and to treat
 * the Questionnaire as erroneous when one can never be reached (spec-66,
 * spec-67): https://hl7.org/fhir/us/davinci-dtr/2.2.0/en/specification.html
 *
 * This patches the SDC ExpressionProcessor's internal methods. They are not
 * public API, so the patch checks that they exist and does nothing (with a
 * warning) if a future LHC-Forms version renames them.
 */

export const MAX_CALCULATION_PASSES = 100;

export const CALCULATION_STATE_EVENT = "lhc-calculation-state";

const CALCULATED_EXPRESSION_URL =
  "http://hl7.org/fhir/uv/sdc/StructureDefinition/sdc-questionnaire-calculatedExpression";

export interface CalculationStateDetail {
  /** The LFormsData instance whose calculations ran. */
  lfData: unknown;
  /** False when the run stopped at the pass limit without settling. */
  steady: boolean;
  /** linkIds of calculated items still changing when the run was stopped. */
  unsettledLinkIds: string[];
}

/** A form whose calculations were stopped before they settled. */
export interface CalculationIssue {
  unsettledLinkIds: string[];
}

interface ProcessorInternals {
  _lfData: unknown;
  _currentRunPromise?: Promise<unknown>;
  __passes?: number;
  __hitLimit?: boolean;
  __halted?: boolean;
  __unsettled?: Set<string>;
}

type ProcessorMethod = (
  this: ProcessorInternals,
  ...args: unknown[]
) => unknown;

interface ProcessorPrototype {
  runCalculations?: ProcessorMethod;
  _asyncRunCalculations?: ProcessorMethod;
  _evaluateExpression?: ProcessorMethod;
  __steadyStateGuard?: boolean;
}

/** Patches every FHIR version's ExpressionProcessor that LHC-Forms loaded. */
export function installCalculationGuard(lforms: unknown): void {
  const fhir = (lforms as { FHIR?: Record<string, unknown> } | undefined)?.FHIR;
  if (!fhir) return;
  for (const [version, support] of Object.entries(fhir)) {
    const proto = (
      support as { SDC?: { ExpressionProcessor?: { prototype?: unknown } } }
    )?.SDC?.ExpressionProcessor?.prototype as ProcessorPrototype | undefined;
    if (!proto || proto.__steadyStateGuard) continue;
    if (
      typeof proto.runCalculations !== "function" ||
      typeof proto._asyncRunCalculations !== "function" ||
      typeof proto._evaluateExpression !== "function"
    ) {
      console.warn(
        `[lhc-calculation-guard] LHC-Forms ${version} internals changed; steady-state guard not installed.`,
      );
      continue;
    }
    patchPrototype(proto);
  }
}

function patchPrototype(proto: ProcessorPrototype): void {
  const runCalculations = proto.runCalculations as ProcessorMethod;
  const asyncRunCalculations = proto._asyncRunCalculations as ProcessorMethod;
  const evaluateExpression = proto._evaluateExpression as ProcessorMethod;

  // A new top-level run starts the pass count over. While a run is in
  // progress LHC-Forms only queues another one, so the count is left alone.
  // Once a run hits the limit, calculation stops for this form: each value
  // change would otherwise start another run that also never settles. DTR
  // expects automatic population to end at that point (spec-67).
  proto.runCalculations = function (...args) {
    if (this.__halted) return Promise.resolve();
    const startsRun = !this._currentRunPromise;
    if (startsRun) {
      this.__passes = 0;
      this.__hitLimit = false;
      this.__unsettled = new Set();
    }
    const result = runCalculations.apply(this, args);
    if (startsRun && result instanceof Promise) {
      result.then(
        () => emitState(this),
        () => {},
      );
    }
    return result;
  };

  // Each recursive call is one pass. Past the limit, end the run as if it
  // had settled so LHC-Forms finishes loading the form, and flag it.
  proto._asyncRunCalculations = function (...args) {
    this.__passes = (this.__passes ?? 0) + 1;
    if (this.__passes > MAX_CALCULATION_PASSES) {
      this.__hitLimit = true;
      this.__halted = true;
      return Promise.resolve();
    }
    return asyncRunCalculations.apply(this, args);
  };

  // Records which calculated items still change on the last allowed pass,
  // so the error can name them.
  proto._evaluateExpression = function (...args) {
    const changed = evaluateExpression.apply(this, args);
    if (changed && (this.__passes ?? 0) >= MAX_CALCULATION_PASSES) {
      const [item, extension] = args as [{ linkId?: string }, { url?: string }];
      if (extension?.url === CALCULATED_EXPRESSION_URL && item?.linkId) {
        this.__unsettled?.add(item.linkId);
      }
    }
    return changed;
  };

  proto.__steadyStateGuard = true;
}

function emitState(processor: ProcessorInternals): void {
  const detail: CalculationStateDetail = {
    lfData: processor._lfData,
    steady: !processor.__hitLimit,
    unsettledLinkIds: [...(processor.__unsettled ?? [])],
  };
  window.dispatchEvent(new CustomEvent(CALCULATION_STATE_EVENT, { detail }));
}
