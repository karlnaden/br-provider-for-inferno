package org.hl7.davinci.api;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Map;

import org.hl7.fhir.r4.model.Attachment;
import org.hl7.fhir.r4.model.Bundle;
import org.hl7.fhir.r4.model.CanonicalType;
import org.hl7.fhir.r4.model.Enumerations.PublicationStatus;
import org.hl7.fhir.r4.model.Expression;
import org.hl7.fhir.r4.model.Library;
import org.hl7.fhir.r4.model.Patient;
import org.hl7.fhir.r4.model.Questionnaire;
import org.hl7.fhir.r4.model.Questionnaire.QuestionnaireItemComponent;
import org.hl7.fhir.r4.model.Questionnaire.QuestionnaireItemType;
import org.hl7.fhir.r4.model.QuestionnaireResponse;
import org.hl7.fhir.r4.model.QuestionnaireResponse.QuestionnaireResponseItemComponent;
import org.hl7.fhir.r4.model.StringType;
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
 * Runs the real cqf populate engine on a CQL initialExpression that reads an
 * earlier answer through %resource, as adaptive forms do after
 * $next-question returns payer answers.
 */
class DtrPopulateResourceVariableIT {

    private static final FhirContext CTX = FhirContext.forR4Cached();
    private static final String LIBRARY_URL = "http://example.org/Library/ResourceTest";
    private static final String CQL = """
        library ResourceTest version '1.0.0'

        using FHIR version '4.0.1'

        include FHIRHelpers version '4.0.1' called FHIRHelpers

        context Patient

        define function EarlierAnswer(qr FHIR.QuestionnaireResponse):
          'answer:' & (qr.item.where(linkId = 'G').item.where(linkId = 'G.1')[0].answer[0].value as FHIR.string).value
        """;

    private static Library library() {
        Library library = new Library();
        library.setId("ResourceTest");
        library.setUrl(LIBRARY_URL);
        library.setName("ResourceTest");
        library.setVersion("1.0.0");
        library.setStatus(PublicationStatus.ACTIVE);
        library.addContent(new Attachment().setContentType("text/cql").setData(CQL.getBytes(StandardCharsets.UTF_8)));
        return library;
    }

    private static Questionnaire questionnaire() {
        Questionnaire questionnaire = new Questionnaire();
        questionnaire.setId("resource-test");
        questionnaire.setUrl("http://example.org/Questionnaire/resource-test");
        questionnaire.setStatus(PublicationStatus.DRAFT);
        questionnaire.addExtension("http://hl7.org/fhir/StructureDefinition/cqf-library", new CanonicalType(LIBRARY_URL));
        QuestionnaireItemComponent group = questionnaire.addItem().setLinkId("G").setType(QuestionnaireItemType.GROUP);
        group.addItem().setLinkId("G.1").setType(QuestionnaireItemType.STRING);
        group.addItem().setLinkId("G.2").setType(QuestionnaireItemType.STRING)
            .addExtension("http://hl7.org/fhir/uv/sdc/StructureDefinition/sdc-questionnaire-initialExpression",
                new Expression().setLanguage("text/cql").setExpression("\"ResourceTest\".EarlierAnswer(%resource)"));
        return questionnaire;
    }

    private static QuestionnaireResponse answeredResponse() {
        QuestionnaireResponse response = new QuestionnaireResponse();
        response.setStatus(QuestionnaireResponse.QuestionnaireResponseStatus.INPROGRESS);
        response.addItem().setLinkId("G").addItem().setLinkId("G.1").addAnswer().setValue(new StringType("payer"));
        return response;
    }

    private static QuestionnaireResponse populate(QuestionnaireResponse questionnaireResponse) {
        Questionnaire questionnaire = questionnaire();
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
            new LibraryEngine(proxied, evaluationSettings), Map.of(), questionnaireResponse);
        CrSettings settings = new CrSettings().withEvaluationSettings(evaluationSettings);
        return (QuestionnaireResponse) new QuestionnaireProcessor(data, settings).populate(request);
    }

    private static String g2Answer(QuestionnaireResponse qr) {
        QuestionnaireResponseItemComponent g2 = qr.getItem().get(0).getItem().stream()
            .filter(item -> "G.2".equals(item.getLinkId()))
            .findFirst()
            .orElseThrow();
        return g2.hasAnswer() ? g2.getAnswerFirstRep().getValue().primitiveValue() : null;
    }

    @Test
    void bindsProvidedQuestionnaireResponseAsResource() {
        assertEquals("answer:payer", g2Answer(populate(answeredResponse())));
    }

    @Test
    void bindsEngineQuestionnaireResponseAsResourceWhenNoneProvided() {
        assertEquals("answer:", g2Answer(populate(null)));
    }
}
