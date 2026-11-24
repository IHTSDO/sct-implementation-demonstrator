/**
 * Shared helpers for the immunization schedule importers
 * (import-cdsi-schedules.js, import-who-dak-schedules.js).
 *
 * Both importers write the ScheduleDocument shape defined in
 * src/app/benefits-demo/immunizations/immunization-schedule.model.ts, using the same
 * antigen and vaccine group ids so the calendar can switch sources without remapping.
 */

const fs = require('fs');
const path = require('path');

const ASSETS_DIR = path.join(__dirname, '..', '..', 'src', 'assets', 'immunization-schedules');

/** Canonical antigens, in the order the calendar lists them. */
const ANTIGENS = [
  { id: 'tuberculosis', name: 'Tuberculosis (BCG)' },
  { id: 'hepb', name: 'Hepatitis B' },
  { id: 'polio', name: 'Polio' },
  { id: 'diphtheria', name: 'Diphtheria' },
  { id: 'tetanus', name: 'Tetanus' },
  { id: 'pertussis', name: 'Pertussis' },
  { id: 'hib', name: 'Haemophilus influenzae type b' },
  { id: 'pneumococcal', name: 'Pneumococcal' },
  { id: 'rotavirus', name: 'Rotavirus' },
  { id: 'measles', name: 'Measles' },
  { id: 'mumps', name: 'Mumps' },
  { id: 'rubella', name: 'Rubella' },
  { id: 'varicella', name: 'Varicella' },
  { id: 'hepa', name: 'Hepatitis A' },
  { id: 'hpv', name: 'Human papillomavirus' },
  { id: 'meningococcal', name: 'Meningococcal (ACWY)' },
  { id: 'meningococcal-b', name: 'Meningococcal B' },
  { id: 'influenza', name: 'Influenza' },
  { id: 'covid-19', name: 'COVID-19' },
  { id: 'rsv', name: 'Respiratory syncytial virus' },
  { id: 'zoster', name: 'Herpes zoster' },
  { id: 'yellow-fever', name: 'Yellow fever' },
  { id: 'japanese-encephalitis', name: 'Japanese encephalitis' },
  { id: 'tbe', name: 'Tick-borne encephalitis' },
  { id: 'typhoid', name: 'Typhoid' },
  { id: 'cholera', name: 'Cholera' },
  { id: 'rabies', name: 'Rabies' },
  { id: 'dengue', name: 'Dengue' },
  { id: 'malaria', name: 'Malaria' },
  { id: 'chikungunya', name: 'Chikungunya' },
  { id: 'ebola', name: 'Ebola' },
  { id: 'orthopoxvirus', name: 'Mpox / smallpox (orthopoxvirus)' },
];

/** Canonical vaccine groups (calendar rows), in display order. */
const VACCINE_GROUPS = [
  { id: 'bcg', name: 'BCG', antigens: ['tuberculosis'] },
  { id: 'hepb', name: 'Hepatitis B', antigens: ['hepb'] },
  { id: 'polio', name: 'Polio', antigens: ['polio'] },
  { id: 'dtp', name: 'DTP / Td', antigens: ['diphtheria', 'tetanus', 'pertussis'] },
  { id: 'hib', name: 'Hib', antigens: ['hib'] },
  { id: 'pneumococcal', name: 'Pneumococcal', antigens: ['pneumococcal'] },
  { id: 'rotavirus', name: 'Rotavirus', antigens: ['rotavirus'] },
  { id: 'mmr', name: 'Measles, mumps, rubella', antigens: ['measles', 'mumps', 'rubella'] },
  { id: 'varicella', name: 'Varicella', antigens: ['varicella'] },
  { id: 'hepa', name: 'Hepatitis A', antigens: ['hepa'] },
  { id: 'hpv', name: 'HPV', antigens: ['hpv'] },
  { id: 'meningococcal', name: 'Meningococcal ACWY', antigens: ['meningococcal'] },
  { id: 'meningococcal-b', name: 'Meningococcal B', antigens: ['meningococcal-b'] },
  { id: 'influenza', name: 'Influenza', antigens: ['influenza'] },
  { id: 'covid-19', name: 'COVID-19', antigens: ['covid-19'] },
  { id: 'rsv', name: 'RSV', antigens: ['rsv'] },
  { id: 'zoster', name: 'Zoster', antigens: ['zoster'] },
  { id: 'yellow-fever', name: 'Yellow fever', antigens: ['yellow-fever'] },
  { id: 'japanese-encephalitis', name: 'Japanese encephalitis', antigens: ['japanese-encephalitis'] },
  { id: 'tbe', name: 'Tick-borne encephalitis', antigens: ['tbe'] },
  { id: 'typhoid', name: 'Typhoid', antigens: ['typhoid'] },
  { id: 'cholera', name: 'Cholera', antigens: ['cholera'] },
  { id: 'rabies', name: 'Rabies', antigens: ['rabies'] },
  { id: 'dengue', name: 'Dengue', antigens: ['dengue'] },
  { id: 'malaria', name: 'Malaria', antigens: ['malaria'] },
  { id: 'chikungunya', name: 'Chikungunya', antigens: ['chikungunya'] },
  { id: 'ebola', name: 'Ebola', antigens: ['ebola'] },
  { id: 'orthopoxvirus', name: 'Mpox / smallpox', antigens: ['orthopoxvirus'] },
].map((group, index) => ({ ...group, displayOrder: index + 1 }));

const UNIT_KEYS = {
  year: 'years', years: 'years',
  month: 'months', months: 'months',
  week: 'weeks', weeks: 'weeks',
  day: 'days', days: 'days',
  hour: 'hours', hours: 'hours',
};

/**
 * Parses "12 months - 4 days", "6 years + 4 weeks", "1 year" into a signed Offset.
 * Returns undefined for empty input and throws for anything it does not understand,
 * so a new source format fails loudly instead of producing a wrong schedule.
 */
function parseOffset(text) {
  if (text === undefined || text === null) return undefined;
  const source = String(text).trim();
  if (!source) return undefined;
  const offset = {};
  const termPattern = /([+-]?)\s*(\d+(?:\.\d+)?)\s*([a-zA-Z]+)/g;
  let consumed = '';
  let match;
  while ((match = termPattern.exec(source)) !== null) {
    const unit = UNIT_KEYS[match[3].toLowerCase()];
    if (!unit) throw new Error(`Unknown unit "${match[3]}" in offset "${source}"`);
    const value = Number(match[2]) * (match[1] === '-' ? -1 : 1);
    offset[unit] = (offset[unit] || 0) + value;
    consumed += match[0];
  }
  if (consumed.replace(/\s+/g, '') !== source.replace(/\s+/g, '')) {
    throw new Error(`Could not parse offset "${source}"`);
  }
  return offset;
}

function slugify(text) {
  return String(text)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Optional members dropped when empty; every other array or object is always written. */
const DROP_WHEN_EMPTY = new Set(['unresolved', 'notes', 'mostRecentVaccines', 'vaccineIds']);

/** Drops undefined values and empty optional members so the committed JSON stays small. */
function compact(value) {
  if (Array.isArray(value)) return value.map(compact);
  if (value && typeof value === 'object') {
    const result = {};
    for (const [key, child] of Object.entries(value)) {
      const cleaned = compact(child);
      if (cleaned === undefined) continue;
      if (Array.isArray(cleaned) && cleaned.length === 0 && DROP_WHEN_EMPTY.has(key)) continue;
      result[key] = cleaned;
    }
    return result;
  }
  return value;
}

function writeScheduleDocument(fileName, document) {
  fs.mkdirSync(ASSETS_DIR, { recursive: true });
  const target = path.join(ASSETS_DIR, fileName);
  fs.writeFileSync(target, JSON.stringify(compact(document), null, 1) + '\n');
  return target;
}

module.exports = {
  ANTIGENS,
  VACCINE_GROUPS,
  ASSETS_DIR,
  parseOffset,
  slugify,
  compact,
  writeScheduleDocument,
};
