#!/usr/bin/env node
/**
 * Imports the WHO SMART DAK IMMZ scheduling-logic tables (IMMZ.D18.S.*) into
 * src/assets/immunization-schedules/who-dak.json, using the ScheduleDocument model in
 * src/app/benefits-demo/immunizations/immunization-schedule.model.ts.
 *
 * Run with:  npm run import:who-dak-schedules
 *            npm run import:who-dak-schedules -- --source "/path/to/IMMZ DAK_decision-support logic.xlsx"
 *
 * Source: WHO SMART Guidelines, Digital Adaptation Kit for Immunizations, decision-support
 * logic workbook. Each antigen tab holds decision tables (IMMZ.D2.DT.*), contraindication
 * tables (IMMZ.D5.DT.*) and scheduling-logic tables (IMMZ.D18.S.*). Only the scheduling
 * tables are imported: one row per dose with Due date, Overdue and Expiration written as
 * text formulas, e.g.
 *     "Date of birth" + 9 months
 *     Latest "Date and time of vaccination" (where "Vaccine type" = "DTP-containing vaccines") + 4 weeks
 *     "Date and time of vaccination" (where ... and "Dose number" = 1) + 6 months
 * Formulas anchored on the date of birth become age windows; formulas anchored on an
 * earlier dose become intervals. Anything else (mostly "Member States defined" values) is
 * kept as `unresolved` text and must be settled in scripts/data/who-dak-schedule-curation.json,
 * which also chooses default series, deployment contexts and per-dose fixes.
 *
 * WHO material: CC BY-NC-SA 3.0 IGO as stated on the published DAK. Attribution is kept in
 * the generated meta block.
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const XLSX = require('xlsx');
const {
  ANTIGENS, VACCINE_GROUPS, parseOffset, slugify, writeScheduleDocument,
} = require('./lib/immunization-schedule-common');

const SOURCE_URL = 'https://raw.githubusercontent.com/WorldHealthOrganization/smart-immunizations/main/input/decision-logic/IMMZ%20DAK_decision-support%20logic.xlsx';
const SOURCE_PAGE = 'https://smart.who.int/dak-immz/';
const CURATION_FILE = path.join(__dirname, 'data', 'who-dak-schedule-curation.json');

/** Workbook tab -> vaccine group and antigens. */
const SHEETS = {
  BCG: { group: 'bcg', antigens: ['tuberculosis'] },
  'Hepatitis B': { group: 'hepb', antigens: ['hepb'] },
  Polio: { group: 'polio', antigens: ['polio'] },
  DTP: { group: 'dtp', antigens: ['diphtheria', 'tetanus', 'pertussis'] },
  Hib: { group: 'hib', antigens: ['hib'] },
  Pneumococcal: { group: 'pneumococcal', antigens: ['pneumococcal'] },
  Rotavirus: { group: 'rotavirus', antigens: ['rotavirus'] },
  Measles: { group: 'mmr', antigens: ['measles'] },
  Rubella: { group: 'mmr', antigens: ['rubella'] },
  Mumps: { group: 'mmr', antigens: ['mumps'] },
  HPV: { group: 'hpv', antigens: ['hpv'] },
  Typhoid: { group: 'typhoid', antigens: ['typhoid'] },
  JE: { group: 'japanese-encephalitis', antigens: ['japanese-encephalitis'] },
  'Yellow fever': { group: 'yellow-fever', antigens: ['yellow-fever'] },
  TBE: { group: 'tbe', antigens: ['tbe'] },
  Cholera: { group: 'cholera', antigens: ['cholera'] },
  Meningococcal: { group: 'meningococcal', antigens: ['meningococcal'] },
  'Hepatitis A': { group: 'hepa', antigens: ['hepa'] },
  Rabies: { group: 'rabies', antigens: ['rabies'] },
  Dengue: { group: 'dengue', antigens: ['dengue'] },
  Malaria: { group: 'malaria', antigens: ['malaria'] },
  'Seasonal influenza': { group: 'influenza', antigens: ['influenza'] },
  Varicella: { group: 'varicella', antigens: ['varicella'] },
};

/** Doses inside the DTP series that do not cover all three antigens. */
function doseAntigens(sheet, serviceName) {
  if (sheet !== 'DTP') return undefined;
  if (/tetanus and diphtheria/i.test(serviceName)) return ['diphtheria', 'tetanus'];
  if (/pertussis-containing/i.test(serviceName)) return ['pertussis'];
  return undefined;
}

function parseArgs(argv) {
  const args = { source: undefined, report: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--source') args.source = argv[++i];
    else if (argv[i] === '--report') args.report = true;
    else throw new Error(`Unknown argument ${argv[i]}`);
  }
  return args;
}

function resolveSource(source) {
  if (source) return source;
  const target = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'who-dak-')), 'decision-support-logic.xlsx');
  console.log(`Downloading ${SOURCE_URL}`);
  execFileSync('curl', ['-fsSL', '-o', target, SOURCE_URL], { stdio: 'inherit' });
  return target;
}

// ---------------------------------------------------------------------------
// Formula parsing
// ---------------------------------------------------------------------------

function normalize(text) {
  return String(text ?? '')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[−–]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

const isMemberStateText = (text) => /^to be determined by member states/i.test(text);

function parseTerm(term) {
  const offsetText = (rest) => (rest || '').replace(/['"]/g, '').trim();
  let match = term.match(/^"?Date of birth"?\s*(?:\+\s*(.+))?$/i);
  if (match) return { anchor: 'birth', offset: parseOffset(offsetText(match[1]) || '0 days') };
  match = term.match(/"Date and time of vaccination"\s*\(?\s*where\b.*"Dose number"\s*=\s*(\d+)\s*\)?\s*\+\s*(.+)$/i);
  if (match) return { anchor: { targetDose: Number(match[1]) }, offset: parseOffset(offsetText(match[2])) };
  // Latest (or unqualified) dose of the same vaccine type: the previous dose in the series,
  // or the previous dose of a given product when the series mixes products (polio bOPV/IPV).
  match = term.match(/^(?:Latest\s+)?"Date and time of vaccination"\s*\(?\s*where\b([^+]*?)\)?\s*(?:\+\s*(.+))?$/i);
  if (match) {
    const product = (match[1].match(/"Type of poliovirus dose"\s*=\s*"([^"]+)"/i) || [])[1];
    return { anchor: product ? { previousOfType: product } : 'previous', offset: parseOffset(offsetText(match[2]) || '0 days') };
  }
  // Boosters counted from the end of the primary series: the last primary dose is the previous dose.
  match = term.match(/^"Date when (?:the )?primary (?:vaccination )?series (?:was )?completed?"\s*\+\s*(.+)$/i);
  if (match) return { anchor: 'previous', offset: parseOffset(offsetText(match[1])) };
  return null;
}

/** Returns a list of anchored offsets, or null when the formula is not machine readable. */
function parseFormula(text) {
  const formula = normalize(text);
  if (!formula || /member states/i.test(formula)) return null;
  try {
    const terms = formula.split(/\s+OR\s+/i).map(parseTerm);
    return terms.every(Boolean) ? terms : null;
  } catch {
    return null;
  }
}

/**
 * Applies a parsed formula to a dose. `field` is the CDSi-style window field:
 * due -> min + earliestRec, overdue -> latestRec, expiration -> max (age only).
 * OR alternatives are all applied: WHO uses them for "age X and at least Y after the
 * previous dose", which the engine resolves by taking the latest date.
 */
function applyFormula(dose, column, text) {
  const raw = normalize(text);
  if (!raw || raw === '-' || raw === '–') return;
  if ((column === 'overdue' || column === 'expiration') && isMemberStateText(raw)) return;
  const terms = parseFormula(raw);
  if (!terms) {
    dose.unresolved.push({ field: column, text: raw });
    return;
  }
  for (const { anchor, offset } of terms) {
    if (anchor === 'birth') {
      if (column === 'due') { dose.age.min = offset; dose.age.earliestRec = offset; }
      if (column === 'overdue') dose.age.latestRec = offset;
      if (column === 'expiration') dose.age.max = offset;
      continue;
    }
    if (column === 'expiration') {
      dose.unresolved.push({ field: column, text: raw });
      continue;
    }
    let interval = dose.intervals.find((existing) => JSON.stringify(existing.from) === JSON.stringify(anchor));
    if (!interval) {
      interval = { from: anchor };
      dose.intervals.push(interval);
    }
    if (column === 'due') { interval.min = offset; interval.earliestRec = offset; }
    if (column === 'overdue') interval.latestRec = offset;
  }
}

// ---------------------------------------------------------------------------
// Workbook reading
// ---------------------------------------------------------------------------

const COLUMN_HEADERS = {
  'service name': 'serviceName',
  'service description': 'serviceDescription',
  'trigger event': 'triggerEvent',
  'trigger date': 'triggerDate',
  'create condition': 'createCondition',
  'due date': 'due',
  overdue: 'overdue',
  expiration: 'expiration',
  completion: 'completion',
  comments: 'comments',
};

/** Splits a tab into scheduling tables: rows after a "Schedule ID" cell, up to the next "Decision ID". */
function readScheduleTables(rows) {
  const tables = [];
  let current = null;
  for (const row of rows) {
    const cells = row.map((cell) => normalize(cell));
    if (cells[0] && /^Decision ID$/i.test(cells[0])) current = null;
    const scheduleIdIndex = cells.findIndex((cell) => /^Schedule ID$/i.test(cell));
    if (scheduleIdIndex >= 0 && cells[scheduleIdIndex + 1] && cells[scheduleIdIndex + 1].startsWith('IMMZ.D18')) {
      current = { scheduleId: cells[scheduleIdIndex + 1], columns: null, rows: [] };
      tables.push(current);
      continue;
    }
    if (!current) continue;
    const headerIndex = cells.findIndex((cell) => cell.toLowerCase() === 'service name');
    if (headerIndex >= 0) {
      current.columns = {};
      cells.forEach((cell, index) => {
        // Tolerates header typos in the source (e.g. "Due cate" on the Polio tab).
        const key = COLUMN_HEADERS[cell.toLowerCase()] || (/^due\b/i.test(cell) ? 'due' : undefined);
        if (key && index >= headerIndex && current.columns[key] === undefined) current.columns[key] = index;
      });
      continue;
    }
    if (!current.columns) continue;
    const record = {};
    for (const [key, index] of Object.entries(current.columns)) record[key] = cells[index] || '';
    const looksLikeHeaderHelp = /^The name of the service/i.test(record.serviceName) || /^How is the due date/i.test(record.due);
    if (record.serviceName && record.due && !looksLikeHeaderHelp) current.rows.push(record);
  }
  return tables.filter((table) => table.rows.length);
}

function seriesKind(scheduleId) {
  if (/delayed|interrupted/i.test(scheduleId)) return 'catch-up';
  if (/pregnan/i.test(scheduleId)) return 'pregnancy';
  if (/dose 0|supplementary/i.test(scheduleId)) return 'supplementary';
  return 'standard';
}

function buildSeries(sheet, table) {
  const config = SHEETS[sheet];
  const shortName = table.scheduleId.replace(/^IMMZ\.D18\.S\./, '');
  const series = {
    id: `who-${slugify(shortName)}`,
    name: shortName,
    vaccineGroup: config.group,
    antigens: config.antigens,
    kind: seriesKind(table.scheduleId),
    isDefault: false,
    preference: 99,
    seriesGroup: config.group,
    selection: {},
    doses: table.rows.map((row, index) => {
      const dose = {
        doseNumber: index + 1,
        label: row.serviceName,
        antigens: doseAntigens(sheet, row.serviceName),
        age: {},
        intervals: [],
        preferableVaccines: [],
        allowableVaccines: [],
        skipRules: [],
        recurring: false,
        forecast: true,
        guidance: [row.createCondition, row.comments]
          .filter((text) => text && !/^(none|-|–)$/i.test(text))
          .join(' ') || undefined,
        unresolved: [],
      };
      applyFormula(dose, 'due', row.due);
      applyFormula(dose, 'overdue', row.overdue);
      applyFormula(dose, 'expiration', row.expiration);
      return dose;
    }),
    sourceRef: table.scheduleId,
  };
  resolveProductAnchors(series);
  return series;
}

/** Turns { previousOfType: 'bOPV' } into the number of the last earlier dose of that product. */
function resolveProductAnchors(series) {
  series.doses.forEach((dose, index) => {
    for (const interval of dose.intervals) {
      const product = interval.from && interval.from.previousOfType;
      if (!product) continue;
      const earlier = series.doses.slice(0, index).reverse().find((candidate) => candidate.label.startsWith(product));
      interval.from = earlier ? { targetDose: earlier.doseNumber } : 'previous';
    }
  });
}

// ---------------------------------------------------------------------------
// Curation
// ---------------------------------------------------------------------------

function applyCuration(series, curation) {
  const seriesCuration = curation.series || {};
  const unknown = Object.keys(seriesCuration).filter((ref) => !series.some((s) => s.sourceRef === ref));
  if (unknown.length) throw new Error(`Curation refers to unknown schedules: ${unknown.join(', ')}`);

  const result = [];
  for (const entry of series) {
    const patch = seriesCuration[entry.sourceRef] || {};
    if (patch.exclude) continue;
    for (const key of ['kind', 'isDefault', 'preference', 'seriesGroup', 'selection', 'name']) {
      if (patch[key] !== undefined) entry[key] = patch[key];
    }
    const dosePatches = patch.doses || {};
    const unknownDoses = Object.keys(dosePatches).filter((label) => !entry.doses.some((dose) => dose.label === label));
    if (unknownDoses.length) throw new Error(`Curation for ${entry.sourceRef} refers to unknown doses: ${unknownDoses.join(', ')}`);
    const kept = entry.doses.filter((dose) => !(dosePatches[dose.label] && dosePatches[dose.label].exclude));
    const renumber = new Map(kept.map((dose, index) => [dose.doseNumber, index + 1]));
    entry.doses = kept
      .map((dose) => ({
        ...dose,
        intervals: dose.intervals.map((interval) => (interval.from && interval.from.targetDose
          ? { ...interval, from: { targetDose: renumber.get(interval.from.targetDose) } }
          : interval)),
      }))
      .map((dose, index) => {
        const dosePatch = dosePatches[dose.label] || {};
        const curated = { ...dose, doseNumber: index + 1 };
        if (dosePatch.age) curated.age = { ...curated.age, ...dosePatch.age };
        if (dosePatch.intervals) curated.intervals = dosePatch.intervals;
        for (const key of ['antigens', 'recurring', 'forecast', 'label']) {
          if (dosePatch[key] !== undefined) curated[key] = dosePatch[key];
        }
        if (dosePatch.resolves) {
          curated.unresolved = curated.unresolved.filter((item) => !dosePatch.resolves.includes(item.field));
        }
        if (dosePatch.curationNote) curated.curationNote = dosePatch.curationNote;
        return curated;
      });
    result.push(entry);
  }
  return result;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const sourcePath = resolveSource(args.source);
  const workbook = XLSX.readFile(sourcePath, { cellDates: false });
  const curation = fs.existsSync(CURATION_FILE) ? JSON.parse(fs.readFileSync(CURATION_FILE, 'utf8')) : {};

  let series = [];
  const skippedSheets = [];
  for (const sheet of workbook.SheetNames) {
    if (!SHEETS[sheet]) { skippedSheets.push(sheet); continue; }
    const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheet], { header: 1, defval: '', raw: false });
    for (const table of readScheduleTables(rows)) series.push(buildSeries(sheet, table));
  }
  series = applyCuration(series, curation);

  const usedAntigens = new Set(series.flatMap((s) => s.antigens));
  const usedGroups = new Set(series.map((s) => s.vaccineGroup));
  const unresolved = series.flatMap((s) => s.doses.flatMap((dose) => (dose.unresolved || []).map((item) => ({ series: s.sourceRef, dose: dose.label, ...item }))));

  const document = {
    meta: {
      id: 'who-dak',
      title: 'WHO SMART DAK IMMZ scheduling logic',
      publisher: 'World Health Organization',
      sourceVersion: curation.sourceVersion || 'unknown',
      sourceUrl: SOURCE_PAGE,
      license: 'CC BY-NC-SA 3.0 IGO',
      attribution: 'Source: World Health Organization. Digital adaptation kit for immunizations: operational requirements for implementing WHO recommendations in digital systems. Decision-support logic workbook, scheduling-logic tables (IMMZ.D18.S). Licence: CC BY-NC-SA 3.0 IGO. Adapted for demonstration purposes; WHO does not endorse this adaptation.',
      importedAt: new Date().toISOString(),
      importer: 'scripts/import-who-dak-schedules.js',
      notes: [
        'Only scheduling-logic tables (IMMZ.D18.S) are imported; decision and contraindication tables are not.',
        'WHO schedules are global recommendations; values marked as Member State decisions are filled by the curation file or left unresolved.',
        'The source has no vaccine product codes; vaccine-to-antigen matching uses a shared catalog.',
        `Tabs not imported: ${skippedSheets.join(', ')}.`,
      ],
    },
    antigens: ANTIGENS.filter((antigen) => usedAntigens.has(antigen.id)),
    vaccineGroups: VACCINE_GROUPS
      .filter((group) => usedGroups.has(group.id))
      .map((group) => ({ ...group, recommendationScope: (curation.recommendationScopes || {})[group.id] || 'all' })),
    vaccines: [],
    contexts: curation.contexts || [],
    series,
  };

  const target = writeScheduleDocument('who-dak.json', document);
  const doseCount = series.reduce((sum, s) => sum + s.doses.length, 0);
  console.log(`Wrote ${path.relative(process.cwd(), target)}: ${series.length} series, ${doseCount} doses, ${unresolved.length} unresolved values.`);
  if (args.report) {
    unresolved.forEach((item) => console.log(`  - ${item.series} | ${item.dose} | ${item.field}: ${item.text.slice(0, 140)}`));
  }
}

main();
