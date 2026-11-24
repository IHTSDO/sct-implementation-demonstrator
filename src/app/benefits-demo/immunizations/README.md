# EHR lab – Immunizations: schedule model

The Immunizations module shows a patient's vaccination calendar: given doses on their
administration date, pending doses in the future, and one-click ordering. Schedules come
from published sources and are loaded into one declarative model, so the calendar and the
forecasting engine do not depend on the source.

## Files

| File | Role |
|---|---|
| `immunization-schedule.model.ts` | TypeScript model (`ScheduleDocument`) |
| `src/assets/immunization-schedules/cdc-cdsi.json` | Generated from CDC CDSi Supporting Data (ACIP) |
| `src/assets/immunization-schedules/who-dak.json` | Generated from the WHO SMART DAK IMMZ scheduling tables |
| `scripts/import-cdsi-schedules.js` | CDSi importer (`npm run import:cdsi-schedules`) |
| `scripts/import-who-dak-schedules.js` | WHO importer (`npm run import:who-dak-schedules`) |
| `scripts/data/who-dak-schedule-curation.json` | Curator decisions applied on top of the WHO tables |
| `scripts/lib/immunization-schedule-common.js` | Shared antigen and vaccine group ids, offset parser |

The generated JSON files are committed. Both importers download their source by default and
accept `--source` with a local copy. The WHO importer prints remaining unresolved values
with `--report`.

## Model in short

```
ScheduleDocument
├── meta              source, version, license, attribution
├── antigens          shared ids: measles, pertussis, hepb, …
├── vaccineGroups     calendar rows (MMR, DTP / Td, HepB, …) + WHO recommendation scope
├── vaccines          catalog: vaccine -> antigens (CVX for CDSi; empty for WHO)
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
product codes, so `vaccines` is empty. CC BY-NC-SA 3.0 IGO; attribution in `meta.attribution`.

## Open points

- Forecasting engine: picks one series per `seriesGroup` (default, gender, start age,
  context), evaluates given doses, applies skip rules, and produces FHIR
  `ImmunizationRecommendation`.
- Shared vaccine catalog with SNOMED CT products. CDSi has CVX → antigen; WHO needs a
  catalog too. Matching an administered `Immunization.vaccineCode` (SNOMED) to antigens can
  use the product's active ingredients through `TerminologyService` (cached, sequential).
- `AntigenDef.targetDisease` and `VaccineDef.snomed` are slots for curated SNOMED CT maps.
- WHO pregnancy Td schedules could connect to the antenatal record (ANC contact dates).
