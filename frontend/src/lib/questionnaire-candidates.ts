import type {
  ParametersParameter,
  Questionnaire,
  QuestionnaireItem,
  QuestionnaireItemAnswerOption,
} from "fhir/r4";

/**
 * SDC candidateExpression support. LHC-Forms ignores the extension, so the
 * provider's populate endpoint evaluates it and returns the values, and the
 * form shows them as answer options.
 *
 * SDC calls candidates "a starter set, not exhaustive": the user stays free
 * to enter or look up other values. So candidates are put at the top of a
 * choice item's existing options rather than replacing them, and string
 * items that get candidates keep accepting free text.
 */

export const CANDIDATE_EXPRESSION_URL =
  "http://hl7.org/fhir/uv/sdc/StructureDefinition/sdc-questionnaire-candidateExpression";

/** Candidate answers per item linkId, each shaped as an answerOption. */
export type CandidateMap = ReadonlyMap<string, QuestionnaireItemAnswerOption[]>;

export const NO_CANDIDATES: CandidateMap = new Map();

/**
 * Reads the `candidates` parameters of a populate response: each has a
 * `linkId` part and one `value[x]` part per candidate.
 */
export function parseCandidates(
  parameters: ParametersParameter[] | undefined,
): CandidateMap {
  const candidates = new Map<string, QuestionnaireItemAnswerOption[]>();
  for (const param of parameters ?? []) {
    if (param.name !== "candidates") continue;
    const linkId = param.part?.find((p) => p.name === "linkId")?.valueString;
    if (!linkId) continue;
    const options = (param.part ?? [])
      .filter((p) => p.name === "value")
      .map(toAnswerOption)
      .filter((o): o is QuestionnaireItemAnswerOption => o !== null);
    if (options.length > 0) candidates.set(linkId, options);
  }
  return candidates;
}

function toAnswerOption(
  part: ParametersParameter,
): QuestionnaireItemAnswerOption | null {
  if (part.valueCoding) return { valueCoding: part.valueCoding };
  if (part.valueString !== undefined) return { valueString: part.valueString };
  if (part.valueInteger !== undefined)
    return { valueInteger: part.valueInteger };
  if (part.valueDate !== undefined) return { valueDate: part.valueDate };
  if (part.valueTime !== undefined) return { valueTime: part.valueTime };
  if (part.valueReference) return { valueReference: part.valueReference };
  return null;
}

function optionKey(option: QuestionnaireItemAnswerOption): string | null {
  if (option.valueCoding) {
    const { system, code, display } = option.valueCoding;
    return code ? `coding|${system ?? ""}|${code}` : `display|${display}`;
  }
  if (option.valueString !== undefined) return `string|${option.valueString}`;
  return null;
}

/**
 * Candidates first, in the order the expression returned them, then the
 * item's other options. A candidate already among the options keeps that
 * option (its display and other settings).
 */
function withCandidatesFirst(
  existing: QuestionnaireItemAnswerOption[],
  candidates: QuestionnaireItemAnswerOption[],
): QuestionnaireItemAnswerOption[] {
  const byKey = new Map<string, QuestionnaireItemAnswerOption>();
  for (const option of existing) {
    const key = optionKey(option);
    if (key && !byKey.has(key)) byKey.set(key, option);
  }
  const used = new Set<QuestionnaireItemAnswerOption>();
  const seen = new Set<string>();
  const result: QuestionnaireItemAnswerOption[] = [];
  for (const candidate of candidates) {
    const key = optionKey(candidate);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const match = byKey.get(key);
    if (match) used.add(match);
    result.push(match ?? candidate);
  }
  return [...result, ...existing.filter((o) => !used.has(o))];
}

function applyToItem(
  item: QuestionnaireItem,
  candidates: QuestionnaireItemAnswerOption[],
): QuestionnaireItem {
  // An answerValueSet nothing expanded can't also carry answerOption
  // (que-4), and replacing it would drop the allowed set.
  if (item.answerValueSet) return item;
  let usable: QuestionnaireItemAnswerOption[];
  switch (item.type) {
    case "choice":
      usable = candidates.filter((c) => c.valueCoding);
      break;
    case "open-choice":
      usable = candidates.filter(
        (c) => c.valueCoding || c.valueString !== undefined,
      );
      break;
    case "string":
      usable = candidates.filter((c) => c.valueString !== undefined);
      break;
    default:
      // integer, date, time and reference candidates have no rendering
      // here yet that keeps other values enterable.
      return item;
  }
  if (usable.length === 0) return item;
  return {
    ...item,
    answerOption: withCandidatesFirst(item.answerOption ?? [], usable),
  };
}

/**
 * The Questionnaire with each item's candidates added to its answer
 * options. Returns the same object when no candidate applies.
 */
export function applyCandidates(
  questionnaire: Questionnaire,
  candidates: CandidateMap,
): Questionnaire {
  if (candidates.size === 0) return questionnaire;
  let changed = false;
  const walk = (items: QuestionnaireItem[] | undefined) =>
    items?.map((item) => {
      const options = candidates.get(item.linkId);
      let next = options ? applyToItem(item, options) : item;
      const children = walk(next.item);
      if (children?.some((c, i) => c !== next.item?.[i])) {
        next = { ...next, item: children };
      }
      if (next !== item) changed = true;
      return next;
    });
  const items = walk(questionnaire.item);
  return changed ? { ...questionnaire, item: items } : questionnaire;
}

/**
 * linkIds of string items whose answer options come from a
 * candidateExpression. In R4 a string item with answerOption is limited to
 * those options; LHC-Forms only allows other text when the item's
 * answerConstraint is optionsOrString, which its R4 import never sets for
 * string items, so the renderer sets it on these. Its R4 export drops the
 * typed text of such items; lhc-open-string-export.ts restores it.
 */
export function openCandidateLinkIds(questionnaire: Questionnaire): string[] {
  const linkIds: string[] = [];
  const walk = (items: QuestionnaireItem[] | undefined) => {
    for (const item of items ?? []) {
      if (
        item.type === "string" &&
        item.answerOption?.length &&
        item.extension?.some((e) => e.url === CANDIDATE_EXPRESSION_URL)
      ) {
        linkIds.push(item.linkId);
      }
      walk(item.item);
    }
  };
  walk(questionnaire.item);
  return linkIds;
}

interface LformsItem {
  linkId?: string;
  answerConstraint?: string;
  items?: LformsItem[];
}

/** Sets answerConstraint optionsOrString on the named LHC-Forms items. */
export function openLformsItems(
  formDef: { items?: LformsItem[] },
  linkIds: string[],
): void {
  if (linkIds.length === 0) return;
  const wanted = new Set(linkIds);
  const walk = (items: LformsItem[] | undefined) => {
    for (const item of items ?? []) {
      if (item.linkId && wanted.has(item.linkId)) {
        item.answerConstraint = "optionsOrString";
      }
      walk(item.items);
    }
  };
  walk(formDef.items);
}
