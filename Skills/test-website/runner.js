const { chromium } = require('@playwright/test');
const fs = require('fs');
const path = require('path');

async function runExploratoryTest(url) {
  const results = {
    url,
    timestamp: new Date().toISOString(),
    pageInfo: {},
    headings: {},
    navigation: [],
    forms: [],
    links: { total: 0, internal: [], external: [], broken: [] },
    images: { total: 0, withoutAlt: [] },
    consoleErrors: [],
    screenshot: null,
    performance: {}
  };

  const browser = await chromium.launch({
    headless: false,
    slowMo: 400,
    args: ['--start-maximized']
  });
  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36',
    viewport: null
  });
  const page = await context.newPage();

  page.on('console', msg => {
    if (msg.type() === 'error') results.consoleErrors.push(msg.text());
  });

  // Navigate to URL
  const startTime = Date.now();
  try {
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    results.performance.loadTimeMs = Date.now() - startTime;
    results.pageInfo.httpStatus = response ? response.status() : null;
    results.pageInfo.status = 'loaded';
  } catch (e) {
    results.pageInfo.status = 'failed';
    results.pageInfo.error = e.message;
    await browser.close();
    console.log(JSON.stringify(results, null, 2));
    return;
  }

  // Wait for JS-heavy pages
  await page.waitForTimeout(1500);

  // Visually highlight what we're inspecting
  async function highlight(selector, label) {
    try {
      await page.evaluate(({ sel, lbl }) => {
        const els = document.querySelectorAll(sel);
        els.forEach(el => {
          el.style.outline = '3px solid #6366f1';
          el.style.outlineOffset = '2px';
          el.style.transition = 'outline 0.3s';
        });
        // Show label overlay
        const tag = document.createElement('div');
        tag.textContent = lbl;
        tag.style.cssText = 'position:fixed;top:12px;right:12px;background:#6366f1;color:#fff;padding:6px 14px;border-radius:6px;font-size:13px;font-family:sans-serif;z-index:999999;pointer-events:none;';
        tag.id = '__agent_label__';
        document.getElementById('__agent_label__')?.remove();
        document.body.appendChild(tag);
      }, { sel: selector, lbl: label });
      await page.waitForTimeout(800);
      await page.evaluate(sel => {
        document.querySelectorAll(sel).forEach(el => {
          el.style.outline = '';
          el.style.outlineOffset = '';
        });
      }, selector);
    } catch {}
  }

  // Page meta info
  await highlight('title, meta', '🔍 Checking page meta info...');
  results.pageInfo.title = await page.title();
  results.pageInfo.finalUrl = page.url();
  results.pageInfo.metaDescription = await page
    .$eval('meta[name="description"]', el => el.content)
    .catch(() => null);
  results.pageInfo.metaKeywords = await page
    .$eval('meta[name="keywords"]', el => el.content)
    .catch(() => null);
  results.pageInfo.hasViewport = await page
    .$eval('meta[name="viewport"]', el => el.content)
    .catch(() => null);

  // Headings
  await highlight('h1', '🔍 Scanning H1 headings...');
  await highlight('h2', '🔍 Scanning H2 headings...');
  await highlight('h3', '🔍 Scanning H3 headings...');
  for (const tag of ['h1', 'h2', 'h3']) {
    results.headings[tag] = await page
      .$$eval(tag, els => els.map(el => el.innerText.trim()).filter(Boolean))
      .catch(() => []);
  }

  // Navigation links
  await highlight('nav, header', '🔍 Inspecting navigation...');
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
  await page.waitForTimeout(600);
  results.navigation = await page
    .$$eval('nav a, header a, [role="navigation"] a', els =>
      els.map(el => ({ text: el.innerText.trim(), href: el.href })).filter(l => l.href)
    )
    .catch(() => []);

  // All links
  await highlight('a[href]', '🔍 Collecting all links...');
  const allLinks = await page
    .$$eval('a[href]', els =>
      els.map(el => ({ text: el.innerText.trim().slice(0, 80), href: el.href })).filter(l => l.href)
    )
    .catch(() => []);

  results.links.total = allLinks.length;
  const origin = new URL(url).origin;
  results.links.internal = allLinks
    .filter(l => l.href.startsWith(origin))
    .slice(0, 20);
  results.links.external = allLinks
    .filter(l => !l.href.startsWith(origin) && l.href.startsWith('http'))
    .slice(0, 10);

  // Check up to 15 links for broken status
  await highlight('a[href]', '🔍 Checking links for broken status...');
  const linksToCheck = allLinks.filter(l => l.href.startsWith('http')).slice(0, 15);
  for (const link of linksToCheck) {
    try {
      const res = await context.request.get(link.href, { timeout: 8000 });
      if (!res.ok()) {
        results.links.broken.push({ text: link.text, href: link.href, status: res.status() });
      }
    } catch (e) {
      results.links.broken.push({ text: link.text, href: link.href, error: 'unreachable' });
    }
  }

  // Forms
  await highlight('form', '🔍 Inspecting forms...');
  await page.evaluate(() => {
    const form = document.querySelector('form');
    if (form) form.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  await page.waitForTimeout(800);
  results.forms = await page
    .$$eval('form', forms =>
      forms.map(form => ({
        action: form.action || null,
        method: (form.method || 'GET').toUpperCase(),
        fields: Array.from(form.querySelectorAll('input, select, textarea')).map(f => ({
          type: f.tagName === 'TEXTAREA' ? 'textarea' : f.tagName === 'SELECT' ? 'select' : f.type,
          name: f.name || null,
          placeholder: f.placeholder || null,
          required: f.required
        }))
      }))
    )
    .catch(() => []);

  // Images
  await highlight('img', '🔍 Checking images for alt text...');
  await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight / 2, behavior: 'smooth' }));
  await page.waitForTimeout(600);
  const totalImages = await page.$$eval('img', imgs => imgs.length).catch(() => 0);
  const imgsWithoutAlt = await page
    .$$eval('img', imgs =>
      imgs.filter(img => !img.alt || img.alt.trim() === '').map(img => img.src.slice(0, 120))
    )
    .catch(() => []);
  results.images.total = totalImages;
  results.images.withoutAlt = imgsWithoutAlt;

  // Screenshot
  const screenshotDir = path.join(__dirname, 'screenshots');
  if (!fs.existsSync(screenshotDir)) fs.mkdirSync(screenshotDir, { recursive: true });
  const screenshotFile = `screenshot_${Date.now()}.png`;
  const screenshotPath = path.join(screenshotDir, screenshotFile);
  await page.screenshot({ path: screenshotPath, fullPage: false });
  results.screenshot = screenshotPath;

  await browser.close();
  console.log(JSON.stringify(results, null, 2));
}

const url = process.argv[2];
if (!url) {
  console.error(JSON.stringify({ error: 'No URL provided. Usage: node runner.js <url>' }));
  process.exit(1);
}

runExploratoryTest(url).catch(err => {
  console.error(JSON.stringify({ error: err.message }));
  process.exit(1);
});
