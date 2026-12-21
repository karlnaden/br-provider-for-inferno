import type { OperationOutcome, Questionnaire } from "fhir/r4";
import { useCallback, useRef, useState } from "react";
import {
  type CalculationIssue,
  MAX_CALCULATION_PASSES,
} from "@/lib/lhc-calculation-guard";
import { useLogQuestionnaireErrors } from "./use-questionnaire";

export type CalculationIssueLogStatus = "idle" | "sending" | "sent" | "failed";

/** Builds the OperationOutcome for calculations that never settle. */
export function buildNonSteadyStateOutcome(
  issue: CalculationIssue,
): OperationOutcome {
  const reason = `never reaches a steady state; calculation was stopped after ${MAX_CALCULATION_PASSES} passes.`;
  if (issue.unsettledLinkIds.length === 0) {
    return {
      resourceType: "OperationOutcome",
      issue: [
        {
          severity: "error",
          code: "processing",
          diagnostics: `A calculatedExpression in the Questionnaire ${reason}`,
        },
      ],
    };
  }
  return {
    resourceType: "OperationOutcome",
    issue: issue.unsettledLinkIds.map((linkId) => ({
      severity: "error",
      code: "processing",
      diagnostics: `The calculatedExpression for item '${linkId}' ${reason}`,
      expression: [`Questionnaire.repeat(item).where(linkId = '${linkId}')`],
    })),
  };
}

/** url|version when the Questionnaire has a version, else url. */
export function questionnaireCanonical(
  questionnaire: Questionnaire | undefined,
): string | undefined {
  if (!questionnaire?.url) return undefined;
  return questionnaire.version
    ? `${questionnaire.url}|${questionnaire.version}`
    : questionnaire.url;
}

/**
 * Tracks the calculation issue a rendered form reports and sends it to the
 * payer with $log-questionnaire-errors, once per distinct issue.
 */
export function useCalculationIssueReporter(
  payerFhirUrl: string,
  questionnaire: Questionnaire | undefined,
) {
  const logErrors = useLogQuestionnaireErrors(payerFhirUrl);
  const [issue, setIssue] = useState<CalculationIssue | null>(null);
  const [logStatus, setLogStatus] = useState<CalculationIssueLogStatus>("idle");
  const reported = useRef(new Set<string>());

  const canonical = questionnaireCanonical(questionnaire);
  const { mutateAsync } = logErrors;

  const onCalculationIssue = useCallback(
    (next: CalculationIssue | null) => {
      setIssue(next);
      if (!next || !payerFhirUrl || !canonical) return;
      const key = `${canonical}#${[...next.unsettledLinkIds].sort().join(",")}`;
      if (reported.current.has(key)) return;
      reported.current.add(key);
      setLogStatus("sending");
      mutateAsync({
        questionnaire: canonical,
        outcome: buildNonSteadyStateOutcome(next),
      })
        .then(() => setLogStatus("sent"))
        .catch((err) => {
          console.warn("[$log-questionnaire-errors] failed:", err);
          // Allow a later occurrence to retry.
          reported.current.delete(key);
          setLogStatus("failed");
        });
    },
    [payerFhirUrl, canonical, mutateAsync],
  );

  return { issue, logStatus, onCalculationIssue };
}
