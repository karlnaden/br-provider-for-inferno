import { afterEach, describe, expect, it } from "vitest";
import {
  CALCULATION_STATE_EVENT,
  type CalculationStateDetail,
  installCalculationGuard,
  MAX_CALCULATION_PASSES,
} from "./lhc-calculation-guard";

const CALCULATED =
  "http://hl7.org/fhir/uv/sdc/StructureDefinition/sdc-questionnaire-calculatedExpression";

interface FakeItem {
  linkId: string;
  value: number;
}

/**
 * Mimics the shape of LHC-Forms' SDC ExpressionProcessor: runCalculations
 * starts a run, _asyncRunCalculations recurses while any value changed, and
 * _evaluateExpression reports whether an item's value changed.
 */
function makeProcessorClass(step: (items: FakeItem[]) => FakeItem[]) {
  function ExpressionProcessor(
    this: Record<string, unknown>,
    items: FakeItem[],
  ) {
    this._lfData = { items };
  }
  ExpressionProcessor.prototype = {
    runCalculations(this: Record<string, unknown>) {
      if (this._currentRunPromise) return this._currentRunPromise;
      this._currentRunPromise = (
        this._asyncRunCalculations as () => Promise<void>
      )().then(() => {
        this._currentRunPromise = undefined;
      });
      return this._currentRunPromise;
    },
    _asyncRunCalculations(this: Record<string, unknown>): Promise<void> {
      const lfData = this._lfData as { items: FakeItem[] };
      const next = step(lfData.items);
      let anyChanged = false;
      next.forEach((item, i) => {
        const changed = (
          this._evaluateExpression as (
            item: FakeItem,
            ext: { url: string },
            v: number,
          ) => boolean
        )(lfData.items[i], { url: CALCULATED }, item.value);
        if (changed) anyChanged = true;
      });
      return Promise.resolve().then(() =>
        anyChanged
          ? (this._asyncRunCalculations as () => Promise<void>)()
          : undefined,
      );
    },
    _evaluateExpression(item: FakeItem, _ext: unknown, value: number) {
      const changed = item.value !== value;
      item.value = value;
      return changed;
    },
  };
  return ExpressionProcessor as unknown as new (
    items: FakeItem[],
  ) => { runCalculations(): Promise<void>; _lfData: unknown };
}

function collectEvents() {
  const events: CalculationStateDetail[] = [];
  const handler = (e: Event) =>
    events.push((e as CustomEvent<CalculationStateDetail>).detail);
  window.addEventListener(CALCULATION_STATE_EVENT, handler);
  return {
    events,
    stop: () => window.removeEventListener(CALCULATION_STATE_EVENT, handler),
  };
}

describe("installCalculationGuard", () => {
  let stop: (() => void) | undefined;
  afterEach(() => stop?.());

  it("lets calculations that settle run to completion", async () => {
    // b = a + 1, a = 1: settles after a couple of passes.
    const Processor = makeProcessorClass((items) => [
      { linkId: "a", value: 1 },
      { linkId: "b", value: items[0].value + 1 },
    ]);
    installCalculationGuard({
      FHIR: { R4: { SDC: { ExpressionProcessor: Processor } } },
    });
    const collector = collectEvents();
    stop = collector.stop;

    const processor = new Processor([
      { linkId: "a", value: 0 },
      { linkId: "b", value: 0 },
    ]);
    await processor.runCalculations();
    await Promise.resolve();

    expect(collector.events).toEqual([
      { lfData: processor._lfData, steady: true, unsettledLinkIds: [] },
    ]);
  });

  it("stops calculations that never settle and names the items", async () => {
    // a = b + 1, b = a + 1: grows forever.
    const Processor = makeProcessorClass((items) => [
      { linkId: "a", value: items[1].value + 1 },
      { linkId: "b", value: items[0].value + 1 },
    ]);
    installCalculationGuard({
      FHIR: { R4: { SDC: { ExpressionProcessor: Processor } } },
    });
    const collector = collectEvents();
    stop = collector.stop;

    const items = [
      { linkId: "a", value: 0 },
      { linkId: "b", value: 0 },
    ];
    const processor = new Processor(items);
    await processor.runCalculations();
    await Promise.resolve();

    expect(collector.events).toHaveLength(1);
    expect(collector.events[0].steady).toBe(false);
    expect(collector.events[0].unsettledLinkIds).toEqual(["a", "b"]);
    expect(items[0].value).toBeLessThanOrEqual(MAX_CALCULATION_PASSES * 2);

    // Further runs for the same form are halted.
    const before = items[0].value;
    await processor.runCalculations();
    await Promise.resolve();
    expect(items[0].value).toBe(before);
    expect(collector.events).toHaveLength(1);
  });

  it("leaves LHC-Forms alone when its internals are missing", () => {
    const proto = { runCalculations() {} };
    installCalculationGuard({
      FHIR: { R4: { SDC: { ExpressionProcessor: { prototype: proto } } } },
    });
    expect(proto).not.toHaveProperty("__steadyStateGuard");
  });
});
