package org.hl7.davinci.api;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.hl7.fhir.instance.model.api.IBase;
import org.hl7.fhir.r4.model.CodeableConcept;
import org.hl7.fhir.r4.model.Condition;
import org.hl7.fhir.r4.model.Organization;
import org.hl7.fhir.r4.model.Parameters;
import org.hl7.fhir.r4.model.Patient;
import org.hl7.fhir.r4.model.Practitioner;
import org.hl7.fhir.r4.model.Parameters.ParametersParameterComponent;
import org.hl7.fhir.r4.model.Questionnaire;
import org.hl7.fhir.r4.model.Questionnaire.QuestionnaireItemComponent;
import org.hl7.fhir.r4.model.Questionnaire.QuestionnaireItemType;
import org.hl7.fhir.r4.model.Reference;
import org.hl7.fhir.r4.model.Resource;
import org.hl7.fhir.r4.model.StringType;
import org.hl7.fhir.r4.model.Type;
import org.opencds.cqf.fhir.cr.common.ExpressionProcessor;
import org.opencds.cqf.fhir.utility.CqfExpression;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Evaluates SDC {@code candidateExpression}s, which cqf-fhir's populate does
 * not. Per SDC, a candidateExpression yields a starter set of answers the user
 * may choose from; it never fills in an answer itself, and the user remains
 * free to enter other values.
 *
 * <p>Runs with the same request (libraries, launch contexts, %resource, CQL
 * parameters) as the populate it follows, so candidate expressions see what
 * initialExpressions see. Each item with the extension is evaluated once,
 * with %qitem bound to it. Candidates on group items (which SDC uses to
 * create one group instance per selection) and on items inside groups that
 * repeat by itemPopulationContext are not supported.
 */
public class DtrCandidateEvaluator {

    public static final String CANDIDATE_EXPRESSION_URL =
        "http://hl7.org/fhir/uv/sdc/StructureDefinition/sdc-questionnaire-candidateExpression";

    private static final Logger logger = LoggerFactory.getLogger(DtrCandidateEvaluator.class);

    private final ExpressionProcessor expressionProcessor = new ExpressionProcessor();

    /** Candidate values per linkId (in item order), and the errors met along the way. */
    public record Result(Map<String, List<Type>> candidates, List<String> errors) {

        public boolean isEmpty() {
            return candidates.isEmpty() && errors.isEmpty();
        }

        /**
         * One {@code candidates} parameter per item: a {@code linkId} part
         * and one {@code value} part per candidate.
         */
        public void addTo(Parameters parameters) {
            candidates.forEach((linkId, values) -> {
                ParametersParameterComponent param = parameters.addParameter().setName("candidates");
                param.addPart().setName("linkId").setValue(new StringType(linkId));
                values.forEach(value -> param.addPart().setName("value").setValue(value));
            });
        }
    }

    public Result evaluate(DtrPopulateRequest request, Questionnaire questionnaire) {
        Map<String, List<Type>> candidates = new LinkedHashMap<>();
        List<String> errors = new ArrayList<>();
        walk(request, questionnaire.getItem(), candidates, errors);
        return new Result(candidates, errors);
    }

    private void walk(DtrPopulateRequest request, List<QuestionnaireItemComponent> items,
            Map<String, List<Type>> candidates, List<String> errors) {
        for (QuestionnaireItemComponent item : items) {
            if (item.getType() != QuestionnaireItemType.GROUP && item.hasExtension(CANDIDATE_EXPRESSION_URL)) {
                evaluateItem(request, item, candidates, errors);
            }
            walk(request, item.getItem(), candidates, errors);
        }
    }

    private void evaluateItem(DtrPopulateRequest request, QuestionnaireItemComponent item,
            Map<String, List<Type>> candidates, List<String> errors) {
        String linkId = item.getLinkId();
        try {
            CqfExpression expression =
                expressionProcessor.getCqfExpression(request, item.getExtension(), CANDIDATE_EXPRESSION_URL);
            if (expression == null) {
                return;
            }
            Map<String, Object> rawParameters = request.getRawParameters();
            rawParameters.put("%qitem", item);
            List<IBase> results =
                expressionProcessor.getExpressionResultForItem(request, expression, linkId, null, rawParameters);
            List<Type> values = toAnswerValues(results);
            // SDC populate: "If the candidateExpression ... resolve[s] to an empty set, do not display them."
            if (!values.isEmpty()) {
                candidates.put(linkId, values);
            }
        } catch (Exception e) {
            String message = "Encountered error evaluating candidate expression for item %s: %s"
                .formatted(linkId, e.getMessage());
            logger.warn(message);
            errors.add(message);
        }
    }

    /**
     * Converts expression results into answer value types. A resource becomes
     * a Reference to it (SDC: a selected candidate for a Reference question
     * is populated with a reference to that resource); a CodeableConcept
     * contributes its codings, since R4 choice answers are Codings.
     */
    static List<Type> toAnswerValues(List<IBase> results) {
        List<Type> values = new ArrayList<>();
        if (results == null) {
            return values;
        }
        for (IBase result : results) {
            if (result instanceof Resource resource && resource.hasIdElement()) {
                values.add(new Reference(resource.getIdElement().toUnqualifiedVersionless())
                    .setDisplay(displayOf(resource)));
            } else if (result instanceof CodeableConcept concept) {
                values.addAll(concept.getCoding());
            } else if (result instanceof Type type && !type.isEmpty()) {
                values.add(type);
            }
        }
        return values;
    }

    private static String displayOf(Resource resource) {
        if (resource instanceof Patient p && p.hasName()) {
            return p.getNameFirstRep().getNameAsSingleString();
        }
        if (resource instanceof Practitioner p && p.hasName()) {
            return p.getNameFirstRep().getNameAsSingleString();
        }
        if (resource instanceof Organization o && o.hasName()) {
            return o.getName();
        }
        if (resource instanceof Condition c && c.hasCode()) {
            return c.getCode().hasText() ? c.getCode().getText() : c.getCode().getCodingFirstRep().getDisplay();
        }
        return null;
    }
}
