import {
  type QueryClient,
  type UseQueryOptions,
  useQueries,
} from "@tanstack/react-query";
import type { Questionnaire, Resource, ValueSet } from "fhir/r4";
import { useMemo } from "react";
import { fhirProxyUrl } from "@/lib/api";
import { extractFhirError } from "@/lib/fhir-types";
import { loggedFetch } from "@/lib/logged-fetch";
import {
  asExpansionFor,
  type ExpansionRequest,
  expansionFromResponse,
  pendingExpansions,
} from "@/lib/valueset-expansion";

/**
 * Calls ValueSet/$expand on the payer's FHIR endpoint. A request with a
 * canonical goes by `url` (GET). One without, or one the payer cannot expand
 * by url, posts the shipped definition as the `valueSet` parameter.
 */
export async function expandValueSet(
  payerFhirUrl: string,
  request: ExpansionRequest,
): Promise<ValueSet> {
  const target = `${payerFhirUrl}/ValueSet/$expand`;
  const meta = { payerUrl: payerFhirUrl, operationName: "$expand" };
  let response: Response | null = null;

  if (request.url) {
    const params = new URLSearchParams({ url: request.url });
    if (request.version) params.set("valueSetVersion", request.version);
    response = await loggedFetch(
      fhirProxyUrl(`${target}?${params}`, { payer: true, op: "dtr" }),
      { method: "GET", headers: { Accept: "application/fhir+json" } },
      meta,
    );
  }
  if ((!response || !response.ok) && request.valueSet) {
    const { expansion: _none, ...definition } = request.valueSet;
    response = await loggedFetch(
      fhirProxyUrl(target, { payer: true, op: "dtr" }),
      {
        method: "POST",
        headers: { "Content-Type": "application/fhir+json" },
        body: JSON.stringify({
          resourceType: "Parameters",
          parameter: [{ name: "valueSet", resource: definition }],
        }),
      },
      meta,
    );
  }
  if (!response) {
    throw new Error(`Nothing to expand for ${request.ref}`);
  }

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(
      extractFhirError(data) ??
        `$expand of ${request.ref} failed: ${response.status}`,
    );
  }
  const expanded = expansionFromResponse(data);
  if (!expanded) {
    throw new Error(`$expand of ${request.ref} returned no expansion`);
  }
  return asExpansionFor(request, expanded);
}

/**
 * One query per ValueSet, so an expansion fetched for one round or form is
 * reused by every later one that references it.
 */
function expansionQuery(
  payerFhirUrl: string,
  request: ExpansionRequest,
): UseQueryOptions<ValueSet> {
  return {
    queryKey: [
      "payer",
      "valueset-expand",
      payerFhirUrl,
      request.ref,
      request.version ?? "",
      // A "#id" reference is only unique within its Questionnaire.
      request.ref.startsWith("#") ? (request.valueSet?.url ?? "") : "",
    ],
    queryFn: () => expandValueSet(payerFhirUrl, request),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  };
}

export interface ValueSetExpansions {
  /** Expanded ValueSets, keyed to the references they answer. */
  valueSets: ValueSet[];
  /** True while any expansion is still being fetched. */
  isLoading: boolean;
  /** References the payer could not expand. */
  failed: string[];
}

/**
 * Expands, through the payer, every answerValueSet in `questionnaire` that
 * `shared` and `local` ValueSets cannot already answer. Pass the results to
 * inlineValueSets as local resources.
 */
export function useValueSetExpansions(
  payerFhirUrl: string,
  questionnaire: Questionnaire | null | undefined,
  shared: ValueSet[],
  local: Resource[],
): ValueSetExpansions {
  const requests = useMemo(
    () =>
      questionnaire && payerFhirUrl
        ? pendingExpansions(questionnaire, shared, local)
        : [],
    [payerFhirUrl, questionnaire, shared, local],
  );
  const results = useQueries({
    queries: requests.map((r) => expansionQuery(payerFhirUrl, r)),
  });

  // useQueries returns a new array every render. Key the derived value on
  // what changed so consumers can memoize on it without re-rendering forms.
  const stateKey = results
    .map((r) => `${r.status}:${r.dataUpdatedAt}`)
    .join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: stateKey tracks results
  return useMemo(
    () => ({
      valueSets: results.flatMap((r) => (r.data ? [r.data] : [])),
      isLoading: results.some((r) => r.isPending),
      failed: requests.filter((_, i) => results[i]?.isError).map((r) => r.ref),
    }),
    [requests, stateKey],
  );
}

/**
 * Imperative form of {@link useValueSetExpansions}, sharing its cache: the
 * adaptive loop expands a $next-question revision before aligning populated
 * answers to it. Failed expansions are left out.
 */
export async function fetchValueSetExpansions(
  queryClient: QueryClient,
  payerFhirUrl: string,
  questionnaire: Questionnaire,
  shared: ValueSet[],
  local: Resource[],
): Promise<ValueSet[]> {
  const settled = await Promise.allSettled(
    pendingExpansions(questionnaire, shared, local).map((r) =>
      queryClient.fetchQuery(expansionQuery(payerFhirUrl, r)),
    ),
  );
  return settled.flatMap((s) => {
    if (s.status === "fulfilled") return [s.value];
    console.warn("[$expand]", s.reason);
    return [];
  });
}
