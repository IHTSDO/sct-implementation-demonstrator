// Screenshots of the running demonstrator (http://localhost:4200) for the scenes.
// Usage: node videos/openehr-demonstrator/capture.js
const { chromium } = require('playwright');
const path = require('path');
const BASE = process.env.DEMO_URL || 'http://localhost:4200/#/openehr';
const OUT = path.join(__dirname, 'shots');

(async () => {
  require('fs').mkdirSync(OUT, { recursive: true });
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2 });
  let p;

  // A fresh tab per shot: moving on inside one tab closes the app's licence dialog, which counts as declining it.
  async function shot(name, url, { scrollTo, before } = {}) {
    if (p) await p.close();
    p = await ctx.newPage();
    await p.goto(BASE + url);
    await p.waitForLoadState('networkidle');
    await p.waitForTimeout(1500);
    // Hide the app's start-up dialogs (licence, cookies) without answering them: screenshots only.
    await p.addStyleTag({ content: '.cdk-overlay-container .cdk-global-overlay-wrapper, .cdk-overlay-backdrop { display: none !important; } body { overflow: auto !important; } html.cdk-global-scrollblock { position: static !important; overflow-y: auto !important; top: auto !important; }' });
    if (scrollTo) {
      await p.waitForFunction((sel) => !!document.querySelector(sel), scrollTo, { timeout: 15000 }).catch(() => {});
      const found = await p.evaluate((sel) => {
        // The dialog locks page scrolling; release the lock (the dialog itself stays unanswered and hidden).
        document.documentElement.classList.remove('cdk-global-scrollblock');
        document.documentElement.style.top = '';
        const el = document.querySelector(sel);
        if (!el) return false;
        window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 90);
        return true;
      }, scrollTo);
      if (!found) console.warn('not found:', scrollTo);
    }
    if (before) await before();
    await p.waitForTimeout(600);
    await p.screenshot({ path: path.join(OUT, name + '.png') });
    console.log('shot', name);
  }

  await shot('home', '');
  await shot('scenarios', '', { scrollTo: '#scenarios-title' });
  await shot('screen', '/scenarios/vital-signs?panel=screen', { scrollTo: '.switcher' });
  await shot('valuesets', '/scenarios/vital-signs?panel=model&tab=valuesets', { scrollTo: '.vs-patterns' });
  await shot('form', '/scenarios/vital-signs?panel=model&tab=form', {
    scrollTo: 'app-openehr-template-form',
    before: async () => {
      const box = p.locator('input[placeholder="Clinical interpretation"]').first();
      await box.click();
      await box.pressSequentially('hypertension', { delay: 40 });
      await p.waitForTimeout(2500);
    },
  });
  await shot('flow', '/scenarios/vital-signs?panel=flow', { scrollTo: '.grid.head' });
  await shot('bindings', '/bindings', { scrollTo: '.bind-pair' });
  await b.close();
})();
