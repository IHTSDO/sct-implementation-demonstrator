#!/usr/bin/env node
/**
 * Builds src/assets/immunization-schedules/vaccine-catalog.json: the SNOMED CT vaccine
 * catalog shared by every immunization schedule (CDC CDSi, WHO DAK).
 *
 * Run with:  npm run build:vaccine-catalog
 *            npm run build:vaccine-catalog -- --fhir https://other-server/fhir
 *            npm run build:vaccine-catalog -- --who-package /path/to/package.tgz
 *
 * Three coding levels, all anchored in SNOMED CT:
 *  - Vaccine product (Immunization.vaccineCode, orders): every concept in <<787859002
 *    |Vaccine product|, each with the antigens it protects against.
 *  - Antigen (what schedules count): our shared antigen id, linked to the SNOMED CT
 *    "antigen-containing vaccine product" grouper, the CDSi antigen name and the WHO SMART
 *    IMMZ.Z vaccine type (with the ICD-11 codes WHO lists for it).
 *  - Disease (FHIR targetDisease): a SNOMED CT disorder per antigen.
 *
 * Inputs:
 *  - scripts/data/immunization-antigens.json (curated antigen table and orderable products)
 *  - The terminology server (default: Implementation Demo SnowstormX). Requests are sent one
 *    at a time with a short pause, because the demo servers rate-limit bursts.
 *  - The WHO SMART Immunizations IG package (IMMZ.Z CodeSystem and vaccine-type ValueSets).
 *
 * Product membership is computed once here and committed, so the app never needs to expand
 * vaccine value sets at runtime.
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ANTIGENS, ASSETS_DIR } = require('./lib/immunization-schedule-common');

const DEFAULT_FHIR = 'https://implementation-demo.snomedtools.org/fhir';
const WHO_PACKAGE_URL = 'https://worldhealthorganization.github.io/smart-immunizations/package.tgz';
const DATA_FILE = path.join(__dirname, 'data', 'immunization-antigens.json');
const SNOMED = 'http://snomed.info/sct';
const ICD11 = 'http://id.who.int/icd/release/11/mms';
const IMMZ_Z = 'http://smart.who.int/immunizations/CodeSystem/IMMZ.Z';
const VACCINE_PRODUCT = '787859002';
const ADMINISTRATION = '33879002'; // |Administration of vaccine product to produce active immunity (procedure)|
const DIRECT_SUBSTANCE = '363701004';
const PAUSE_MS = 300;

function parseArgs(argv) {
  const args = { fhir: DEFAULT_FHIR, whoPackage: undefined };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--fhir') args.fhir = argv[++i].replace(/\/$/, '');
    else if (argv[i] === '--who-package') args.whoPackage = argv[++i];
    else throw new Error(`Unknown argument ${argv[i]}`);
  }
  return args;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function expandEcl(fhir, ecl, count = 1000) {
  const params = new URLSearchParams({ url: `${SNOMED}?fhir_vs=ecl/${ecl}`, count: String(count) });
  for (let attempt = 1; attempt <= 3; attempt++) {
    await sleep(PAUSE_MS * attempt);
    const response = await fetch(`${fhir}/ValueSet/$expand?${params}`, { headers: { Accept: 'application/fhir+json', 'Accept-Language': 'en' } });
    if (response.ok) {
      const body = await response.json();
      const expansion = body.expansion || {};
      if ((expansion.total || 0) > (expansion.contains || []).length) {
        throw new Error(`Expansion of ${ecl} truncated (${expansion.total} > ${expansion.contains.length})`);
      }
      const version = (expansion.parameter || []).find((p) => p.name === 'version');
      return { concepts: expansion.contains || [], version: version && (version.valueUri || version.valueString) };
    }
    if (attempt === 3) throw new Error(`Expansion of ${ecl} failed: HTTP ${response.status}`);
  }
  return { concepts: [] };
}

// ---------------------------------------------------------------------------
// WHO IMMZ.Z vaccine types
// ---------------------------------------------------------------------------

function loadWhoVaccineTypes(packagePath) {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'who-immz-'));
  let tgz = packagePath;
  if (!tgz) {
    tgz = path.join(workDir, 'package.tgz');
    console.log(`Downloading ${WHO_PACKAGE_URL}`);
    execFileSync('curl', ['-fsSL', '-o', tgz, WHO_PACKAGE_URL], { stdio: 'inherit' });
  }
  execFileSync('tar', ['-xzf', tgz, '-C', workDir]);
  const dir = path.join(workDir, 'package');
  const version = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version;
  const codeSystem = JSON.parse(fs.readFileSync(path.join(dir, 'CodeSystem-IMMZ.Z.json'), 'utf8'));
  const types = new Map();
  for (const concept of codeSystem.concept || []) {
    const entry = { code: concept.code, display: concept.display, icd11: [], snomed: [] };
    const valueSetFile = path.join(dir, `ValueSet-IMMZ.Z.${concept.code}.json`);
    if (fs.existsSync(valueSetFile)) {
      const valueSet = JSON.parse(fs.readFileSync(valueSetFile, 'utf8'));
      for (const include of (valueSet.compose && valueSet.compose.include) || []) {
        const codes = (include.concept || []).map((c) => ({ system: include.system, code: c.code, display: c.display }));
        if (include.system === ICD11) entry.icd11.push(...codes);
        if (include.system === SNOMED) entry.snomed.push(...codes);
      }
    }
    types.set(concept.code, entry);
  }
  return { version, types };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// CVX (CDSi vaccine types) to SNOMED CT products
// ---------------------------------------------------------------------------

const CDSI_FILE = path.join(ASSETS_DIR, 'cdc-cdsi.json');

/** Counts the serotypes or types listed in a name ("6, 11, 16 and 18" -> 4). */
function listCount(text) {
  return text ? text.split(/,|\band\b/).map((t) => t.trim()).filter((t) => /^(de-o-acetylated )?\d+[a-z]?$/i.test(t)).length : 0;
}

/**
 * Qualifiers that tell vaccines with the same antigens apart, read from a CVX short
 * description or a SNOMED CT product name. A qualifier missing on one side is unknown and
 * never conflicts, so a generic product ("Human poliovirus antigen only") fits every polio
 * CVX, while "Inactivated whole Human poliovirus" fits IPV and not OPV.
 */
function qualifiers(name, kind) {
  const n = name.toLowerCase();
  const q = {};
  if (kind === 'cvx') {
    if (/\bdtap|\btdap|acellular/.test(n)) q.pertussis = 'acellular';
    else if (/\bdtp\b/.test(n)) q.pertussis = 'whole-cell';
    if (/\btdap\b|\btd\b|td \(adult|td\(adult|adult use/.test(n)) q.diphtheriaDose = 'low';
    else if (/\bdt\b|\bdtap\b|\bdtp\b|dt \(pediatric/.test(n)) q.diphtheriaDose = 'full';
    if (/\blive\b|\bopv\b|intranasal|\bnasal\b|\blaiv\b|attenuated|\bmmr|varicella|rotavirus|zoster live|\bmeasles\b|\bmumps\b|\brubella\b/.test(n)) q.live = 'live';
    else if (/\bipv\b|inactivated|split|subunit|recombinant|mrna|conjugate|polysaccharide|toxoid|\bhep b|\bhep a/.test(n)) q.live = 'inactivated';
    if (/mab|monoclonal|nirsevimab|clesrovimab/.test(n)) q.platform = 'antibody';
    else if (/mrna/.test(n)) q.platform = 'mrna';
    else if (/vector|chadox|ad26/.test(n)) q.platform = 'vector';
    else if (/subunit|protein|nanoparticle|recombinant|rsvpref/.test(n)) q.platform = 'protein';
    const pcv = n.match(/pcv ?(\d+)/) || n.match(/ppv ?(\d+)|ppsv ?(\d+)/);
    if (pcv) q.serotypes = Number(pcv[1] || pcv[2]);
    if (/ppv|ppsv|pneumococcal polysaccharide/.test(n)) q.conjugate = 'no';
    else if (/conjugate/.test(n)) q.conjugate = 'yes';
    if (/bivalent/.test(n) && /hpv/.test(n)) q.hpvTypes = 2;
    if (/quadrivalent/.test(n) && /hpv/.test(n)) q.hpvTypes = 4;
    if (/hpv9/.test(n)) q.hpvTypes = 9;
    if (/rotavirus, pentavalent/.test(n)) q.rotaValency = 5;
    if (/rotavirus, monovalent/.test(n)) q.rotaValency = 1;
    if (/^opv$|opv,? trivalent/.test(n)) q.opvSerotypes = 3;
    if (/opv bivalent/.test(n)) q.opvSerotypes = 2;
    if (/mcv4|acwy|groups a, c, y, w/.test(n)) q.menGroups = 'ACWY';
    else if (/meningococcal c conjugate/.test(n)) q.menGroups = 'C';
    if (/hep b, adult|dialysis/.test(n)) q.hepbForm = 'adult';
    else if (/hep b, adolescent or pediatric|hep b, adolescent\/high risk infant/.test(n)) q.hepbForm = 'pediatric';
    else if (/3-antigen/.test(n)) q.hepbForm = '3-antigen';
  } else {
    if (/acellular/.test(n)) q.pertussis = 'acellular';
    else if (/whole cell/.test(n)) q.pertussis = 'whole-cell';
    if (/corynebacterium/.test(n) && /low dose corynebacterium|\badult\b/.test(n)) q.diphtheriaDose = 'low';
    else if (/corynebacterium/.test(n) && /p(a)?ediatric/.test(n)) q.diphtheriaDose = 'full';
    if (/live attenuated|\blive\b/.test(n)) q.live = 'live';
    else if (/inactivated|messenger|mrna|recombinant|conjugated|polysaccharide|subunit|toxoid|surface antigen/.test(n)) q.live = 'inactivated';
    if (/mrna|messenger/.test(n)) q.platform = 'mrna';
    else if (/viral vector|non-replicating/.test(n)) q.platform = 'vector';
    else if (/dna plasmid/.test(n)) q.platform = 'dna';
    else if (/inactivated whole sars-cov-2/.test(n)) q.platform = 'whole-virus';
    else if (/recombinant|virus-like particle|spike protein/.test(n)) q.platform = 'protein';
    const danish = n.match(/danish serotype (.+?) capsular/);
    if (danish) q.serotypes = listCount(danish[1].replace(/,? and /g, ', '));
    if (/unconjugated/.test(n)) q.conjugate = 'no';
    else if (/conjugated/.test(n)) q.conjugate = 'yes';
    const hpv = n.match(/human papillomavirus ([\d, and]+) antigens/);
    if (hpv) q.hpvTypes = listCount(hpv[1].replace(/,? and /g, ', '));
    if (/pentavalent rotavirus/.test(n)) q.rotaValency = 5;
    if (/poliovirus serotypes? 1 and 3/.test(n)) q.opvSerotypes = 2;
    if (/poliovirus serotype 1, 2 and 3/.test(n)) q.opvSerotypes = 3;
    if (/serogroup a, c, w135? ?,? ?and y/.test(n) && !/serogroup a, b/.test(n)) q.menGroups = 'ACWY';
    else if (/serogroup c (only|capsular)/.test(n)) q.menGroups = 'C';
    else if (/serogroup a (antigen only|capsular)/.test(n)) q.menGroups = 'A';
    if (/high dose/.test(n) && /hepatitis b/.test(n)) q.hepbForm = 'adult';
    else if (/p(a)?ediatric/.test(n) && /hepatitis b/.test(n)) q.hepbForm = 'pediatric';
    else if (/3 antigen hepatitis b/.test(n)) q.hepbForm = '3-antigen';
  }
  return q;
}

/** Same antigens, no contradicting qualifier. Exact when the product carries every CVX qualifier. */
function cvxProductMatch(cvxQ, productQ) {
  for (const key of Object.keys(cvxQ)) {
    if (productQ[key] !== undefined && productQ[key] !== cvxQ[key]) return null;
  }
  if (cvxQ.platform === 'antibody') return null;
  const exact = Object.keys(cvxQ).every((key) => productQ[key] === cvxQ[key]);
  return { exact };
}

function buildCvxMap(products) {
  if (!fs.existsSync(CDSI_FILE)) return [];
  const cdsi = JSON.parse(fs.readFileSync(CDSI_FILE, 'utf8'));
  const setKey = (ids) => [...new Set(ids)].sort().join('+');
  const bySet = new Map();
  for (const product of products) {
    if (!product.antigens.length) continue;
    const key = setKey(product.antigens);
    bySet.set(key, [...(bySet.get(key) || []), { ...product, q: qualifiers(product.display, 'snomed') }]);
  }
  return cdsi.vaccines.map((vaccine) => {
    const antigens = vaccine.antigens.map((a) => a.antigen);
    const cvxQ = qualifiers(vaccine.name, 'cvx');
    const matches = (bySet.get(setKey(antigens)) || [])
      .map((product) => ({ product, match: cvxProductMatch(cvxQ, product.q) }))
      .filter((m) => m.match)
      .sort((a, b) => Number(b.match.exact) - Number(a.match.exact) || a.product.display.localeCompare(b.product.display));
    return {
      cvx: vaccine.cvx,
      name: vaccine.name,
      // How many qualifiers the CVX states: a specific product maps back to its most specific type.
      specificity: Object.keys(cvxQ).length,
      products: matches.map((m) => ({ code: m.product.code, exact: m.match.exact })),
    };
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  const who = loadWhoVaccineTypes(args.whoPackage);
  const antigenNames = new Map(ANTIGENS.map((antigen) => [antigen.id, antigen.name]));

  for (const antigen of data.antigens) {
    if (!antigenNames.has(antigen.id)) throw new Error(`Unknown antigen id ${antigen.id}`);
    if (antigen.whoVaccineType && !who.types.has(antigen.whoVaccineType)) {
      throw new Error(`WHO vaccine type ${antigen.whoVaccineType} (${antigen.id}) not in IMMZ.Z ${who.version}`);
    }
  }

  // 1. Every curated SNOMED CT code must be active. Codes are checked in small batches
  //    because the server rejects very long ECL disjunctions.
  const curatedCodes = [...new Set([
    ...data.antigens.flatMap((antigen) => [antigen.vaccineGrouper, antigen.targetDisease]),
    ...data.orderables.map((orderable) => orderable.code),
  ])];
  const displays = new Map();
  for (let i = 0; i < curatedCodes.length; i += 30) {
    const { concepts } = await expandEcl(args.fhir, curatedCodes.slice(i, i + 30).join(' OR '));
    concepts.forEach((concept) => displays.set(concept.code, concept.display));
  }
  const missing = curatedCodes.filter((code) => !displays.has(code));
  if (missing.length) throw new Error(`Inactive or unknown SNOMED CT codes: ${missing.join(', ')}`);

  // 2. All vaccine products.
  const { concepts: products, version: snomedVersion } = await expandEcl(args.fhir, `<<${VACCINE_PRODUCT}`);
  const productAntigens = new Map(products.map((product) => [product.code, []]));

  // 3. Product membership per antigen, one expansion at a time.
  const antigens = [];
  for (const antigen of data.antigens) {
    const ecl = antigen.vaccineEcl || `<<${antigen.vaccineGrouper}`;
    const { concepts } = await expandEcl(args.fhir, ecl);
    for (const concept of concepts) {
      if (!productAntigens.has(concept.code)) {
        throw new Error(`${concept.code} from ${antigen.id} is not a vaccine product`);
      }
      productAntigens.get(concept.code).push(antigen.id);
    }
    const whoType = antigen.whoVaccineType ? who.types.get(antigen.whoVaccineType) : undefined;
    antigens.push({
      id: antigen.id,
      name: antigenNames.get(antigen.id),
      vaccineGrouper: { system: SNOMED, code: antigen.vaccineGrouper, display: displays.get(antigen.vaccineGrouper) },
      vaccineEcl: ecl,
      eclNote: antigen.eclNote,
      productCount: concepts.length,
      targetDisease: { system: SNOMED, code: antigen.targetDisease, display: displays.get(antigen.targetDisease) },
      cdsiAntigen: antigen.cdsiAntigen,
      whoVaccineType: whoType ? { system: IMMZ_Z, code: whoType.code, display: whoType.display } : undefined,
      icd11: whoType ? whoType.icd11 : [],
    });
    process.stdout.write(`  ${antigen.id}: ${concepts.length} products\n`);
  }

  // 4. Cross-check: SNOMED codes WHO lists for a vaccine type should fall in our antigen's product set.
  const whoMismatches = [];
  for (const antigen of data.antigens.filter((a) => a.whoVaccineType)) {
    for (const coding of who.types.get(antigen.whoVaccineType).snomed) {
      const covered = productAntigens.has(coding.code) && productAntigens.get(coding.code).includes(antigen.id);
      if (!covered) whoMismatches.push({ whoVaccineType: antigen.whoVaccineType, antigen: antigen.id, snomed: coding.code, display: coding.display });
    }
  }

  // 5. The administration procedure for each orderable product, used as ServiceRequest.code:
  //    procedures whose direct substance is the product, preferring the plain one over
  //    "first dose" or "booster" variants. Falls back to the generic vaccination procedure.
  const administrations = new Map();
  for (const orderable of data.orderables) {
    const { concepts } = await expandEcl(args.fhir, `<<${ADMINISTRATION} : ${DIRECT_SUBSTANCE} = ${orderable.code}`, 50);
    const plain = concepts.filter((c) => !/\b(dose|booster)\b/i.test(c.display)).sort((a, b) => a.display.length - b.display.length)[0];
    if (plain) administrations.set(orderable.code, { system: SNOMED, code: plain.code, display: plain.display });
  }
  const { concepts: [generic] } = await expandEcl(args.fhir, ADMINISTRATION);

  const orderables = data.orderables.map((orderable) => ({
    code: orderable.code,
    display: displays.get(orderable.code),
    vaccineGroup: orderable.vaccineGroup,
    antigens: productAntigens.get(orderable.code) || [],
    sources: orderable.sources,
    note: orderable.note,
    administration: administrations.get(orderable.code) || { system: SNOMED, code: generic.code, display: generic.display },
  }));
  const orderablesWithoutAntigens = orderables.filter((orderable) => !orderable.antigens.length);
  if (orderablesWithoutAntigens.length) {
    throw new Error(`Orderables not covered by any antigen: ${orderablesWithoutAntigens.map((o) => o.code).join(', ')}`);
  }

  // Products of a newer International Edition release than the server holds, with their
  // antigens verified against that release. The server's own answer wins once it has them.
  const known = new Set(products.map((product) => product.code));
  const extras = (data.extraProducts || []).filter((extra) => !known.has(extra.code));
  for (const extra of extras) {
    const unknown = extra.antigens.filter((id) => !antigenNames.has(id));
    if (unknown.length) throw new Error(`Extra product ${extra.code} has unknown antigens: ${unknown.join(', ')}`);
  }

  const catalogProducts = [
    ...products.map((product) => ({ code: product.code, display: product.display, antigens: productAntigens.get(product.code) })),
    ...extras.map((extra) => ({ code: extra.code, display: extra.display, antigens: extra.antigens, release: data.extraProductsRelease })),
  ].sort((a, b) => a.display.localeCompare(b.display));
  catalogProducts.forEach((product) => {
    // "X antigen-containing vaccine product" is a grouper; "containing only" names a real product.
    if (/-containing\b/i.test(product.display)) product.grouper = true;
  });
  const unassigned = catalogProducts.filter((product) => !product.antigens.length);

  const cvx = buildCvxMap(catalogProducts);

  const catalog = {
    meta: {
      title: 'SNOMED CT vaccine catalog for immunization schedules',
      snomedVersion: snomedVersion || 'unknown',
      terminologyServer: args.fhir,
      whoImmunizationsIgVersion: who.version,
      builtAt: new Date().toISOString(),
      builder: 'scripts/build-vaccine-catalog.js',
      notes: [
        'Product-to-antigen membership comes from the SNOMED CT concept model (antigen-containing vaccine product groupers), plus the ECL refinements in scripts/data/immunization-antigens.json.',
        'ICD-11 codes and WHO vaccine types come from the WHO SMART Immunizations IG (IMMZ.Z ValueSets).',
        `${unassigned.length} vaccine products are not linked to any schedule antigen (listed in unassignedProducts).`,
        ...(extras.length ? [`${extras.length} products come from ${data.extraProductsRelease} (newer than the server's release), with antigens verified against that release.`] : []),
      ],
    },
    antigens,
    products: catalogProducts.filter((product) => product.antigens.length),
    orderables,
    cvx,
    unassignedProducts: unassigned.map(({ code, display, release }) => (release ? { code, display, release } : { code, display })),
    whoSnomedCrossCheck: whoMismatches,
  };

  fs.mkdirSync(ASSETS_DIR, { recursive: true });
  const target = path.join(ASSETS_DIR, 'vaccine-catalog.json');
  fs.writeFileSync(target, JSON.stringify(catalog, null, 1) + '\n');
  console.log(`Wrote ${path.relative(process.cwd(), target)}: ${antigens.length} antigens, ${catalog.products.length} products, ${orderables.length} orderables, ${unassigned.length} unassigned, ${whoMismatches.length} WHO SNOMED codes outside our sets (SNOMED ${snomedVersion}).`);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
