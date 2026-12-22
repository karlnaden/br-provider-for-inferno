import type {
  Parameters,
  Questionnaire,
  QuestionnaireItem,
  Resource,
  ValueSet,
} from "fhir/r4";

/**
 * An answerValueSet that has no usable expansion yet. Payers need not ship
 * large expansions in a $questionnaire-package; the client calls the payer's
 * ValueSet/$expand for them instead.
 */
export interface ExpansionRequest {
  /** The answerValueSet reference without its version: "#id" or a canonical. */
  ref: string;
  /** Canonical to request by (`url` parameter), when there is one. */
  url?: string;
  /** Business version to request (`valueSetVersion` parameter). */
  version?: string;
  /** The definition the payer shipped, posted when it has no canonical. */
  valueSet?: ValueSet;
}

function hasExpansion(vs: ValueSet | undefined): boolean {
  return Boolean(vs?.expansion?.contains?.length);
}

/**
 * The answerValueSet references in a Questionnaire that the available
 * ValueSets cannot answer with an expansion. `shared` ValueSets (the package
 * bundle) match by url; `local` resources (contained alongside the
 * Questionnaire) match by "#id" or url, as in inlineValueSets. Items that
 * already carry answerOptions are skipped. A "#id" reference with no matching
 * resource has nothing to expand and is skipped too.
 */
export function pendingExpansions(
  questionnaire: Questionnaire,
  shared: ValueSet[],
  local: Resource[],
): ExpansionRequest[] {
  const byUrl = new Map<string, ValueSet>();
  const byId = new Map<string, ValueSet>();
  const remember = (map: Map<string, ValueSet>, key: string, vs: ValueSet) => {
    if (!hasExpansion(map.get(key))) map.set(key, vs);
  };
  for (const vs of shared) if (vs.url) remember(byUrl, vs.url, vs);
  for (const resource of [...(questionnaire.contained ?? []), ...local]) {
    if (resource.resourceType !== "ValueSet") continue;
    const vs = resource as ValueSet;
    if (vs.id) remember(byId, vs.id, vs);
    if (vs.url) remember(byUrl, vs.url, vs);
  }

  const requests = new Map<string, ExpansionRequest>();
  const walk = (items?: QuestionnaireItem[]) => {
    for (const item of items ?? []) {
      walk(item.item);
      if (!item.answerValueSet || item.answerOption?.length) continue;
      const [ref, version] = item.answerValueSet.split("|");
      if (!ref || requests.has(ref)) continue;
      const contained = ref.startsWith("#");
      const vs = contained ? byId.get(ref.slice(1)) : byUrl.get(ref);
      if (hasExpansion(vs)) continue;
      if (contained && !vs) continue;
      requests.set(ref, {
        ref,
        url: contained ? vs?.url : ref,
        version: version || vs?.version,
        valueSet: vs,
      });
    }
  };
  walk(questionnaire.item);
  return [...requests.values()];
}

/**
 * The ValueSet in a $expand response: the resource itself, or the `return`
 * parameter of a Parameters wrapper. Null when it holds no expansion.
 */
export function expansionFromResponse(data: unknown): ValueSet | null {
  const resource = data as Resource | null;
  let vs: ValueSet | undefined;
  if (resource?.resourceType === "ValueSet") {
    vs = resource as ValueSet;
  } else if (resource?.resourceType === "Parameters") {
    vs = (resource as Parameters).parameter?.find(
      (p) => p.resource?.resourceType === "ValueSet",
    )?.resource as ValueSet | undefined;
  }
  return vs?.expansion ? vs : null;
}

/**
 * Keys an expanded ValueSet to the reference it answers, so inlineValueSets
 * matches it: by id for a "#id" reference, by url otherwise.
 */
export function asExpansionFor(
  request: ExpansionRequest,
  expanded: ValueSet,
): ValueSet {
  return request.ref.startsWith("#")
    ? { ...expanded, id: request.ref.slice(1) }
    : { ...expanded, url: request.ref };
}
