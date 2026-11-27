# EHR lab – Immunizations: schedule model

The Immunizations module shows a patient's vaccination calendar: given doses on their
administration date, pending doses in the future, and one-click ordering. Schedules come
from published sources and are loaded into one declarative model, so the calendar and the
forecasting engine do not depend on the source.

## Files

| File | Role |
|---|---|
| `immunization-schedule.model.ts` | TypeScript model (`ScheduleDocument`, `VaccineCatalog`) |
| `src/assets/immunization-schedules/cdc-cdsi.json` | Generated from CDC CDSi Supporting Data (ACIP) |
| `src/assets/immunization-schedules/who-dak.json` | Generated from the WHO SMART DAK IMMZ scheduling tables |
| `src/assets/immunization-schedules/vaccine-catalog.json` | Generated SNOMED CT vaccine catalog shared by both schedules |
| `scripts/import-cdsi-schedules.js` | CDSi importer (`npm run import:cdsi-schedules`) |
| `scripts/import-who-dak-schedules.js` | WHO importer (`npm run import:who-dak-schedules`) |
| `scripts/build-vaccine-catalog.js` | Catalog builder (`npm run build:vaccine-catalog`) |
| `scripts/data/who-dak-schedule-curation.json` | Curator decisions applied on top of the WHO tables |
| `scripts/data/immunization-antigens.json` | Curated antigen table and default orderable products |
| `scripts/lib/immunization-schedule-common.js` | Shared antigen and vaccine group ids, offset parser |

The generated JSON files are committed. The importers and the catalog builder download
their sources by default (`--source` / `--who-package` take a local copy). The WHO importer
prints remaining unresolved values with `--report`.

## Coding: SNOMED CT at three levels

| Level | Used for | Code | Links |
|---|---|---|---|
| Vaccine product | `Immunization.vaccineCode`, orders | SNOMED CT `<<787859002 \|Vaccine product\|` | Antigens it protects against |
| Antigen | What schedules count | SNOMED CT "*X antigen-containing vaccine product*" grouper | CDSi antigen name, WHO IMMZ.Z vaccine type, ICD-11 |
| Disease | FHIR `targetDisease` | SNOMED CT disorder | – |

`scripts/build-vaccine-catalog.js` expands each antigen's ECL on the terminology server
(Implementation Demo SnowstormX by default, one request at a time) and stores which antigens
every product covers, so a combined vaccine such as MMR or a hexavalent counts for all its
antigens without a hand-made map and without runtime expansions. ICD-11 codes and WHO
vaccine types come from the WHO SMART Immunizations IG package.

The antigen-containing groupers cover most antigens. Where they do not, the curated table
uses ECL:

- Varicella and zoster share the *Human alphaherpesvirus 3* grouper; zoster is the
  recombinant glycoprotein E vaccine, varicella is the rest.
- There are no meningococcal serogroup groupers; MenB and non-B are split by active ingredient.
- mRNA, DNA and vector vaccines (COVID-19, influenza mRNA, RSV mRNA) are not under the
  antigen-containing groupers. They are added by active ingredient (antigen, mRNA, DNA
  plasmid or viral vector of that virus), so new products such as the combined influenza
  and COVID-19 mRNA vaccine are picked up without listing codes.
- RSV has no grouper. CDSi's infant RSV dose is nirsevimab, a monoclonal antibody, not a
  vaccine product.

Only the SNOMED CT International Edition is used. The builder reads the newest release its
server holds (Implementation Demo SnowstormX, 2026-07-01). Products of a newer release that
the builder's server does not have yet go in `extraProducts` in
`scripts/data/immunization-antigens.json`, with antigens verified against that release
(currently 2026-11-01: whole-cell pertussis hexavalent, pentavalent and DTwP-HepB, the
combined influenza and COVID-19 mRNA vaccine, a chikungunya VLP vaccine). The server's own
answer replaces them once it has that release.

`orderables` are the products the cart proposes per vaccine group and source (e.g.
pentavalent DTwP-HepB-Hib and Td for WHO; DTaP, Tdap and Td for CDC). The cart should pick
the orderable whose antigens cover the due doses with the fewest extra antigens.

CVX codes are not mapped to SNOMED CT: the catalog makes them unnecessary for the calendar
and the cart. A CVX map would only be needed to import records coded in CVX.

## Model in short

```
ScheduleDocument
├── meta              source, version, license, attribution
├── antigens          shared ids: measles, pertussis, hepb, …
├── vaccineGroups     calendar rows (MMR, DTP / Td, HepB, …) + WHO recommendation scope
├── vaccines          source catalog: CVX -> antigens for CDSi; empty for WHO
│                     (SNOMED CT products live in vaccine-catalog.json)
├── contexts          deployment choices (e.g. measles transmission level)
└── series[]          one antigen series (CDSi) or one schedule table (WHO)
    ├── kind, isDefault, preference, seriesGroup, selection (start ages, gender, context)
    └── doses[]
        ├── age        absMin ≤ min ≤ earliestRec (due) ≤ latestRec (overdue) ≤ max
        ├── intervals  from previous dose | target dose N | most recent of given vaccines
        ├── preferable / allowable vaccines
        ├── skipRules  CDSi conditional skips (age, interval, vaccine count, completed series)
        └── recurring, forecast, guidance, curationNote, unresolved
```

Ages and intervals are signed offsets applied in CDSi order (years, months, weeks, days),
e.g. `12 months - 4 days` → `{ "months": 12, "days": -4 }`.

The concepts come from CDSi because it is the most complete declarative source. WHO tables
are mapped onto them:

| Model | CDSi | WHO DAK (IMMZ.D18.S) |
|---|---|---|
| `age.min`, `age.earliestRec` | `minAge`, `earliestRecAge` | Due date anchored on date of birth |
| `age.latestRec` | `latestRecAge` | Overdue anchored on date of birth |
| `age.max` | `maxAge` | Expiration anchored on date of birth |
| `intervals[]` | `interval` | Due / Overdue anchored on an earlier dose |
| `selection.context` | – | Curation (measles transmission, rubella incidence) |
| `skipRules` | `conditionalSkip` | – (WHO uses decision tables, not imported) |

## Source notes

**CDC CDSi** (Supporting Data 4.66, XML). Imports standard series only (`--include-risk` adds
risk series). Doses kept for evaluation only are flagged `forecast: false`. Not imported yet:
immunity evidence, contraindications, indications, allowable intervals, live virus conflicts.
CDSi series are meant for an evaluation and forecasting engine, so a series lists doses that
are usually skipped (e.g. DTaP doses 7–9 for people who start late). The calendar has to
apply `skipRules`; reading the doses in order is not enough. Public domain; attribution in
`meta.attribution`. AIRA also publishes a separate "medical societies" Supporting Data line
(26.x); the importer uses the CDC release.

**WHO DAK IMMZ** (decision-support logic workbook). Due, overdue and expiration are text
formulas; the importer understands formulas anchored on the date of birth, on the latest
dose of the same vaccine type (or of a given polio product), on a numbered dose, and on the
end of the primary series. Values WHO leaves to Member States are set in the curation file
with a `curationNote`, or stay as `unresolved`. The 19 values still unresolved are pregnancy
schedules (anchored on ANC contacts), the WC-rBS cholera boosters and the rabies
pre-exposure start. They do not affect the routine childhood calendar. The source has no
product codes, so its `vaccines` list is empty and matching uses `vaccine-catalog.json`. CC BY-NC-SA 3.0 IGO; attribution in `meta.attribution`.

## Forecasting engine

`immunization-forecast.ts` holds pure functions (no Angular), tested in
`immunization-forecast.spec.ts`. `ImmunizationScheduleService` loads the assets once and
runs it on a patient's FHIR `Immunization` resources.

1. **Match doses to antigens.** Each completed `Immunization` is mapped through the catalog
   (SNOMED CT product → antigens; CVX through the schedule's own catalog as a fallback).
2. **Pick a series per series group.** Candidates are filtered by kind (`standard` by
   default), gender, deployment context and start age. Each is evaluated, and the best one
   wins: complete, then most valid doses, then the default, then fewest doses left, then
   preference. Groups with no default (WHO polio birth dose, CDC MenB) appear only once
   started.
3. **Evaluate given doses.** Doses are consumed in date order. A dose given before the
   absolute minimum age or interval, or after the maximum age, is recorded as invalid and
   the target dose stays open. Conditional skips run in the evaluation context.
4. **Forecast the rest.** Each remaining dose gets earliest, due, overdue and expiry dates.
   Later doses are projected as if each earlier one were given on max(due date, today), and
   forecast-context skips see those projected doses. If the first dose of a series has
   expired, the whole series is expired.
5. **FHIR output.** `toImmunizationRecommendation` emits one recommendation per antigen
   (R4 allows one `targetDisease`), with the orderable product as `vaccineCode`, the SNOMED
   CT disorder as `targetDisease`, `forecastStatus` (`due`, `overdue`, `complete`, or text
   for not yet due), LOINC date criteria and the supporting immunizations.

**Rules by antigen, records by product.** Schedules count doses per antigen; records and
orders carry SNOMED CT products. CDSi also lists, per dose, the vaccine types (CVX) that are
preferable or allowable, with their own age limits. The catalog maps every CVX to SNOMED CT
products (`cvx`): same antigens and no contradicting qualifier (acellular or whole-cell
pertussis, low-dose diphtheria, live or inactivated, mRNA/vector/protein, pneumococcal
serotype count, HPV types, rotavirus valency, OPV serotypes, meningococcal serogroups,
hepatitis B formulation). Exact when the product states every CVX qualifier.

- *Evaluation:* a recorded product maps back to its most specific CVX (bOPV is "OPV
  bivalent", IPV is "IPV"); a generic product (generic MMR, hexavalent without "acellular")
  can be any compatible CVX. The dose is valid only if one of them is allowed at that age;
  otherwise it is `vaccine-not-allowed` (e.g. bOPV under the CDC schedule). Groupers
  ("antigen-containing") and unmapped codes are judged by antigens only. WHO doses have no
  vaccine lists.
- *Recommendation:* each pending CDSi dose lists the products of its preferable vaccine types
  valid on its date; `ImmunizationRecommendation.vaccineCode` carries all of them.
- *Cart:* each line offers the products every one of its doses accepts (CDSi) or the
  products with the same antigens (WHO), with the suggestion preselected.
- *Past doses:* "Record as already given" lets the user pick the product per dose (the ones
  the schedule accepts, combinations included) or leave it unknown, which records the
  product with those antigens that says the least, so no product rule rejects it.

Known simplifications: WHO's mixed bOPV/IPV schedule counts any polio vaccine in table
order; no contraindications, immunity evidence,
live-virus spacing or risk indications; "completed series" skip conditions are never met;
recurring doses are projected once. CDSi's infant RSV dose is nirsevimab, which the order
cart should not propose as a vaccine.

## Clinical record view

`immunizations-record/` is the Immunizations view of the clinical record, in the Clinical
group of the sidebar (URL `?section=immunizations&view=calendar|list&schedule=cdc-cdsi|who-dak&zoom=infant|child|adult|life`;
defaults: calendar view, CDC schedule, and the zoom of the patient's life stage).

- **List:** indicated now (due and overdue), next 12 months, later, given (with invalid
  doses flagged), no longer applicable, and doses whose vaccine is not in the catalog.
  Doses of one vaccine group that fall on the same date are merged (CDSi's diphtheria,
  tetanus and pertussis series show as one DTP row). Doses are numbered among those that
  apply to the patient.
- **Calendar:** one row per vaccine group on an age axis, with a "today" line. Like the
  published schedules (CDC child and adolescent schedule from birth to 18 years, adult
  schedule from 19 in bands 19-26, 27-49, 50-64, 65+), the axis zooms to a life stage:
  infant (0-2 years, month columns), child and adolescent (0-18), adult (19+) or whole
  life. The default is the patient's stage; doses outside it are counted, not drawn. Given, due, overdue, upcoming and too-late doses
  have their own marks; clicking a pending dose adds it to the order.
- **Order cart:** "Add indicated" selects every due dose not yet ordered. The cart picks a
  combination vaccine when all of its antigens are due (e.g. MMR for measles, mumps and
  rubella doses), never adding antigens that are not due. "Create order" writes one
  `MedicationRequest` per vaccine (`intent` order), sharing a `groupIdentifier`: the
  SNOMED CT vaccine product is `medicationCodeableConcept`, `reasonCode` holds the target
  diseases, `dosageInstruction.timing.event` the planned date and `basedOn` names the
  forecast. This follows HL7 guidance for vaccine orders (the FHIR R6 ballot Immunization
  page, Jira FHIR-15936, the WHO SMART Immunizations `SGVaccineRequest` profile):
  ServiceRequest is for procedures and services, MedicationRequest for medication and
  vaccine orders. The catalog's administration procedures are kept for reference only.
- **Vaccine orders:** pending requests can be recorded as given (creates a FHIR
  `Immunization` and completes the request, so the forecast updates) or cancelled. R4
  `Immunization` has no `basedOn` (added in R5), so the order is cited in a note.

**Adults (19 and over):** childhood vaccines are not evaluated. Pending doses whose
recommended date falls before age 19 get the status `ignored` and are not shown (no BCG or
infant series for a 50-year-old), and nothing is assumed about them: they do not count as
given. Recorded doses are still evaluated, and repeating doses (influenza, COVID-19, Td
boosters) are forecast from today. This is `ForecastOptions.childhoodCutoff`.

The engine also falls back to catch-up series (WHO delayed start) when the routine series
can no longer start, and applies a 4-week minimum interval between doses that only carry
age criteria in the source.

## Open points

- An `Immunization.vaccineCode` outside the catalog (e.g. from a national extension) can
  fall back to subsumption checks against the antigen ECL through `TerminologyService`
  (cached, sequential).
- Product-level matching for mixed-product series (bOPV vs IPV).
- WHO pregnancy Td schedules could connect to the antenatal record (ANC contact dates).
