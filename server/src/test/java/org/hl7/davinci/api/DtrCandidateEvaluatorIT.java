package org.hl7.davinci.api;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertInstanceOf;
import static org.junit.jupiter.api.Assertions.assertSame;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import org.hl7.fhir.r4.model.Attachment;
import org.hl7.fhir.r4.model.Bundle;
import org.hl7.fhir.r4.model.CanonicalType;
import org.hl7.fhir.r4.model.Coding;
import org.hl7.fhir.r4.model.Enumerations.PublicationStatus;
import org.hl7.fhir.r4.model.Expression;
import org.hl7.fhir.r4.model.Library;
import org.hl7.fhir.r4.model.Parameters;
import org.hl7.fhir.r4.model.Patient;
import org.hl7.fhir.r4.model.Questionnaire;
import org.hl7.fhir.r4.model.Questionnaire.QuestionnaireItemComponent;
import org.hl7.fhir.r4.model.Questionnaire.QuestionnaireItemType;
import org.hl7.fhir.r4.model.QuestionnaireResponse;
import org.hl7.fhir.r4.model.Reference;
import org.hl7.fhir.r4.model.Resource;
import org.hl7.fhir.r4.model.Type;
import org.junit.jupiter.api.Test;
import org.opencds.cqf.fhir.cql.EvaluationSettings;
import org.opencds.cqf.fhir.cql.LibraryEngine;
import org.opencds.cqf.fhir.cr.CrSettings;
import org.opencds.cqf.fhir.cr.questionnaire.QuestionnaireProcessor;
import org.opencds.cqf.fhir.utility.repository.InMemoryFhirRepository;
import org.opencds.cqf.fhir.utility.repository.Repositories;

import ca.uhn.fhir.context.FhirContext;
import ca.uhn.fhir.repository.IRepository;

/**
 * Runs candidateExpressions through the real cqf engine after a populate, as
 * {@link DtrPopulateController} does.
 */
class DtrCandidateEvaluatorIT {

    private static final FhirContext CTX = FhirContext.forR4Cached();
    private static final String LIBRARY_URL = "http://example.org/Library/CandidateTest";
    private static final String CQL = """
        library CandidateTest version '1.0.0'

        using FHIR version '4.0.1'

        include FHIRHelpers version '4.0.1' called FHIRHelpers

        context Patient

        define "Name Options":
          { 'alpha', 'beta' }

        define "Nothing":
          List<String>{}

        define "Broken":
          singleton from { 1, 2 }
        """;

    private static Library library() {
        Library library = new Library();
        library.setId("CandidateTest");
        library.setUrl(LIBRARY_URL);
        library.setName("CandidateTest");
        library.setVersion("1.0.0");
        library.setStatus(PublicationStatus.ACTIVE);
        library.addContent(new Attachment().setContentType("text/cql").setData(CQL.getBytes(StandardCharsets.UTF_8)));
        return library;
    }

    private static void candidate(QuestionnaireItemComponent item, String language, String expression) {
        item.addExtension(DtrCandidateEvaluator.CANDIDATE_EXPRESSION_URL,
            new Expression().setLanguage(language).setExpression(expression));
    }

    private static Questionnaire questionnaire() {
        Questionnaire questionnaire = new Questionnaire();
        questionnaire.setId("candidate-test");
        questionnaire.setUrl("http://example.org/Questionnaire/candidate-test");
        questionnaire.setStatus(PublicationStatus.DRAFT);
        questionnaire.addExtension("http://hl7.org/fhir/StructureDefinition/cqf-library", new CanonicalType(LIBRARY_URL));
        QuestionnaireItemComponent group = questionnaire.addItem().setLinkId("G").setType(QuestionnaireItemType.GROUP);
        candidate(group.addItem().setLinkId("cql").setType(QuestionnaireItemType.STRING),
            "text/cql", "\"CandidateTest\".\"Name Options\"");
        candidate(group.addItem().setLinkId("empty").setType(QuestionnaireItemType.STRING),
            "text/cql", "\"CandidateTest\".\"Nothing\"");
        candidate(group.addItem().setLinkId("broken").setType(QuestionnaireItemType.STRING),
            "text/cql", "\"CandidateTest\".\"Broken\"");
        QuestionnaireItemComponent choice = questionnaire.addItem().setLinkId("fhirpath")
            .setType(QuestionnaireItemType.CHOICE);
        choice.addCode().setSystem("http://example.org").setCode("x");
        choice.addCode().setSystem("http://example.org").setCode("y");
        candidate(choice, "text/fhirpath", "%qitem.code");
        questionnaire.addItem().setLinkId("plain").setType(QuestionnaireItemType.STRING);
        return questionnaire;
    }

    private static DtrCandidateEvaluator.Result evaluate(Questionnaire questionnaire) {
        Bundle packageBundle = new Bundle().setType(Bundle.BundleType.COLLECTION);
        packageBundle.addEntry().setResource(questionnaire);
        packageBundle.addEntry().setResource(library());
        InMemoryFhirRepository content = new InMemoryFhirRepository(CTX, packageBundle);
        InMemoryFhirRepository data = new InMemoryFhirRepository(CTX);
        Patient patient = new Patient();
        patient.setId("Patient/pat1");
        data.update(patient);
        EvaluationSettings evaluationSettings = EvaluationSettings.getDefault();
        IRepository proxied = Repositories.proxy(data, true, null, content, content);
        DtrPopulateRequest request = new DtrPopulateRequest(questionnaire, "Patient/pat1", new ArrayList<>(),
            new LibraryEngine(proxied, evaluationSettings), Map.of(), null);
        CrSettings settings = new CrSettings().withEvaluationSettings(evaluationSettings);
        new QuestionnaireProcessor(data, settings).populate(request);
        return new DtrCandidateEvaluator().evaluate(request, questionnaire);
    }

    private static List<String> strings(List<Type> values) {
        return values.stream().map(Type::primitiveValue).toList();
    }

    @Test
    void evaluatesCqlAndFhirPathCandidates() {
        DtrCandidateEvaluator.Result result = evaluate(questionnaire());
        assertEquals(List.of("alpha", "beta"), strings(result.candidates().get("cql")));
        List<Type> codings = result.candidates().get("fhirpath");
        assertEquals(List.of("x", "y"), codings.stream().map(c -> ((Coding) c).getCode()).toList());
    }

    @Test
    void omitsEmptyResultsAndItemsWithoutTheExtension() {
        DtrCandidateEvaluator.Result result = evaluate(questionnaire());
        assertFalse(result.candidates().containsKey("empty"));
        assertFalse(result.candidates().containsKey("plain"));
    }

    @Test
    void reportsAFailingExpressionWithoutDroppingTheOthers() {
        DtrCandidateEvaluator.Result result = evaluate(questionnaire());
        assertFalse(result.candidates().containsKey("broken"));
        assertEquals(1, result.errors().size());
        assertTrue(result.errors().get(0).contains("broken"));
        assertTrue(result.candidates().containsKey("cql"));
    }

    @Test
    void responseIsTheBareQrWithoutCandidates() {
        QuestionnaireResponse qr = new QuestionnaireResponse();
        DtrCandidateEvaluator.Result none = new DtrCandidateEvaluator.Result(Map.of(), List.of());
        assertSame(qr, DtrPopulateController.toResponse(qr, none));
    }

    @Test
    void responseCarriesCandidatesPerItem() {
        QuestionnaireResponse qr = new QuestionnaireResponse();
        Resource out = DtrPopulateController.toResponse(qr, evaluate(questionnaire()));
        Parameters parameters = assertInstanceOf(Parameters.class, out);
        assertSame(qr, parameters.getParameter("response").getResource());
        List<Parameters.ParametersParameterComponent> candidates = parameters.getParameter().stream()
            .filter(p -> "candidates".equals(p.getName()))
            .toList();
        assertEquals(2, candidates.size());
        assertEquals("cql", candidates.get(0).getPart().get(0).getValue().primitiveValue());
        assertEquals(List.of("alpha", "beta"), candidates.get(0).getPart().stream()
            .filter(p -> "value".equals(p.getName()))
            .map(p -> p.getValue().primitiveValue())
            .toList());
        assertTrue(parameters.getParameter("issues") != null);
    }

    @Test
    void resourceResultsBecomeReferences() {
        Patient patient = new Patient();
        patient.setId("Patient/pat1/_history/2");
        patient.addName().setFamily("Smith").addGiven("Jo");
        List<Type> values = DtrCandidateEvaluator.toAnswerValues(List.of(patient));
        Reference reference = assertInstanceOf(Reference.class, values.get(0));
        assertEquals("Patient/pat1", reference.getReference());
        assertEquals("Jo Smith", reference.getDisplay());
    }
}
