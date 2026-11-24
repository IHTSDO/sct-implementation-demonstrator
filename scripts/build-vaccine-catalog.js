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

  const orderables = data.orderables.map((orderable) => ({
    code: orderable.code,
    display: displays.get(orderable.code),
    vaccineGroup: orderable.vaccineGroup,
    antigens: productAntigens.get(orderable.code) || [],
    sources: orderable.sources,
    note: orderable.note,
  }));
  const orderablesWithoutAntigens = orderables.filter((orderable) => !orderable.antigens.length);
  if (orderablesWithoutAntigens.length) {
    throw new Error(`Orderables not covered by any antigen: ${orderablesWithoutAntigens.map((o) => o.code).join(', ')}`);
  }

  const catalogProducts = products
    .map((product) => ({ code: product.code, display: product.display, antigens: productAntigens.get(product.code) }))
    .sort((a, b) => a.display.localeCompare(b.display));
  const unassigned = catalogProducts.filter((product) => !product.antigens.length);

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
      ],
    },
    antigens,
    products: catalogProducts.filter((product) => product.antigens.length),
    orderables,
    unassignedProducts: unassigned.map(({ code, display }) => ({ code, display })),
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
