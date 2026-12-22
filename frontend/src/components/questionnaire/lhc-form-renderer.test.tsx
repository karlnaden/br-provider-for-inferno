import { act, render, screen, waitFor } from "@testing-library/react";
import type { Questionnaire } from "fhir/r4";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CALCULATION_STATE_EVENT } from "@/lib/lhc-calculation-guard";
import { LhcFormRenderer } from "./lhc-form-renderer";

vi.mock("@/lib/lhc-forms-loader", () => ({
  loadLhcForms: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/hooks/use-practitioner-ref", () => ({
  usePractitionerRef: () => undefined,
}));

const questionnaire: Questionnaire = {
  resourceType: "Questionnaire",
  status: "active",
  title: "Test Questionnaire",
};

function mockLForms(
  addFormToPage: (formDef: object, container: HTMLElement) => Promise<void>,
) {
  window.LForms = {
    Util: {
      convertFHIRQuestionnaireToLForms: vi.fn().mockReturnValue({}),
      mergeFHIRDataIntoLForms: vi.fn().mockReturnValue({}),
      addFormToPage: vi.fn(addFormToPage),
      getFormFHIRData: vi.fn().mockReturnValue({}),
    },
  };
}

describe("LhcFormRenderer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("renders the form when addFormToPage settles", async () => {
    mockLForms((_formDef, container) => {
      container.appendChild(document.createElement("wc-lhc-form"));
      return Promise.resolve();
    });
    vi.useRealTimers();

    render(<LhcFormRenderer questionnaire={questionnaire} onSave={vi.fn()} />);

    await waitFor(() =>
      expect(screen.queryByText("Loading form...")).not.toBeInTheDocument(),
    );
    expect(document.querySelector("wc-lhc-form")).toBeInTheDocument();
    expect(screen.getByText("Complete")).toBeInTheDocument();
  });

  describe("long forms", () => {
    const sizes = ["clientHeight", "scrollHeight", "offsetHeight"] as const;
    const originals = new Map<string, PropertyDescriptor | undefined>();

    beforeEach(() => {
      // jsdom has no layout: make the form far taller than its shell.
      const heights = {
        clientHeight: 500,
        scrollHeight: 2000,
        offsetHeight: 40,
      };
      for (const prop of sizes) {
        originals.set(
          prop,
          Object.getOwnPropertyDescriptor(HTMLElement.prototype, prop),
        );
        Object.defineProperty(HTMLElement.prototype, prop, {
          configurable: true,
          get: () => heights[prop],
        });
      }
    });

    afterEach(() => {
      for (const prop of sizes) {
        const original = originals.get(prop);
        if (original)
          Object.defineProperty(HTMLElement.prototype, prop, original);
      }
    });

    it.each([
      ["with its own footer", false],
      ["when the parent supplies the actions (hideFooter)", true],
    ])("scroll within the shell %s", async (_label, hideFooter) => {
      vi.useRealTimers();
      mockLForms((_formDef, container) => {
        container.appendChild(document.createElement("wc-lhc-form"));
        return Promise.resolve();
      });

      render(
        <LhcFormRenderer
          questionnaire={questionnaire}
          onSave={vi.fn()}
          hideFooter={hideFooter}
        />,
      );

      await waitFor(() =>
        expect(
          document.querySelector(".lhc-form-container")?.parentElement,
        ).toHaveClass("overflow-y-auto"),
      );
    });
  });

  it("shows an error instead of spinning forever when the form never becomes ready", async () => {
    mockLForms(() => new Promise(() => {}));

    render(<LhcFormRenderer questionnaire={questionnaire} onSave={vi.fn()} />);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(16000);
    });

    expect(screen.getByText(/did not finish loading/i)).toBeInTheDocument();
    expect(screen.queryByText("Loading form...")).not.toBeInTheDocument();
  });

  describe("recalculateOnLoad", () => {
    const prepopulated = {
      resourceType: "QuestionnaireResponse" as const,
      status: "in-progress" as const,
    };

    async function renderWithPrepopulated(recalculateOnLoad?: boolean) {
      vi.useRealTimers();
      const merged: { hasSavedData?: boolean } = { hasSavedData: true };
      mockLForms((_formDef, container) => {
        container.appendChild(document.createElement("wc-lhc-form"));
        return Promise.resolve();
      });
      vi.mocked(window.LForms.Util.mergeFHIRDataIntoLForms).mockReturnValue(
        merged,
      );
      render(
        <LhcFormRenderer
          questionnaire={questionnaire}
          prepopulated={prepopulated}
          recalculateOnLoad={recalculateOnLoad}
          onSave={vi.fn()}
        />,
      );
      await waitFor(() =>
        expect(window.LForms.Util.addFormToPage).toHaveBeenCalled(),
      );
      return vi.mocked(window.LForms.Util.addFormToPage).mock.calls[0][0] as {
        hasSavedData?: boolean;
      };
    }

    it("clears the saved-data flag on merged data when set", async () => {
      const formDef = await renderWithPrepopulated(true);
      expect(formDef.hasSavedData).toBe(false);
    });

    it("keeps the saved-data flag by default", async () => {
      const formDef = await renderWithPrepopulated();
      expect(formDef.hasSavedData).toBe(true);
    });
  });

  it("warns and disables Complete when calculations never settle", async () => {
    vi.useRealTimers();
    const lfData = {};
    mockLForms((_formDef, container) => {
      const form = Object.assign(document.createElement("wc-lhc-form"), {
        lhcFormData: lfData,
      });
      container.appendChild(form);
      return Promise.resolve();
    });
    const onCalculationIssue = vi.fn();

    render(
      <LhcFormRenderer
        questionnaire={{
          ...questionnaire,
          item: [{ linkId: "a", text: "Value A", type: "integer" }],
        }}
        onSave={vi.fn()}
        onCalculationIssue={onCalculationIssue}
      />,
    );
    await waitFor(() =>
      expect(screen.getByText("Complete")).toBeInTheDocument(),
    );

    // A run for some other form on the page is ignored.
    act(() => {
      window.dispatchEvent(
        new CustomEvent(CALCULATION_STATE_EVENT, {
          detail: { lfData: {}, steady: false, unsettledLinkIds: ["a"] },
        }),
      );
    });
    expect(onCalculationIssue).not.toHaveBeenCalled();

    act(() => {
      window.dispatchEvent(
        new CustomEvent(CALCULATION_STATE_EVENT, {
          detail: { lfData, steady: false, unsettledLinkIds: ["a"] },
        }),
      );
    });
    expect(onCalculationIssue).toHaveBeenCalledWith({
      unsettledLinkIds: ["a"],
    });
    expect(screen.getByRole("alert")).toHaveTextContent('"Value A"');
    expect(screen.getByText("Complete").closest("button")).toBeDisabled();
  });
});
