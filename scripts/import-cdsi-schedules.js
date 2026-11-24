#!/usr/bin/env node
/**
 * Imports the CDC CDSi Supporting Data (ACIP schedules) into
 * src/assets/immunization-schedules/cdc-cdsi.json, using the ScheduleDocument model in
 * src/app/benefits-demo/immunizations/immunization-schedule.model.ts.
 *
 * Run with:  npm run import:cdsi-schedules
 *            npm run import:cdsi-schedules -- --source /path/to/supporting-data.zip
 *            npm run import:cdsi-schedules -- --source "/path/to/Version 4.66 - 508/XML"
 *            npm run import:cdsi-schedules -- --include-risk
 *
 * Source: CDC "Clinical Decision Support for Immunization (CDSi)" Supporting Data, XML
 * flavour (AntigenSupportingData-*.xml + ScheduleSupportingData.xml). CDC material is in
 * the public domain; attribution is kept in the generated meta block.
 *
 * What is imported:
 *  - Standard series (and Risk series with --include-risk); "Evaluation Only" series are skipped.
 *  - Per dose: the currently effective age window and intervals, preferable and allowable
 *    vaccines (CVX), conditional skips, recurring flag. Doses whose forecast skip is
 *    "Dose is never forecasted" are kept with forecast: false.
 *  - The CVX-to-antigen map as the vaccine catalog.
 * What is left out for now: immunity evidence, contraindications, indications of risk
 * series, allowable intervals, inadvertent vaccines, live virus conflicts and seasonal
 * recommendations.
 *
 * No extra npm dependencies: uses curl and unzip plus Node built-ins (the CDSi XML has no
 * attributes, so a minimal element parser is enough).
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  ANTIGENS, VACCINE_GROUPS, parseOffset, slugify, writeScheduleDocument,
} = require('./lib/immunization-schedule-common');

const SOURCE_URL = 'https://www.cdc.gov/iis/downloads/supporting-data-4.66-508.zip';
const SOURCE_PAGE = 'https://www.cdc.gov/iis/cdsi/';

/** CDSi antigen / target disease names -> canonical antigen ids. */
const ANTIGEN_IDS = {
  'COVID-19': 'covid-19', Chikungunya: 'chikungunya', Cholera: 'cholera', Dengue: 'dengue',
  Diphtheria: 'diphtheria', Ebola: 'ebola', HPV: 'hpv', HepA: 'hepa', HepB: 'hepb', Hib: 'hib',
  Influenza: 'influenza', 'Japanese Encephalitis': 'japanese-encephalitis', Measles: 'measles',
  Meningococcal: 'meningococcal', 'Meningococcal B': 'meningococcal-b', Mumps: 'mumps',
  Orthopoxvirus: 'orthopoxvirus', Pertussis: 'pertussis', Pneumococcal: 'pneumococcal',
  Polio: 'polio', RSV: 'rsv', Rabies: 'rabies', Rotavirus: 'rotavirus', Rubella: 'rubella',
  TBE: 'tbe', Tetanus: 'tetanus', Typhoid: 'typhoid', Varicella: 'varicella',
  'Yellow Fever': 'yellow-fever', Zoster: 'zoster',
};

/** CDSi vaccine group names -> canonical vaccine group ids. */
const VACCINE_GROUP_IDS = {
  'DTaP/Tdap/Td': 'dtp', MMR: 'mmr', HepA: 'hepa', HepB: 'hepb', Hib: 'hib', HPV: 'hpv',
  Influenza: 'influenza', 'Japanese Encephalitis': 'japanese-encephalitis',
  Meningococcal: 'meningococcal', 'Meningococcal B': 'meningococcal-b', Pneumococcal: 'pneumococcal',
  Polio: 'polio', Rotavirus: 'rotavirus', RSV: 'rsv', Varicella: 'varicella', Zoster: 'zoster',
  'COVID-19': 'covid-19', Chikungunya: 'chikungunya', Cholera: 'cholera', Dengue: 'dengue',
  Ebola: 'ebola', Orthopoxvirus: 'orthopoxvirus', Rabies: 'rabies', TBE: 'tbe', Typhoid: 'typhoid',
  'Yellow Fever': 'yellow-fever',
};

// ---------------------------------------------------------------------------
// Minimal XML reader (elements and text only)
// ---------------------------------------------------------------------------

function decodeEntities(text) {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function parseXml(xml) {
  const root = { tag: '#document', children: [], text: '' };
  const stack = [root];
  const tokenPattern = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<(\/?)([A-Za-z_][\w.-]*)[^>]*?(\/?)>|([^<]+)/g;
  let match;
  while ((match = tokenPattern.exec(xml)) !== null) {
    const current = stack[stack.length - 1];
    if (match[1] !== undefined) {
      current.text += match[1];
    } else if (match[3]) {
      if (match[2] === '/') {
        const closed = stack.pop();
        if (closed.tag !== match[3]) throw new Error(`Mismatched </${match[3]}>, expected </${closed.tag}>`);
      } else {
        const node = { tag: match[3], children: [], text: '' };
        current.children.push(node);
        if (match[4] !== '/') stack.push(node);
      }
    } else if (match[5] !== undefined) {
      current.text += decodeEntities(match[5]);
    }
  }
  return root;
}

const kids = (node, tag) => (node ? node.children.filter((child) => child.tag === tag) : []);
const kid = (node, tag) => kids(node, tag)[0];
const txt = (node, tag) => {
  const child = tag ? kid(node, tag) : node;
  const value = child ? child.text.trim() : '';
  return value || undefined;
};

// ---------------------------------------------------------------------------
// Source acquisition
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const args = { source: undefined, includeRisk: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--source') args.source = argv[++i];
    else if (argv[i] === '--include-risk') args.includeRisk = true;
    else throw new Error(`Unknown argument ${argv[i]}`);
  }
  return args;
}

function findXmlDir(root) {
  const queue = [root];
  while (queue.length) {
    const dir = queue.shift();
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    if (entries.some((entry) => entry.isFile() && entry.name === 'ScheduleSupportingData.xml')) return dir;
    entries.filter((entry) => entry.isDirectory()).forEach((entry) => queue.push(path.join(dir, entry.name)));
  }
  throw new Error(`ScheduleSupportingData.xml not found under ${root}`);
}

function resolveSource(source) {
  let zipPath = source;
  if (source && fs.statSync(source).isDirectory()) return { xmlDir: findXmlDir(source), origin: source };
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cdsi-'));
  if (!zipPath) {
    zipPath = path.join(workDir, 'supporting-data.zip');
    console.log(`Downloading ${SOURCE_URL}`);
    execFileSync('curl', ['-fsSL', '-o', zipPath, SOURCE_URL], { stdio: 'inherit' });
  }
  const extractDir = path.join(workDir, 'extracted');
  fs.mkdirSync(extractDir);
  execFileSync('unzip', ['-q', zipPath, '-d', extractDir], { stdio: 'inherit' });
  return { xmlDir: findXmlDir(extractDir), origin: source || SOURCE_URL };
}

// ---------------------------------------------------------------------------
// Mapping
// ---------------------------------------------------------------------------

const TODAY = new Date().toISOString().slice(0, 10).replace(/-/g, '');

/** CDSi effective/cessation dates are yyyymmdd; keep entries in force today. */
function isInForce(node) {
  const effective = txt(node, 'effectiveDate');
  const cessation = txt(node, 'cessationDate');
  if (effective && effective > TODAY) return false;
  if (cessation && cessation < TODAY) return false;
  return true;
}

function antigenId(name) {
  const id = ANTIGEN_IDS[name];
  if (!id) throw new Error(`Unmapped CDSi antigen "${name}"`);
  return id;
}

function cvxList(text) {
  return text ? text.split(';').map((code) => code.trim()).filter(Boolean) : undefined;
}

function mapAge(doseNode) {
  const ages = kids(doseNode, 'age').filter(isInForce);
  if (ages.length > 1) throw new Error('More than one age window in force for a dose');
  const age = ages[0];
  if (!age) return {};
  return {
    absMin: parseOffset(txt(age, 'absMinAge')),
    min: parseOffset(txt(age, 'minAge')),
    earliestRec: parseOffset(txt(age, 'earliestRecAge')),
    latestRec: parseOffset(txt(age, 'latestRecAge')),
    max: parseOffset(txt(age, 'maxAge')),
  };
}

function mapIntervals(doseNode) {
  return kids(doseNode, 'interval')
    .filter(isInForce)
    .filter((interval) => interval.children.some((child) => child.text.trim()))
    .map((interval) => {
      let from;
      let mostRecentVaccines;
      if (txt(interval, 'fromPrevious') === 'Y') from = 'previous';
      else if (txt(interval, 'fromTargetDose')) from = { targetDose: Number(txt(interval, 'fromTargetDose')) };
      else if (txt(interval, 'fromMostRecent')) {
        from = 'mostRecent';
        mostRecentVaccines = cvxList(txt(interval, 'fromMostRecent'));
      } else if (txt(interval, 'fromRelevantObs')) {
        return null; // observation-based intervals belong to risk logic
      } else {
        throw new Error('Interval without a reference point');
      }
      return {
        from,
        mostRecentVaccines,
        absMin: parseOffset(txt(interval, 'absMinInt')),
        min: parseOffset(txt(interval, 'minInt')),
        earliestRec: parseOffset(txt(interval, 'earliestRecInt')),
        latestRec: parseOffset(txt(interval, 'latestRecInt')),
      };
    })
    .filter(Boolean);
}

function mapVaccineRefs(doseNode, tag) {
  // Empty <preferableVaccine/> placeholders appear in a few series; they carry no vaccine.
  return kids(doseNode, tag).filter((vaccine) => txt(vaccine, 'cvx')).map((vaccine) => ({
    vaccineId: txt(vaccine, 'cvx'),
    beginAge: parseOffset(txt(vaccine, 'beginAge')),
    endAge: parseOffset(txt(vaccine, 'endAge')),
    forecastVaccineType: tag === 'preferableVaccine' ? txt(vaccine, 'forecastVaccineType') === 'Y' : undefined,
  }));
}

const COMPARISONS = { 'greater than': 'greaterThan', 'less than': 'lessThan', 'equal to': 'equalTo' };

function mapCondition(condition) {
  const type = (txt(condition, 'conditionType') || '').toLowerCase();
  if (type === 'age') {
    return { type: 'age', beginAge: parseOffset(txt(condition, 'beginAge')), endAge: parseOffset(txt(condition, 'endAge')) };
  }
  if (type === 'interval') {
    return { type: 'interval', interval: parseOffset(txt(condition, 'interval')) };
  }
  if (type === 'completed series') {
    return { type: 'completedSeries', seriesGroups: (txt(condition, 'seriesGroups') || '').split(';').map((s) => s.trim()).filter(Boolean) };
  }
  if (type.startsWith('vaccine count by')) {
    const by = type === 'vaccine count by age' ? 'age' : type === 'vaccine count by date' ? 'date' : 'dateAndAge';
    const comparison = COMPARISONS[(txt(condition, 'doseCountLogic') || '').toLowerCase()];
    if (!comparison) throw new Error(`Unknown dose count logic "${txt(condition, 'doseCountLogic')}"`);
    return {
      type: 'vaccineCount',
      by,
      beginAge: parseOffset(txt(condition, 'beginAge')),
      endAge: parseOffset(txt(condition, 'endAge')),
      startDate: txt(condition, 'startDate'),
      endDate: txt(condition, 'endDate'),
      count: Number(txt(condition, 'doseCount')),
      comparison,
      doseType: (txt(condition, 'doseType') || '').toLowerCase() === 'valid' ? 'valid' : 'total',
      vaccineIds: cvxList(txt(condition, 'vaccineTypes')),
    };
  }
  throw new Error(`Unknown condition type "${txt(condition, 'conditionType')}"`);
}

const isNeverForecastSet = (set) => /never forecast/i.test(txt(set, 'setDescription') || '');

function mapSkips(doseNode) {
  let forecast = true;
  const rules = [];
  for (const skip of kids(doseNode, 'conditionalSkip')) {
    const context = (txt(skip, 'context') || '').toLowerCase();
    let sets = kids(skip, 'set').filter(isInForce);
    if (context === 'forecast' && sets.some(isNeverForecastSet)) {
      forecast = false;
      sets = sets.filter((set) => !isNeverForecastSet(set));
    }
    if (!sets.length) continue;
    rules.push({
      context,
      logic: (txt(skip, 'setLogic') || '').toLowerCase() === 'and' ? 'and' : 'or',
      sets: sets.map((set) => ({
        description: txt(set, 'setDescription') || '',
        logic: (txt(set, 'conditionLogic') || '').toLowerCase() === 'or' ? 'or' : 'and',
        conditions: kids(set, 'condition').map(mapCondition),
      })),
    });
  }
  return { forecast, rules };
}

function mapDose(doseNode, index) {
  const { forecast, rules } = mapSkips(doseNode);
  const label = txt(doseNode, 'doseNumber') || `Dose ${index + 1}`;
  return {
    doseNumber: Number((label.match(/\d+/) || [index + 1])[0]),
    label,
    age: mapAge(doseNode),
    intervals: mapIntervals(doseNode),
    preferableVaccines: mapVaccineRefs(doseNode, 'preferableVaccine'),
    allowableVaccines: mapVaccineRefs(doseNode, 'allowableVaccine'),
    skipRules: rules,
    recurring: txt(doseNode, 'recurringDose') === 'Yes',
    forecast,
  };
}

function mapSeries(seriesNode, includeRisk) {
  const type = txt(seriesNode, 'seriesType');
  if (type === 'Evaluation Only') return null;
  if (type === 'Risk' && !includeRisk) return null;
  const name = txt(seriesNode, 'seriesName');
  const select = kid(seriesNode, 'selectSeries');
  const groupName = txt(seriesNode, 'vaccineGroup');
  const vaccineGroup = VACCINE_GROUP_IDS[groupName];
  if (!vaccineGroup) throw new Error(`Unmapped CDSi vaccine group "${groupName}"`);
  const gender = (txt(seriesNode, 'requiredGender') || '').toLowerCase();
  return {
    id: `cdsi-${slugify(name)}`,
    name,
    vaccineGroup,
    antigens: [antigenId(txt(seriesNode, 'targetDisease'))],
    kind: type === 'Risk' ? 'risk' : 'standard',
    isDefault: txt(select, 'defaultSeries') === 'Yes',
    preference: Number(txt(select, 'seriesPreference') || 99),
    seriesGroup: txt(select, 'seriesGroup'),
    selection: {
      minAgeToStart: parseOffset(txt(select, 'minAgeToStart')),
      maxAgeToStart: parseOffset(txt(select, 'maxAgeToStart')),
      gender: gender === 'female' || gender === 'male' ? gender : undefined,
    },
    doses: kids(seriesNode, 'seriesDose').map(mapDose),
    sourceRef: name,
  };
}

function mapVaccines(scheduleRoot) {
  const map = kid(scheduleRoot, 'cvxToAntigenMap');
  return kids(map, 'cvxMap').map((entry) => ({
    id: txt(entry, 'cvx'),
    name: txt(entry, 'shortDescription') || txt(entry, 'cvx'),
    cvx: txt(entry, 'cvx'),
    antigens: kids(entry, 'association').map((association) => ({
      antigen: antigenId(txt(association, 'antigen')),
      beginAge: parseOffset(txt(association, 'associationBeginAge')),
      endAge: parseOffset(txt(association, 'associationEndAge')),
    })),
  }));
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const { xmlDir, origin } = resolveSource(args.source);
  const versionMatch = xmlDir.match(/Version\s+([\d.]+)/i);
  const sourceVersion = versionMatch ? versionMatch[1] : 'unknown';

  const scheduleRoot = kid(parseXml(fs.readFileSync(path.join(xmlDir, 'ScheduleSupportingData.xml'), 'utf8')), 'scheduleSupportingData');
  const vaccines = mapVaccines(scheduleRoot);

  const series = [];
  const antigenFiles = fs.readdirSync(xmlDir).filter((name) => /^AntigenSupportingData-.*\.xml$/.test(name)).sort();
  for (const file of antigenFiles) {
    const root = kid(parseXml(fs.readFileSync(path.join(xmlDir, file), 'utf8')), 'antigenSupportingData');
    for (const seriesNode of kids(root, 'series')) {
      const mapped = mapSeries(seriesNode, args.includeRisk);
      if (mapped) series.push(mapped);
    }
  }

  const usedAntigens = new Set(series.flatMap((s) => s.antigens));
  const usedGroups = new Set(series.map((s) => s.vaccineGroup));
  const document = {
    meta: {
      id: 'cdc-cdsi',
      title: 'CDC CDSi Supporting Data (ACIP schedules)',
      publisher: 'U.S. Centers for Disease Control and Prevention',
      sourceVersion,
      sourceUrl: SOURCE_PAGE,
      license: 'Public domain (U.S. Government work)',
      attribution: `Source: CDC Clinical Decision Support for Immunization (CDSi) Supporting Data, version ${sourceVersion}. Available at no charge from ${SOURCE_PAGE}. Use does not imply CDC endorsement.`,
      importedAt: new Date().toISOString(),
      importer: 'scripts/import-cdsi-schedules.js',
      notes: [
        args.includeRisk ? 'Standard and risk series imported.' : 'Only standard series imported (risk and evaluation-only series skipped).',
        'Immunity evidence, contraindications, indications, allowable intervals, inadvertent vaccines, live virus conflicts and seasonal recommendations are not imported.',
        `Imported from ${path.basename(origin)}.`,
      ],
    },
    antigens: ANTIGENS.filter((antigen) => usedAntigens.has(antigen.id)),
    vaccineGroups: VACCINE_GROUPS.filter((group) => usedGroups.has(group.id)),
    vaccines,
    series,
  };

  const target = writeScheduleDocument('cdc-cdsi.json', document);
  const doseCount = series.reduce((sum, s) => sum + s.doses.length, 0);
  console.log(`Wrote ${path.relative(process.cwd(), target)}: ${series.length} series, ${doseCount} doses, ${vaccines.length} vaccines (CDSi ${sourceVersion}).`);
}

main();
