import type {
  Questionnaire,
  QuestionnaireItem,
  QuestionnaireResponse,
} from "fhir/r4";
import { AlertCircle, Code, Loader2 } from "lucide-react";
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { JsonViewerDialog } from "@/components/json-viewer-dialog";
import { Button } from "@/components/ui/button";
import { usePractitionerRef } from "@/hooks/use-practitioner-ref";
import {
  type AnswerSnapshot,
  applyOriginTracking,
} from "@/lib/information-origin";
import {
  CALCULATION_STATE_EVENT,
  type CalculationIssue,
  type CalculationStateDetail,
} from "@/lib/lhc-calculation-guard";
import { loadLhcForms } from "@/lib/lhc-forms-loader";
import {
  openCandidateLinkIds,
  openLformsItems,
} from "@/lib/questionnaire-candidates";

export interface LhcFormRendererHandle {
  extractQr: (
    status: "in-progress" | "completed",
  ) => QuestionnaireResponse | null;
}

interface LhcFormRendererProps {
  questionnaire: Questionnaire;
  prepopulated?: QuestionnaireResponse;
  originIndex?: Map<string, AnswerSnapshot[]>;
  onSave: (
    response: QuestionnaireResponse,
    status: "in-progress" | "completed",
  ) => void;
  isSaving?: boolean;
  /** When true, the built-in footer buttons are hidden (for adaptive wrapper). */
  hideFooter?: boolean;
  /** When true, renders the form non-editable and hides the footer buttons. */
  readOnly?: boolean;
  /**
   * When false, hides the "Save Draft" button so the only save path is
   * "Complete". Used when editing a terminal (completed/amended) QR, where
   * regressing to in-progress is not a valid FHIR transition.
   */
  allowInProgressSave?: boolean;
  /**
   * When true, `prepopulated` is treated as input to the form rather than a
   * saved draft, so calculatedExpression values are recomputed on load.
   * LHC-Forms otherwise flags merged data as saved (`hasSavedData`) and, on
   * its first calculation pass, keeps any stored value that differs from the
   * calculated one, treating it as a user override. An empty stored answer
   * counts as different, so such items never calculate.
   */
  recalculateOnLoad?: boolean;
  /**
   * Called when the form's calculations stop without reaching a steady
   * state, and with null when a later run settles. The form also shows a
   * warning and disables Complete while an issue is present.
   */
  onCalculationIssue?: (issue: CalculationIssue | null) => void;
  ref?: React.Ref<LhcFormRendererHandle>;
}

/**
 * Renders a FHIR Questionnaire using NLM's LHC-Forms library.
 * Handles lazy script loading, pre-population from a QuestionnaireResponse,
 * and exports the completed response on save.
 */
export function LhcFormRenderer({
  questionnaire,
  prepopulated,
  originIndex,
  onSave,
  isSaving = false,
  hideFooter = false,
  readOnly = false,
  allowInProgressSave = true,
  recalculateOnLoad = false,
  onCalculationIssue,
  ref,
}: LhcFormRendererProps) {
  const shellRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const footerRef = useRef<HTMLDivElement>(null);
  const formReadyRef = useRef(false);
  const pendingInitRef = useRef<Promise<void>>(Promise.resolve());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [shouldPinActions, setShouldPinActions] = useState(false);
  const [viewingResponse, setViewingResponse] =
    useState<QuestionnaireResponse | null>(null);
  const [calculationIssue, setCalculationIssue] =
    useState<CalculationIssue | null>(null);
  const onCalculationIssueRef = useRef(onCalculationIssue);
  onCalculationIssueRef.current = onCalculationIssue;

  // The calculation guard reports on every run of every form on the page;
  // only runs of the form in this container apply.
  useEffect(() => {
    const handleState = (event: Event) => {
      const detail = (event as CustomEvent<CalculationStateDetail>).detail;
      const form = containerRef.current?.querySelector("wc-lhc-form") as
        | (Element & { lhcFormData?: unknown })
        | null;
      if (!form || form.lhcFormData !== detail.lfData) return;
      const issue = detail.steady
        ? null
        : { unsettledLinkIds: detail.unsettledLinkIds };
      setCalculationIssue(issue);
      onCalculationIssueRef.current?.(issue);
    };
    window.addEventListener(CALCULATION_STATE_EVENT, handleState);
    return () =>
      window.removeEventListener(CALCULATION_STATE_EVENT, handleState);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let signalCancel: (() => void) | undefined;
    const cancelPromise = new Promise<"cancelled">((resolve) => {
      signalCancel = () => resolve("cancelled");
    });
    const previousInit = pendingInitRef.current;

    const thisInit = (async () => {
      try {
        await previousInit;
      } catch {
        // a prior init failing shouldn't block this one
      }
      if (cancelled) return;
      setCalculationIssue(null);

      try {
        await loadLhcForms();
        if (cancelled || !containerRef.current) return;

        const { LForms } = window;

        let formDef = LForms.Util.convertFHIRQuestionnaireToLForms(
          questionnaire,
          "R4",
        );
        // Candidate answers are suggestions: string items that list them
        // still take other text.
        openLformsItems(formDef, openCandidateLinkIds(questionnaire));

        if (prepopulated) {
          formDef = LForms.Util.mergeFHIRDataIntoLForms(
            "QuestionnaireResponse",
            prepopulated,
            formDef,
            "R4",
          );
          if (recalculateOnLoad) {
            (formDef as { hasSavedData?: boolean }).hasSavedData = false;
          }
        }

        if (cancelled || !containerRef.current) return;

        // addFormToPage resolves/rejects only via events from wc-lhc-form;
        // if the element dies mid-init the promise never settles. Racing it
        // keeps this init chain from hanging the spinner forever.
        let timeoutId: ReturnType<typeof setTimeout> | undefined;
        const outcome = await Promise.race([
          LForms.Util.addFormToPage(formDef, containerRef.current).then(
            () => "settled" as const,
            (formErr) => {
              console.warn("LHC-Forms onError:", formErr);
              return "settled" as const;
            },
          ),
          cancelPromise,
          new Promise<"timeout">((resolve) => {
            timeoutId = setTimeout(() => resolve("timeout"), 15000);
          }),
        ]).finally(() => clearTimeout(timeoutId));

        if (cancelled || outcome === "cancelled") return;

        if (outcome === "timeout") {
          setError(
            "The questionnaire form did not finish loading. Try reloading the page.",
          );
          setLoading(false);
          return;
        }

        if (!cancelled) {
          const hasForm =
            containerRef.current?.querySelector("wc-lhc-form") !== null;
          if (hasForm) {
            formReadyRef.current = true;
            setLoading(false);
          } else {
            setError("Failed to render questionnaire form");
            setLoading(false);
          }
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to load form");
          setLoading(false);
        }
      }
    })();

    pendingInitRef.current = thisInit;

    return () => {
      cancelled = true;
      signalCancel?.();
      if (containerRef.current) {
        while (containerRef.current.firstChild) {
          containerRef.current.removeChild(containerRef.current.firstChild);
        }
      }
    };
  }, [questionnaire, prepopulated, recalculateOnLoad]);

  const practitionerRef = usePractitionerRef();

  /** Extracts the current QR from LHC-Forms and applies origin tracking. */
  const extractCurrentQr = useCallback(
    (status: "in-progress" | "completed"): QuestionnaireResponse | null => {
      if (!formReadyRef.current || !containerRef.current) return null;

      let qr = window.LForms.Util.getFormFHIRData(
        "QuestionnaireResponse",
        "R4",
        containerRef.current,
      ) as QuestionnaireResponse;

      qr = applyOriginTracking(qr, originIndex ?? new Map(), {
        authorRef: practitionerRef,
      });

      qr.status = status;
      return qr;
    },
    [originIndex, practitionerRef],
  );

  useImperativeHandle(ref, () => ({ extractQr: extractCurrentQr }), [
    extractCurrentQr,
  ]);

  const handleSave = useCallback(
    (status: "in-progress" | "completed") => {
      const qr = extractCurrentQr(status);
      if (qr) onSave(qr, status);
    },
    [extractCurrentQr, onSave],
  );

  const handleViewResponse = useCallback(() => {
    const qr = extractCurrentQr("in-progress");
    if (qr) setViewingResponse(qr);
  }, [extractCurrentQr]);

  useEffect(() => {
    if (loading || error) {
      setShouldPinActions(false);
      return;
    }

    let frameId: number | null = null;

    // With hideFooter there is no footer here: the parent (AdaptiveDtrForm)
    // renders its own actions below, so the form must still scroll within
    // the shell rather than overflow onto them.
    const recalc = () => {
      if (!shellRef.current || !headerRef.current || !containerRef.current) {
        return;
      }

      const shellHeight = shellRef.current.clientHeight;
      const headerHeight = headerRef.current.offsetHeight;
      const footerHeight = footerRef.current?.offsetHeight ?? 0;
      const formHeight = containerRef.current.scrollHeight;

      setShouldPinActions(
        formHeight + headerHeight + footerHeight > shellHeight + 1,
      );
    };

    const scheduleRecalc = () => {
      if (frameId !== null) {
        cancelAnimationFrame(frameId);
      }
      frameId = requestAnimationFrame(recalc);
    };

    scheduleRecalc();

    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(scheduleRecalc)
        : null;

    const shellEl = shellRef.current;
    const headerEl = headerRef.current;
    const containerEl = containerRef.current;
    const footerEl = footerRef.current;

    if (observer && shellEl && headerEl && containerEl) {
      observer.observe(shellEl);
      observer.observe(headerEl);
      observer.observe(containerEl);
      if (footerEl) observer.observe(footerEl);
    }
    window.addEventListener("resize", scheduleRecalc);

    return () => {
      if (frameId !== null) {
        cancelAnimationFrame(frameId);
      }
      observer?.disconnect();
      window.removeEventListener("resize", scheduleRecalc);
    };
  }, [loading, error]);

  return (
    <div ref={shellRef} className="flex h-full min-h-0 flex-col">
      <div ref={headerRef} className="shrink-0 pb-4">
        <h2 className="text-lg font-semibold">
          {questionnaire.title ?? "Questionnaire"}
        </h2>
        {questionnaire.description && (
          <p className="text-sm text-muted-foreground mt-1">
            {questionnaire.description}
          </p>
        )}
        {calculationIssue && (
          <div
            role="alert"
            className="mt-3 flex gap-2 rounded-md border border-destructive/50 bg-destructive/10 p-3 text-sm"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
            <div>
              <p className="font-medium">
                This questionnaire has an error and can't be completed.
              </p>
              <p className="text-muted-foreground">
                {describeUnsettled(questionnaire, calculationIssue)} Automatic
                calculation has stopped.
              </p>
            </div>
          </div>
        )}
      </div>

      <div
        className={shouldPinActions ? "relative min-h-0 flex-1" : "relative"}
      >
        <div
          className={`min-h-0 h-full ${
            loading || error
              ? "overflow-hidden"
              : shouldPinActions
                ? "overflow-y-auto pr-1"
                : ""
          }`}
        >
          <div
            ref={containerRef}
            className={`lhc-form-container pb-8 ${
              loading || error
                ? "pointer-events-none opacity-0"
                : readOnly
                  ? "pointer-events-none opacity-75"
                  : ""
            }`}
            aria-hidden={loading || error ? true : undefined}
          />
        </div>

        {loading && !error && (
          <div className="absolute inset-0 flex items-center justify-center py-12">
            <div className="text-center space-y-3">
              <Loader2 className="mx-auto h-8 w-8 animate-spin text-muted-foreground" />
              <p className="text-sm text-muted-foreground">Loading form...</p>
            </div>
          </div>
        )}

        {error && (
          <div className="absolute inset-0 flex items-center justify-center py-12">
            <div className="max-w-md space-y-4 text-center">
              <AlertCircle className="mx-auto h-12 w-12 text-destructive" />
              <p className="text-sm text-muted-foreground">{error}</p>
            </div>
          </div>
        )}
      </div>

      {!loading && !error && !hideFooter && (
        <div
          ref={footerRef}
          className={`shrink-0 ${
            shouldPinActions
              ? "border-t border-border/60 bg-background/88 pb-[calc(1rem+env(safe-area-inset-bottom,0px))] pt-4 backdrop-blur supports-[backdrop-filter]:bg-background/72"
              : "pt-4"
          }`}
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <Button
              variant="ghost"
              size="sm"
              onClick={handleViewResponse}
              className="w-fit rounded-full border border-border/60 bg-muted/35 px-3 text-muted-foreground hover:border-border hover:bg-muted/60 hover:text-foreground"
            >
              <span className="flex size-6 items-center justify-center rounded-full bg-background/80">
                <Code className="h-3.5 w-3.5" />
              </span>
              View Response
            </Button>

            {!readOnly && (
              <div className="flex gap-2">
                {allowInProgressSave && (
                  <Button
                    variant="outline"
                    onClick={() => handleSave("in-progress")}
                    disabled={isSaving}
                  >
                    Save Draft
                  </Button>
                )}
                <Button
                  onClick={() => handleSave("completed")}
                  disabled={isSaving || calculationIssue !== null}
                >
                  {isSaving ? "Saving..." : "Complete"}
                </Button>
              </div>
            )}
          </div>
        </div>
      )}

      {viewingResponse && (
        <JsonViewerDialog
          data={viewingResponse}
          title="QuestionnaireResponse"
          description="Current in-progress response state"
          onClose={() => setViewingResponse(null)}
        />
      )}
    </div>
  );
}

/** Names the unsettled items by their text where the Questionnaire has it. */
function describeUnsettled(
  questionnaire: Questionnaire,
  issue: CalculationIssue,
): string {
  if (issue.unsettledLinkIds.length === 0) {
    return "Its calculated values never reach a steady state.";
  }
  const texts = new Map<string, string>();
  const walk = (items?: QuestionnaireItem[]) => {
    for (const item of items ?? []) {
      texts.set(item.linkId, item.text ?? item.linkId);
      walk(item.item);
    }
  };
  walk(questionnaire.item);
  const names = issue.unsettledLinkIds.map(
    (linkId) => `"${texts.get(linkId) ?? linkId}"`,
  );
  return `The calculated values of ${names.join(", ")} depend on each other and never reach a steady state.`;
}
