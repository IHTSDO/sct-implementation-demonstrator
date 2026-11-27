import { Injectable } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { FhirService } from './fhir.service';
import { FLAT_PATIENT_RESOURCE_CATALOG } from './patient-resource-catalog';
import type {
  AllergyIntolerance,
  BodyStructure,
  Condition,
  DeathRecord,
  Encounter,
  EpisodeOfCare,
  FhirObservation,
  Immunization,
  LaboratoryOrderGroup,
  MedicationStatement,
  Patient,
  Provenance,
  Procedure,
  QuestionnaireResponse,
  MedicationRequest,
  ServiceRequest,
} from '../model';
import {
  AiAssistedEntryTransactionPayload,
  AiAssistedEntryTransactionResult,
  PatientClinicalRecordData,
  PatientClinicalPackagePayload,
  PatientClinicalPackageResult,
  PatientConditionPackageResult,
  PatientPage,
  PatientStorageBackend
} from './patient-storage.types';

@Injectable({
  providedIn: 'root'
})
export class PatientFhirStorageService implements PatientStorageBackend {
  private readonly patientPageSize = 20;
  private static readonly BUNDLE_PATIENT_REFERENCE_EXTENSION_URL = 'http://snomed.org/fhir/StructureDefinition/patient-reference';
  private static readonly DEATH_CERTIFICATE_IDENTIFIER_SYSTEM = 'http://example.org/fhir/identifiers/death-certificate-document';
  private static readonly BUNDLE_PATIENT_TAG_SYSTEM = 'http://snomed.org/fhir/tags/patient';

  constructor(private fhirService: FhirService) {}

  async listPatientsPage(url?: string): Promise<PatientPage> {
    const bundle = url
      ? await firstValueFrom(this.fhirService.searchByUrl(url))
      : await firstValueFrom(this.fhirService.search('Patient', {
        _count: this.patientPageSize,
        _sort: '-_lastUpdated'
      }));

    return {
      patients: this.extractBundleResources<Patient>(bundle, 'Patient'),
      nextUrl: this.getBundleLink(bundle, 'next'),
      previousUrl: this.getBundleLink(bundle, 'previous'),
      total: typeof bundle?.total === 'number' ? bundle.total : null,
    };
  }

  async searchPatients(term: string): Promise<PatientPage> {
    const normalizedTerm = term.trim();
    if (!normalizedTerm) {
      return this.listPatientsPage();
    }

    const searchParams = {
      'name:contains': normalizedTerm,
      _count: this.patientPageSize,
      _sort: '-_lastUpdated'
    };

    let bundle: any;

    try {
      bundle = await firstValueFrom(this.fhirService.search('Patient', searchParams));
    } catch {
      bundle = await firstValueFrom(this.fhirService.search('Patient', {
        name: normalizedTerm,
        _count: this.patientPageSize,
        _sort: '-_lastUpdated'
      }));
    }

    let patients = this.extractBundleResources<Patient>(bundle, 'Patient');

    if (patients.length === 0 && !normalizedTerm.includes(' ')) {
      const identifierBundle = await firstValueFrom(this.fhirService.search('Patient', {
        identifier: normalizedTerm,
        _count: this.patientPageSize,
        _sort: '-_lastUpdated'
      }));
      patients = this.extractBundleResources<Patient>(identifierBundle, 'Patient');
      bundle = identifierBundle;
    }

    return {
      patients,
      nextUrl: this.getBundleLink(bundle, 'next'),
      previousUrl: this.getBundleLink(bundle, 'previous'),
      total: typeof bundle?.total === 'number' ? bundle.total : patients.length
    };
  }

  async readPatient(patientId: string): Promise<Patient | null> {
    try {
      return await firstValueFrom(this.fhirService.read('Patient', patientId));
    } catch {
      return null;
    }
  }

  async createPatient(patient: Patient): Promise<Patient> {
    return await firstValueFrom(this.fhirService.create('Patient', this.preparePatientForFhirCreate(patient)));
  }

  async savePatientWithConditions(patient: Patient, conditions: Condition[]): Promise<PatientConditionPackageResult> {
    const patientFullUrl = this.createTransactionFullUrl('patient');
    const patientDisplay = this.getPatientDisplayName(patient);

    const bundle = {
      resourceType: 'Bundle',
      type: 'transaction',
      entry: [
        this.createTransactionEntry(
          this.preparePatientForFhirCreate(patient),
          'Patient',
          patientFullUrl
        ),
        ...conditions.map((condition) =>
          this.createTransactionEntry(
            this.removeTemporaryId(
              this.prepareConditionForFhir({
                ...condition,
                subject: {
                  ...condition.subject,
                  reference: patientFullUrl,
                  display: condition.subject?.display || patientDisplay
                }
              }),
              'condition-'
            ),
            'Condition',
            this.createTransactionFullUrl('condition')
          )
        )
      ]
    };

    const responseBundle = await firstValueFrom(this.fhirService.executeTransaction(bundle));
    const responseEntries = Array.isArray(responseBundle?.entry) ? responseBundle.entry : [];
    const resources = await Promise.all(responseEntries.map((entry: any) => this.resolveTransactionResponseResource(entry)));

    const savedPatient = resources.find((resource: any) => resource?.resourceType === 'Patient') as Patient | undefined;
    const savedConditions = resources
      .filter((resource: any) => resource?.resourceType === 'Condition');

    if (!savedPatient) {
      throw new Error('FHIR transaction did not return the created patient resource.');
    }

    return {
      patient: savedPatient,
      conditions: savedConditions
    };
  }

  async savePatientClinicalPackage(
    patient: Patient,
    payload: PatientClinicalPackagePayload
  ): Promise<PatientClinicalPackageResult> {
    const patientFullUrl = this.createTransactionFullUrl('patient');
    const patientDisplay = this.getPatientDisplayName(patient);
    const resourceReferenceMap = new Map<string, string>();
    if (patient.id) {
      resourceReferenceMap.set(`Patient/${patient.id}`, patientFullUrl);
    }

    const conditionEntries = payload.conditions.map((condition) => {
      const fullUrl = this.createTransactionFullUrl('condition');
      if (condition.id) {
        resourceReferenceMap.set(`Condition/${condition.id}`, fullUrl);
      }
      return this.createTransactionEntry(
        this.removeTemporaryId(
          this.prepareConditionForFhir({
            ...condition,
            subject: {
              ...condition.subject,
              reference: patientFullUrl,
              display: condition.subject?.display || patientDisplay
            }
          }),
          'condition-'
        ),
        'Condition',
        fullUrl
      );
    });

    const procedureEntries = payload.procedures.map((procedure) => {
      const fullUrl = this.createTransactionFullUrl('procedure');
      if (procedure.id) {
        resourceReferenceMap.set(`Procedure/${procedure.id}`, fullUrl);
      }
      return this.createTransactionEntry(
        this.removeTemporaryId(
          this.prepareProcedureForFhir({
            ...procedure,
            subject: {
              ...procedure.subject,
              reference: patientFullUrl,
              display: procedure.subject?.display || patientDisplay
            }
          }),
          'procedure-'
        ),
        'Procedure',
        fullUrl
      );
    });

    const medicationEntries = payload.medications.map((medication) => {
      const fullUrl = this.createTransactionFullUrl('medication');
      if (medication.id) {
        resourceReferenceMap.set(`MedicationStatement/${medication.id}`, fullUrl);
      }
      return this.createTransactionEntry(
        this.removeTemporaryId(
          this.prepareMedicationForFhir({
            ...medication,
            subject: {
              ...medication.subject,
              reference: patientFullUrl,
              display: medication.subject?.display || patientDisplay
            }
          }),
          'medication-'
        ),
        'MedicationStatement',
        fullUrl
      );
    });

    const immunizationEntries = payload.immunizations.map((immunization) => {
      const fullUrl = this.createTransactionFullUrl('immunization');
      if (immunization.id) {
        resourceReferenceMap.set(`Immunization/${immunization.id}`, fullUrl);
      }
      return this.createTransactionEntry(
        this.removeTemporaryId({
          ...immunization,
          patient: {
            ...immunization.patient,
            reference: patientFullUrl,
            display: immunization.patient?.display || patientDisplay
          }
        }, 'immunization-'),
        'Immunization',
        fullUrl
      );
    });

    const allergyEntries = payload.allergies.map((allergy) => {
      const fullUrl = this.createTransactionFullUrl('allergy');
      if (allergy.id) {
        resourceReferenceMap.set(`AllergyIntolerance/${allergy.id}`, fullUrl);
      }
      return this.createTransactionEntry(
        this.removeTemporaryId(
          {
            ...allergy,
            patient: {
              ...allergy.patient,
              reference: patientFullUrl,
              display: allergy.patient?.display || patientDisplay
            }
          },
          'allergy-'
        ),
        'AllergyIntolerance',
        fullUrl
      );
    });

    const bundle = {
      resourceType: 'Bundle',
      type: 'transaction',
      entry: [
        this.createTransactionEntry(
          this.preparePatientForFhirCreate(patient),
          'Patient',
          patientFullUrl
        ),
        ...conditionEntries,
        ...procedureEntries,
        ...medicationEntries,
        ...immunizationEntries,
        ...allergyEntries,
        ...(payload.provenance || []).map((provenance) =>
          this.createTransactionEntry(
            this.prepareProvenanceForTransaction(provenance, patientFullUrl, resourceReferenceMap),
            'Provenance',
            this.createTransactionFullUrl('provenance')
          )
        )
      ]
    };

    const responseBundle = await firstValueFrom(this.fhirService.executeTransaction(bundle));
    const responseEntries = Array.isArray(responseBundle?.entry) ? responseBundle.entry : [];
    const resources = await Promise.all(responseEntries.map((entry: any) => this.resolveTransactionResponseResource(entry)));

    const savedPatient = resources.find((resource: any) => resource?.resourceType === 'Patient') as Patient | undefined;
    if (!savedPatient) {
      throw new Error('FHIR transaction did not return the created patient resource.');
    }

    return {
      patient: savedPatient,
      conditions: resources
        .filter((resource: any) => resource?.resourceType === 'Condition'),
      procedures: resources
        .filter((resource: any) => resource?.resourceType === 'Procedure'),
      medications: resources
        .filter((resource: any) => resource?.resourceType === 'MedicationStatement'),
      immunizations: resources
        .filter((resource: any) => resource?.resourceType === 'Immunization'),
      allergies: resources
        .filter((resource: any) => resource?.resourceType === 'AllergyIntolerance'),
      provenance: resources
        .filter((resource: any) => resource?.resourceType === 'Provenance')
    };
  }

  async updatePatient(patient: Patient): Promise<Patient> {
    return await firstValueFrom(this.fhirService.update('Patient', patient.id, patient));
  }

  async deletePatient(patientId: string): Promise<void> {
    await firstValueFrom(this.fhirService.delete('Patient', patientId));
  }

  async deleteAllPatients(patients: Patient[]): Promise<void> {
    await Promise.all(patients.map((patient) => this.deletePatient(patient.id)));
  }

  async getConditions(patientId: string): Promise<Condition[]> {
    return this.fetchPatientResources<Condition>('Condition', { subject: this.getPatientReference(patientId), _count: '200' });
  }
  async createCondition(patientId: string, condition: Condition): Promise<Condition> {
    return await firstValueFrom(this.fhirService.create('Condition', this.prepareConditionForFhir(condition)));
  }
  async updateCondition(patientId: string, conditionId: string, condition: Condition): Promise<Condition> {
    return await firstValueFrom(this.fhirService.update('Condition', conditionId, this.prepareConditionForFhir(condition)));
  }
  async deleteCondition(patientId: string, conditionId: string): Promise<void> { await firstValueFrom(this.fhirService.delete('Condition', conditionId)); }

  async getBodyStructures(patientId: string): Promise<BodyStructure[]> { return this.fetchPatientResources('BodyStructure', { patient: this.getPatientReference(patientId), _count: '200' }); }
  async createBodyStructure(patientId: string, bodyStructure: BodyStructure): Promise<BodyStructure> { return await firstValueFrom(this.fhirService.create('BodyStructure', bodyStructure)); }
  async updateBodyStructure(patientId: string, bodyStructureId: string, bodyStructure: BodyStructure): Promise<BodyStructure> { return await firstValueFrom(this.fhirService.update('BodyStructure', bodyStructureId, bodyStructure)); }
  async deleteBodyStructure(patientId: string, bodyStructureId: string): Promise<void> { await firstValueFrom(this.fhirService.delete('BodyStructure', bodyStructureId)); }

  async getProcedures(patientId: string): Promise<Procedure[]> {
    return this.fetchPatientResources<Procedure>('Procedure', { subject: this.getPatientReference(patientId), _count: '200' });
  }
  async createProcedure(patientId: string, procedure: Procedure): Promise<Procedure> {
    return await firstValueFrom(this.fhirService.create('Procedure', this.prepareProcedureForFhir(procedure)));
  }
  async updateProcedure(patientId: string, procedureId: string, procedure: Procedure): Promise<Procedure> {
    return await firstValueFrom(this.fhirService.update('Procedure', procedureId, this.prepareProcedureForFhir(procedure)));
  }
  async deleteProcedure(patientId: string, procedureId: string): Promise<void> { await firstValueFrom(this.fhirService.delete('Procedure', procedureId)); }

  async getMedications(patientId: string): Promise<MedicationStatement[]> {
    return this.fetchPatientResources<MedicationStatement>('MedicationStatement', { subject: this.getPatientReference(patientId), _count: '200' });
  }
  async createMedication(patientId: string, medication: MedicationStatement): Promise<MedicationStatement> {
    return await firstValueFrom(this.fhirService.create('MedicationStatement', this.prepareMedicationForFhir(medication)));
  }
  async updateMedication(patientId: string, medicationId: string, medication: MedicationStatement): Promise<MedicationStatement> {
    return await firstValueFrom(this.fhirService.update('MedicationStatement', medicationId, this.prepareMedicationForFhir(medication)));
  }
  async deleteMedication(patientId: string, medicationId: string): Promise<void> { await firstValueFrom(this.fhirService.delete('MedicationStatement', medicationId)); }

  async getImmunizations(patientId: string): Promise<Immunization[]> {
    return this.fetchPatientResources<Immunization>('Immunization', { patient: patientId, _count: '200' });
  }
  async createImmunization(patientId: string, immunization: Immunization): Promise<Immunization> {
    return await firstValueFrom(this.fhirService.create('Immunization', immunization));
  }
  async updateImmunization(patientId: string, immunizationId: string, immunization: Immunization): Promise<Immunization> {
    return await firstValueFrom(this.fhirService.update('Immunization', immunizationId, immunization));
  }
  async deleteImmunization(patientId: string, immunizationId: string): Promise<void> { await firstValueFrom(this.fhirService.delete('Immunization', immunizationId)); }

  async getServiceRequests(patientId: string): Promise<ServiceRequest[]> { return this.fetchPatientResources('ServiceRequest', { subject: this.getPatientReference(patientId), _count: '200' }); }
  async createServiceRequest(patientId: string, serviceRequest: ServiceRequest): Promise<ServiceRequest> { return await firstValueFrom(this.fhirService.create('ServiceRequest', serviceRequest)); }
  async updateServiceRequest(patientId: string, requestId: string, serviceRequest: ServiceRequest): Promise<ServiceRequest> { return await firstValueFrom(this.fhirService.update('ServiceRequest', requestId, serviceRequest)); }
  async deleteServiceRequest(patientId: string, requestId: string): Promise<void> { await firstValueFrom(this.fhirService.delete('ServiceRequest', requestId)); }

  async getMedicationRequests(patientId: string): Promise<MedicationRequest[]> { return this.fetchPatientResources('MedicationRequest', { subject: this.getPatientReference(patientId), _count: '200' }); }
  async createMedicationRequest(patientId: string, medicationRequest: MedicationRequest): Promise<MedicationRequest> { return await firstValueFrom(this.fhirService.create('MedicationRequest', medicationRequest)); }
  async updateMedicationRequest(patientId: string, requestId: string, medicationRequest: MedicationRequest): Promise<MedicationRequest> { return await firstValueFrom(this.fhirService.update('MedicationRequest', requestId, medicationRequest)); }
  async deleteMedicationRequest(patientId: string, requestId: string): Promise<void> { await firstValueFrom(this.fhirService.delete('MedicationRequest', requestId)); }

  async getLabOrders(patientId: string, prefetchedBundles?: any[]): Promise<LaboratoryOrderGroup[]> {
    const bundles = prefetchedBundles ?? await this.fetchPatientBundles(patientId, 'document');
    return bundles.filter((bundle: any) => !this.isDeathCertificateBundle(bundle)).map((bundle: any) => ({
      id: bundle.id,
      patientId,
      patientDisplay: this.getPatientDisplay(bundle, patientId),
      createdAt: bundle.timestamp || new Date().toISOString(),
      serviceRequests: (bundle.entry || [])
        .map((entry: any) => entry?.resource)
        .filter((resource: any) => resource?.resourceType === 'ServiceRequest'),
      fhirBundle: bundle,
      fhirBundleStr: JSON.stringify(bundle, null, 2)
    }));
  }

  async createLabOrder(patientId: string, labOrder: LaboratoryOrderGroup): Promise<LaboratoryOrderGroup> {
    const bundleToSave = this.withBundlePatientReference(labOrder.fhirBundle, patientId);
    const savedBundle = await firstValueFrom(this.fhirService.create('Bundle', bundleToSave));
    return {
      ...labOrder,
      id: savedBundle.id || labOrder.id,
      fhirBundle: savedBundle,
      fhirBundleStr: JSON.stringify(savedBundle, null, 2)
    };
  }

  async deleteLabOrder(patientId: string, labOrderId: string): Promise<void> {
    await firstValueFrom(this.fhirService.delete('Bundle', labOrderId));
  }

  async getObservations(patientId: string): Promise<FhirObservation[]> { return this.fetchPatientResources('Observation', { subject: this.getPatientReference(patientId), _count: '200' }); }
  async createObservation(patientId: string, observation: FhirObservation): Promise<FhirObservation> { return await firstValueFrom(this.fhirService.create('Observation', observation)); }
  async updateObservation(patientId: string, observationId: string, observation: FhirObservation): Promise<FhirObservation> { return await firstValueFrom(this.fhirService.update('Observation', observationId, observation)); }
  async deleteObservation(patientId: string, observationId: string): Promise<void> { await firstValueFrom(this.fhirService.delete('Observation', observationId)); }

  async getAllergies(patientId: string): Promise<AllergyIntolerance[]> { return this.fetchPatientResources('AllergyIntolerance', { patient: patientId, _count: '200' }); }
  async createAllergy(patientId: string, allergy: AllergyIntolerance): Promise<AllergyIntolerance> { return await firstValueFrom(this.fhirService.create('AllergyIntolerance', allergy)); }
  async updateAllergy(patientId: string, allergyId: string, allergy: AllergyIntolerance): Promise<AllergyIntolerance> { return await firstValueFrom(this.fhirService.update('AllergyIntolerance', allergyId, allergy)); }
  async deleteAllergy(patientId: string, allergyId: string): Promise<void> { await firstValueFrom(this.fhirService.delete('AllergyIntolerance', allergyId)); }

  async getQuestionnaireResponses(patientId: string): Promise<QuestionnaireResponse[]> { return this.fetchPatientResources('QuestionnaireResponse', { subject: this.getPatientReference(patientId), _count: '200' }); }
  async createQuestionnaireResponse(patientId: string, response: QuestionnaireResponse): Promise<QuestionnaireResponse> { return await firstValueFrom(this.fhirService.create('QuestionnaireResponse', response)); }
  async updateQuestionnaireResponse(patientId: string, responseId: string, response: QuestionnaireResponse): Promise<QuestionnaireResponse> { return await firstValueFrom(this.fhirService.update('QuestionnaireResponse', responseId, response)); }
  async deleteQuestionnaireResponse(patientId: string, responseId: string): Promise<void> { await firstValueFrom(this.fhirService.delete('QuestionnaireResponse', responseId)); }

  async getDeathRecord(patientId: string): Promise<DeathRecord | null> {
    return this.fetchDeathRecordBundle(patientId);
  }

  async saveDeathRecord(patientId: string, record: DeathRecord): Promise<DeathRecord> {
    const bundleToSave = this.withBundlePatientReference(record, patientId);
    if (bundleToSave.id) {
      return await firstValueFrom(this.fhirService.update('Bundle', bundleToSave.id, bundleToSave));
    }
    return await firstValueFrom(this.fhirService.create('Bundle', bundleToSave));
  }

  async deleteDeathRecord(patientId: string): Promise<void> {
    const deathRecord = await this.getDeathRecord(patientId);
    if (!deathRecord?.id) {
      return;
    }
    await firstValueFrom(this.fhirService.delete('Bundle', deathRecord.id));
  }

  async getEncounters(patientId: string): Promise<Encounter[]> {
    const encounters = await this.fetchPatientResources<Encounter>('Encounter', { subject: this.getPatientReference(patientId), _count: '200' });
    return encounters.map((encounter) => this.hydrateEncounterFreeText(encounter));
  }
  async createEncounter(patientId: string, encounter: Encounter): Promise<Encounter> {
    const savedEncounter = await firstValueFrom(this.fhirService.create('Encounter', this.prepareEncounterForFhir(encounter)));
    return this.hydrateEncounterFreeText(savedEncounter);
  }
  async updateEncounter(patientId: string, encounterId: string, encounter: Encounter): Promise<Encounter> {
    const savedEncounter = await firstValueFrom(this.fhirService.update('Encounter', encounterId, this.prepareEncounterForFhir(encounter)));
    return this.hydrateEncounterFreeText(savedEncounter);
  }
  async deleteEncounter(patientId: string, encounterId: string): Promise<void> { await firstValueFrom(this.fhirService.delete('Encounter', encounterId)); }

  async getEpisodesOfCare(patientId: string): Promise<EpisodeOfCare[]> { return this.fetchPatientResources('EpisodeOfCare', { patient: this.getPatientReference(patientId), _count: '200' }); }
  async createEpisodeOfCare(patientId: string, episodeOfCare: EpisodeOfCare): Promise<EpisodeOfCare> { return await firstValueFrom(this.fhirService.create('EpisodeOfCare', episodeOfCare)); }
  async updateEpisodeOfCare(patientId: string, episodeOfCareId: string, episodeOfCare: EpisodeOfCare): Promise<EpisodeOfCare> { return await firstValueFrom(this.fhirService.update('EpisodeOfCare', episodeOfCareId, episodeOfCare)); }

  async getProvenance(patientId: string): Promise<Provenance[]> {
    return await this.fetchPatientResources<Provenance>('Provenance', {
      target: this.getPatientReference(patientId),
      _count: '200'
    });
  }
  async createProvenance(patientId: string, provenance: Provenance): Promise<Provenance> {
    return await firstValueFrom(this.fhirService.create('Provenance', this.prepareProvenanceForFhir(provenance, patientId)));
  }
  async deleteProvenance(patientId: string, provenanceId: string): Promise<void> { await firstValueFrom(this.fhirService.delete('Provenance', provenanceId)); }

  async getClinicalRecordData(patientId: string): Promise<PatientClinicalRecordData> {
    const everythingBundle = await this.fetchPatientEverythingBundle(patientId);
    const resources = this.extractBundleResources<any>(everythingBundle);

    const conditions = resources
      .filter((resource: any) => resource?.resourceType === 'Condition') as Condition[];
    const bodyStructures = resources.filter((resource: any) => resource?.resourceType === 'BodyStructure') as BodyStructure[];
    const procedures = resources
      .filter((resource: any) => resource?.resourceType === 'Procedure') as Procedure[];
    const medications = resources
      .filter((resource: any) => resource?.resourceType === 'MedicationStatement') as MedicationStatement[];
    const immunizations = resources
      .filter((resource: any) => resource?.resourceType === 'Immunization') as Immunization[];
    const serviceRequests = resources.filter((resource: any) => resource?.resourceType === 'ServiceRequest') as ServiceRequest[];
    const observations = resources.filter((resource: any) => resource?.resourceType === 'Observation') as FhirObservation[];
    const allergies = resources.filter((resource: any) => resource?.resourceType === 'AllergyIntolerance') as AllergyIntolerance[];
    const questionnaireResponses = resources.filter((resource: any) => resource?.resourceType === 'QuestionnaireResponse') as QuestionnaireResponse[];
    const encounters = resources
      .filter((resource: any) => resource?.resourceType === 'Encounter')
      .map((encounter: any) => this.hydrateEncounterFreeText(encounter)) as Encounter[];

    const [documentBundles, provenance, deathRecord] = await Promise.all([
      this.fetchPatientBundles(patientId, 'document'),
      this.getProvenance(patientId),
      this.fetchDeathRecordBundle(patientId)
    ]);
    const labOrders = await this.getLabOrders(patientId, documentBundles);

    return {
      conditions,
      bodyStructures,
      procedures,
      medications,
      immunizations,
      serviceRequests,
      labOrders,
      observations,
      allergies,
      questionnaireResponses,
      encounters,
      provenance,
      deathRecord
    };
  }

  async saveAiAssistedEntryTransaction(
    patientId: string,
    payload: AiAssistedEntryTransactionPayload
  ): Promise<AiAssistedEntryTransactionResult> {
    const encounterFullUrl = payload.encounter ? this.createTransactionFullUrl('encounter') : null;
    const conditionReferenceMap = new Map<string, string>();
    const resourceReferenceMap = new Map<string, string>();
    if (payload.encounter?.id && encounterFullUrl) {
      resourceReferenceMap.set(`Encounter/${payload.encounter.id}`, encounterFullUrl);
    }
    const conditionEntries = payload.conditions.map((condition) => {
      const fullUrl = this.createTransactionFullUrl('condition');
      if (condition.id) {
        conditionReferenceMap.set(`Condition/${condition.id}`, fullUrl);
        resourceReferenceMap.set(`Condition/${condition.id}`, fullUrl);
      }

      return this.createTransactionEntry(
        this.prepareConditionForTransaction(condition, encounterFullUrl),
        'Condition',
        fullUrl
      );
    });

    const bundle = {
      resourceType: 'Bundle',
      type: 'transaction',
      entry: [
        ...(payload.encounter ? [this.createTransactionEntry(
          this.prepareEncounterForTransaction(payload.encounter, conditionReferenceMap),
          'Encounter',
          encounterFullUrl || undefined
        )] : []),
        ...conditionEntries,
        ...payload.procedures.map((procedure) => {
          const fullUrl = this.createTransactionFullUrl('procedure');
          if (procedure.id) {
            resourceReferenceMap.set(`Procedure/${procedure.id}`, fullUrl);
          }
          return this.createTransactionEntry(
            this.prepareProcedureForTransaction(procedure, encounterFullUrl),
            'Procedure',
            fullUrl
          );
        }),
        ...payload.medications.map((medication) => {
          const fullUrl = this.createTransactionFullUrl('medication');
          if (medication.id) {
            resourceReferenceMap.set(`MedicationStatement/${medication.id}`, fullUrl);
          }
          return this.createTransactionEntry(
            this.removeTemporaryId(this.prepareMedicationForFhir(medication), 'medication-'),
            'MedicationStatement',
            fullUrl
          );
        }),
        ...payload.immunizations.map((immunization) => {
          const fullUrl = this.createTransactionFullUrl('immunization');
          if (immunization.id) {
            resourceReferenceMap.set(`Immunization/${immunization.id}`, fullUrl);
          }
          return this.createTransactionEntry(
            this.removeTemporaryId(immunization, 'immunization-'),
            'Immunization',
            fullUrl
          );
        }),
        ...payload.allergies.map((allergy) => {
          const fullUrl = this.createTransactionFullUrl('allergy');
          if (allergy.id) {
            resourceReferenceMap.set(`AllergyIntolerance/${allergy.id}`, fullUrl);
          }
          return this.createTransactionEntry(
            this.removeTemporaryId(allergy, 'allergy-'),
            'AllergyIntolerance',
            fullUrl
          );
        }),
        ...(payload.provenance || []).map((provenance) =>
          this.createTransactionEntry(
            this.prepareProvenanceForTransaction(provenance, this.getPatientReference(patientId), resourceReferenceMap),
            'Provenance',
            this.createTransactionFullUrl('provenance')
          )
        )
      ]
    };

    const responseBundle = await firstValueFrom(this.fhirService.executeTransaction(bundle));
    const responseEntries = Array.isArray(responseBundle?.entry) ? responseBundle.entry : [];

    const resources = await Promise.all(responseEntries.map((entry: any) => this.resolveTransactionResponseResource(entry)));
    const encounterResource = resources.find((resource: any) => resource?.resourceType === 'Encounter') || null;
    const encounter = encounterResource ? this.hydrateEncounterFreeText(encounterResource) : null;
    const conditions = resources
      .filter((resource: any) => resource?.resourceType === 'Condition');
    const procedures = resources
      .filter((resource: any) => resource?.resourceType === 'Procedure');
    const medications = resources
      .filter((resource: any) => resource?.resourceType === 'MedicationStatement');
    const immunizations = resources
      .filter((resource: any) => resource?.resourceType === 'Immunization');
    const allergies = resources
      .filter((resource: any) => resource?.resourceType === 'AllergyIntolerance');
    const provenance = resources
      .filter((resource: any) => resource?.resourceType === 'Provenance');

    return {
      encounter,
      conditions,
      procedures,
      medications,
      immunizations,
      allergies,
      provenance
    };
  }

  async clearAllPatientEvents(patientId: string): Promise<void> {
    const flatResourceCollections = await Promise.all(
      FLAT_PATIENT_RESOURCE_CATALOG.map(async (entry) => {
        const getter = (this as any)[entry.fhirStorageGetter];
        const resources = typeof getter === 'function' ? await getter.call(this, patientId) : [];
        return { entry, resources };
      })
    );
    const [labOrders, deathRecord] = await Promise.all([
      this.getLabOrders(patientId),
      this.getDeathRecord(patientId),
    ]);

    const transactionEntries = [
      ...flatResourceCollections.flatMap(({ entry, resources }) =>
        resources.map((item: any) => this.createDeleteTransactionEntry(entry.resourceType, item.id))
      ),
      ...labOrders.map((item) => this.createDeleteTransactionEntry('Bundle', item.id)),
      ...(deathRecord?.id ? [this.createDeleteTransactionEntry('Bundle', deathRecord.id)] : []),
    ];

    if (transactionEntries.length === 0) {
      return;
    }

    await firstValueFrom(this.fhirService.executeTransaction({
      resourceType: 'Bundle',
      type: 'transaction',
      entry: transactionEntries
    }));
  }

  getPatientPageSize(): number {
    return this.patientPageSize;
  }

  private getPatientReference(patientId: string): string {
    return `Patient/${patientId}`;
  }

  private async fetchPatientResources<T>(resourceType: string, params: Record<string, string>): Promise<T[]> {
    const bundle = await firstValueFrom(this.fhirService.search(resourceType, params));
    return this.extractBundleResources<T>(bundle, resourceType);
  }

  private async fetchPatientEverythingBundle(patientId: string): Promise<any> {
    const initialBundle = await firstValueFrom(this.fhirService.patientEverything(patientId, {
      _count: 200
    }));

    return await this.collectPagedBundle(initialBundle);
  }

  private async collectPagedBundle(initialBundle: any, maxPages: number = 10): Promise<any> {
    const combinedEntries = Array.isArray(initialBundle?.entry) ? [...initialBundle.entry] : [];
    let currentBundle = initialBundle;
    let pageCount = 1;

    while (pageCount < maxPages) {
      const nextUrl = this.getBundleLink(currentBundle, 'next');
      if (!nextUrl) {
        break;
      }

      currentBundle = await firstValueFrom(this.fhirService.searchByUrl(nextUrl));
      if (Array.isArray(currentBundle?.entry)) {
        combinedEntries.push(...currentBundle.entry);
      }
      pageCount += 1;
    }

    return {
      ...initialBundle,
      entry: combinedEntries
    };
  }

  private async fetchPatientBundles(patientId: string, bundleType?: string): Promise<any[]> {
    const patientRef = this.getPatientReference(patientId);
    const initialBundle = await firstValueFrom(this.fhirService.search('Bundle', {
      type: bundleType,
      _tag: `${PatientFhirStorageService.BUNDLE_PATIENT_TAG_SYSTEM}|${patientRef}`,
      _count: 200
    }));

    const combinedBundle = await this.collectPagedBundle(initialBundle);
    const bundles = this.extractBundleResources<any>(combinedBundle, 'Bundle');
    return bundles.filter((bundle) => this.bundleBelongsToPatient(bundle, patientRef));
  }

  private isDeathCertificateBundle(bundle: any): boolean {
    return bundle?.identifier?.system === PatientFhirStorageService.DEATH_CERTIFICATE_IDENTIFIER_SYSTEM;
  }

  private async fetchDeathRecordBundle(patientId: string): Promise<DeathRecord | null> {
    const patientRef = this.getPatientReference(patientId);
    const result = await firstValueFrom(this.fhirService.search('Bundle', {
      _tag: `${PatientFhirStorageService.BUNDLE_PATIENT_TAG_SYSTEM}|${patientRef}`,
      identifier: `${PatientFhirStorageService.DEATH_CERTIFICATE_IDENTIFIER_SYSTEM}|`,
      _count: 5
    }));
    const bundles = this.extractBundleResources<any>(result, 'Bundle');
    return (bundles.find(bundle =>
      this.isDeathCertificateBundle(bundle) && this.bundleBelongsToPatient(bundle, patientRef)
    ) as DeathRecord) ?? null;
  }

  private bundleBelongsToPatient(bundle: any, patientRef: string): boolean {
    const extension = (bundle.extension || []).find(
      (ext: any) => ext.url === PatientFhirStorageService.BUNDLE_PATIENT_REFERENCE_EXTENSION_URL
    );
    if (extension?.valueReference?.reference === patientRef) {
      return true;
    }
    return this.getBundlePatientReference(bundle) === patientRef;
  }

  private extractBundleResources<T>(bundle: any, resourceType?: string): T[] {
    const entries = Array.isArray(bundle?.entry) ? bundle.entry : [];
    return entries
      .map((entry: any) => entry?.resource)
      .filter((resource: any) => resource && (!resourceType || resource.resourceType === resourceType));
  }

  private getBundleLink(bundle: any, relation: 'next' | 'previous'): string | null {
    return bundle?.link?.find((link: any) => link.relation === relation)?.url || null;
  }

  private getBundlePatientReference(resource: any): string | null {
    const composition = (resource?.entry || [])
      .map((entry: any) => entry?.resource)
      .find((entryResource: any) => entryResource?.resourceType === 'Composition');

    return composition?.subject?.reference || null;
  }

  private createTransactionFullUrl(prefix: string): string {
    return `urn:uuid:${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
  }

  private createTransactionEntry(resource: any, resourceType: string, fullUrl?: string): any {
    return {
      ...(fullUrl ? { fullUrl } : {}),
      resource,
      request: {
        method: 'POST',
        url: resourceType
      }
    };
  }

  private createDeleteTransactionEntry(resourceType: string, id: string): any {
    return {
      request: {
        method: 'DELETE',
        url: `${resourceType}/${id}`
      }
    };
  }

  private prepareEncounterForTransaction(
    encounter: Encounter,
    conditionReferenceMap: Map<string, string>
  ): Encounter {
    const encounterWithoutId = this.prepareEncounterForFhir(this.removeTemporaryId(encounter, 'encounter-'));
    const diagnosis = Array.isArray(encounterWithoutId.diagnosis)
      ? encounterWithoutId.diagnosis.map((diagnosisItem: any) => {
          const reference = diagnosisItem?.condition?.reference;
          const mappedReference = reference ? conditionReferenceMap.get(reference) : null;

          if (!mappedReference) {
            return diagnosisItem;
          }

          return {
            ...diagnosisItem,
            condition: {
              ...diagnosisItem.condition,
              reference: mappedReference
            }
          };
        })
      : encounterWithoutId.diagnosis;

    return {
      ...encounterWithoutId,
      diagnosis
    };
  }

  private prepareConditionForTransaction(condition: Condition, encounterFullUrl: string | null): Condition {
    const preparedCondition = this.prepareConditionForFhir(condition);
    const conditionWithoutId = this.removeTemporaryId(preparedCondition, 'condition-');

    if (!encounterFullUrl || !conditionWithoutId.encounter?.reference) {
      return conditionWithoutId;
    }

    return {
      ...conditionWithoutId,
      encounter: {
        ...conditionWithoutId.encounter,
        reference: encounterFullUrl
      }
    };
  }

  private prepareProvenanceForTransaction(
    provenance: Provenance,
    patientReference: string,
    targetReferenceMap: Map<string, string>
  ): Provenance {
    const preparedProvenance = this.prepareProvenanceForFhir(provenance, patientReference);
    const provenanceWithoutId = this.removeTemporaryId(preparedProvenance, 'provenance-');

    return {
      ...provenanceWithoutId,
      patient: {
        ...provenanceWithoutId.patient,
        reference: patientReference
      },
      target: (provenanceWithoutId.target || []).map((target) => ({
        ...target,
        reference: targetReferenceMap.get(target.reference) || (target.reference === provenanceWithoutId.patient?.reference
          ? patientReference
          : target.reference)
      })),
      entity: (provenanceWithoutId.entity || []).map((entity) => ({
        ...entity,
        what: {
          ...entity.what,
          reference: entity.what.reference ? (targetReferenceMap.get(entity.what.reference) || entity.what.reference) : entity.what.reference
        }
      }))
    };
  }

  private prepareEncounterForFhir(encounter: Encounter): Encounter {
    const encounterAny = encounter as any;
    const freeText = this.extractEncounterFreeText(encounterAny);
    const preparedEncounter: any = {
      ...encounterAny
    };

    delete preparedEncounter.linkedProcedures;
    delete preparedEncounter.note;

    if (freeText) {
      preparedEncounter.text = {
        status: 'generated',
        div: this.buildEncounterNarrative(freeText)
      };
    }

    return preparedEncounter as Encounter;
  }

  private hydrateEncounterFreeText(encounter: Encounter): Encounter {
    const encounterAny = encounter as any;
    const existingNotes = Array.isArray(encounterAny.note) ? encounterAny.note : [];
    if (existingNotes.length > 0) {
      return encounter;
    }

    const freeText = this.extractEncounterFreeText(encounterAny);
    if (!freeText) {
      return encounter;
    }

    return {
      ...encounter,
      note: [
        {
          text: freeText
        }
      ]
    };
  }

  private extractEncounterFreeText(encounter: any): string {
    const noteText = encounter?.note?.find?.((note: any) => typeof note?.text === 'string' && note.text.trim().length > 0)?.text;
    if (typeof noteText === 'string' && noteText.trim().length > 0) {
      return noteText.trim();
    }

    const narrativeDiv = encounter?.text?.div;
    if (typeof narrativeDiv !== 'string' || !narrativeDiv.trim()) {
      return '';
    }

    return this.stripHtml(narrativeDiv).trim();
  }

  private buildEncounterNarrative(text: string): string {
    return `<div xmlns="http://www.w3.org/1999/xhtml"><p>${this.escapeHtml(text)}</p></div>`;
  }

  private escapeHtml(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  private stripHtml(value: string): string {
    return value
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/p>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, '\'')
      .replace(/&amp;/g, '&');
  }

  private prepareProcedureForTransaction(procedure: Procedure, encounterFullUrl: string | null): Procedure {
    const preparedProcedure = this.prepareProcedureForFhir(procedure);
    const procedureWithoutId = this.removeTemporaryId(preparedProcedure, 'procedure-');

    if (!encounterFullUrl) {
      return procedureWithoutId;
    }

    return {
      ...procedureWithoutId,
      encounter: {
        reference: encounterFullUrl
      }
    };
  }

  private removeTemporaryId<T extends { id?: string }>(resource: T, tempPrefix: string): T {
    if (!resource.id?.startsWith(tempPrefix)) {
      return resource;
    }

    const { id, ...resourceWithoutId } = resource;
    return resourceWithoutId as T;
  }

  private async resolveTransactionResponseResource(entry: any): Promise<any | null> {
    if (entry?.resource) {
      return entry.resource;
    }

    const location = entry?.response?.location;
    if (!location || typeof location !== 'string') {
      return null;
    }

    const match = location.match(/([^/]+)\/([^/]+)(?:\/_history\/.+)?$/);
    if (!match) {
      return null;
    }

    const [, resourceType, resourceId] = match;
    try {
      return await firstValueFrom(this.fhirService.read(resourceType, resourceId));
    } catch {
      return null;
    }
  }

  private withBundlePatientReference<T extends Record<string, any>>(resource: T, patientId: string): T & { extension: any[]; meta: any } {
    const extensions = Array.isArray(resource['extension']) ? [...resource['extension']] : [];
    const otherExtensions = extensions.filter((extension: any) => extension.url !== PatientFhirStorageService.BUNDLE_PATIENT_REFERENCE_EXTENSION_URL);

    const patientRef = this.getPatientReference(patientId);
    const existingMeta = resource['meta'] || {};
    const existingTags: any[] = Array.isArray(existingMeta.tag) ? existingMeta.tag : [];
    const otherTags = existingTags.filter((tag: any) => tag.system !== PatientFhirStorageService.BUNDLE_PATIENT_TAG_SYSTEM);

    return {
      ...resource,
      meta: {
        ...existingMeta,
        tag: [
          ...otherTags,
          {
            system: PatientFhirStorageService.BUNDLE_PATIENT_TAG_SYSTEM,
            code: patientRef
          }
        ]
      },
      extension: [
        ...otherExtensions,
        {
          url: PatientFhirStorageService.BUNDLE_PATIENT_REFERENCE_EXTENSION_URL,
          valueReference: {
            reference: patientRef
          }
        }
      ]
    };
  }

  private getPatientDisplay(bundle: any, patientId: string): string {
    const patient = (bundle.entry || [])
      .map((entry: any) => entry?.resource)
      .find((resource: any) => resource?.resourceType === 'Patient' && resource?.id === patientId);

    if (!patient?.name?.length) {
      return `Patient ${patientId}`;
    }

    const name = patient.name[0];
    if (name.text) {
      return name.text;
    }

    return [...(name.given || []), name.family].filter(Boolean).join(' ') || `Patient ${patientId}`;
  }

  private prepareConditionForFhir(condition: Condition): Condition {
    return condition;
  }

  private prepareProvenanceForFhir(provenance: Provenance, patientIdOrReference: string): Provenance {
    const patientReference = patientIdOrReference.startsWith('Patient/')
      ? patientIdOrReference
      : this.getPatientReference(patientIdOrReference);
    const patientTargetExists = Array.isArray(provenance.target)
      && provenance.target.some((target) => target.reference === patientReference);
    const targets = Array.isArray(provenance.target) ? [...provenance.target] : [];

    if (!patientTargetExists) {
      targets.push({
        reference: patientReference,
        display: provenance.patient?.display
      });
    }

    return {
      ...provenance,
      patient: {
        ...provenance.patient,
        reference: patientReference
      },
      target: targets
    };
  }

  private preparePatientForFhirCreate(patient: Patient): Omit<Patient, 'id'> & Partial<Pick<Patient, 'id'>> {
    const shouldDropId = patient.id?.startsWith('patient-');
    if (!shouldDropId) {
      return patient;
    }

    const { id, ...patientWithoutId } = patient;
    return patientWithoutId;
  }

  private prepareProcedureForFhir(procedure: Procedure): Procedure {
    return procedure;
  }

  private prepareMedicationForFhir(medication: MedicationStatement): MedicationStatement {
    return medication;
  }

  private getPatientDisplayName(patient: Patient): string {
    if (patient.name && patient.name.length > 0) {
      const name = patient.name[0];
      if (name.text) {
        return name.text;
      }

      return [...(name.given || []), name.family].filter(Boolean).join(' ') || `Patient ${patient.id}`;
    }

    return `Patient ${patient.id}`;
  }
}
