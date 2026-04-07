const express = require('express');
const { spawn } = require('child_process');
const { chromium } = require('@playwright/test');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.post('/test', (req, res) => {
  const { url } = req.body;
  if (!url) return res.status(400).json({ error: 'URL is required' });

  const runnerPath = path.join(__dirname, 'Skills', 'test-website', 'runner.js');
  const child = spawn('node', [runnerPath, url], { cwd: __dirname });

  let output = '';
  let errorOutput = '';

  child.stdout.on('data', data => { output += data.toString(); });
  child.stderr.on('data', data => { errorOutput += data.toString(); });

  child.on('close', async () => {
    try {
      const result = JSON.parse(output);

      const reportsDir = path.join(__dirname, 'Skills', 'test-website', 'reports');
      if (!fs.existsSync(reportsDir)) fs.mkdirSync(reportsDir, { recursive: true });

      const domain = new URL(result.url).hostname;
      const date = new Date(result.timestamp);
      const dateStr = `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
      const timeStr = `${String(date.getHours()).padStart(2,'0')}-${String(date.getMinutes()).padStart(2,'0')}`;
      const reportFile = `report_${domain}_${dateStr}_${timeStr}.pdf`;
      const reportPath = path.join(reportsDir, reportFile);

      await generatePDF(buildHtmlReport(result), reportPath);
      result.reportFile = reportFile;

      res.json(result);
    } catch (e) {
      res.status(500).json({ error: errorOutput || output || 'Runner failed' });
    }
  });
});

app.get('/reports', (req, res) => {
  const reportsDir = path.join(__dirname, 'Skills', 'test-website', 'reports');
  if (!fs.existsSync(reportsDir)) return res.json([]);
  const files = fs.readdirSync(reportsDir)
    .filter(f => f.endsWith('.pdf'))
    .sort()
    .reverse();
  res.json(files);
});

app.get('/reports/:file', (req, res) => {
  const filePath = path.join(__dirname, 'Skills', 'test-website', 'reports', req.params.file);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Not found' });
  res.setHeader('Content-Type', 'application/pdf');
  res.send(fs.readFileSync(filePath));
});

async function generatePDF(html, outputPath) {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.setContent(html, { waitUntil: 'networkidle' });
  await page.pdf({ path: outputPath, format: 'A4', printBackground: true, margin: { top: '20mm', bottom: '20mm', left: '15mm', right: '15mm' } });
  await browser.close();
}

function buildHtmlReport(r) {
  const issues = [];
  if (!r.pageInfo.metaDescription) issues.push({ level: 'red', text: 'Missing meta description' });
  if (!r.pageInfo.hasViewport) issues.push({ level: 'yellow', text: 'Missing viewport meta tag' });
  if (r.images.withoutAlt.length) issues.push({ level: 'yellow', text: `${r.images.withoutAlt.length} image(s) missing alt text` });
  if (r.consoleErrors.length) issues.push({ level: 'red', text: `${r.consoleErrors.length} console error(s)` });
  if (r.links.broken.length) issues.push({ level: 'red', text: `${r.links.broken.length} broken link(s)` });
  if (r.performance.loadTimeMs > 4000) issues.push({ level: 'blue', text: `Load time ${r.performance.loadTimeMs}ms (slow)` });

  const badgeColor = { red: '#ef4444', yellow: '#f59e0b', blue: '#3b82f6' };
  const issuesHtml = issues.length === 0
    ? '<p style="color:#16a34a">No issues found.</p>'
    : issues.map(i => `<div style="display:flex;align-items:center;gap:8px;margin:4px 0"><span style="background:${badgeColor[i.level]};color:#fff;border-radius:4px;padding:2px 8px;font-size:12px">${i.level.toUpperCase()}</span>${i.text}</div>`).join('');

  const brokenLinksHtml = r.links.broken.length === 0 ? '' : `
    <h3 style="margin-top:12px">Broken Links</h3>
    <ul>${r.links.broken.map(l => `<li>${l.href} — <strong>${l.status || l.error}</strong></li>`).join('')}</ul>`;

  const formsHtml = r.forms.length === 0 ? '<p>No forms found.</p>' : r.forms.map((f, i) => `
    <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px;padding:12px;margin-bottom:8px">
      <strong>Form ${i+1}</strong> — Action: ${f.action || '—'} | Method: ${f.method}
      <ul style="margin:6px 0 0">${f.fields.map(field => `<li>${field.type}: ${field.name || 'unnamed'}${field.required ? ' <em>(required)</em>' : ''}</li>`).join('')}</ul>
    </div>`).join('');

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<title>Test Report — ${r.url}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #1e293b; margin: 0; padding: 0; font-size: 14px; }
  h1 { background: #6366f1; color: #fff; margin: 0; padding: 24px 32px; font-size: 22px; }
  .meta { background: #f1f5f9; padding: 12px 32px; font-size: 13px; color: #475569; border-bottom: 1px solid #e2e8f0; }
  .body { padding: 24px 32px; }
  h2 { color: #6366f1; font-size: 16px; border-bottom: 2px solid #e0e7ff; padding-bottom: 4px; margin-top: 28px; }
  table { border-collapse: collapse; width: 100%; margin-top: 8px; }
  th, td { border: 1px solid #e2e8f0; padding: 8px 12px; text-align: left; }
  th { background: #f8fafc; font-weight: 600; }
  ul { padding-left: 20px; } li { margin: 3px 0; }
  .footer { margin-top: 40px; font-size: 11px; color: #94a3b8; border-top: 1px solid #e2e8f0; padding-top: 12px; }
</style>
</head>
<body>
<h1>Exploratory Test Report</h1>
<div class="meta">
  <strong>URL:</strong> ${r.url} &nbsp;|&nbsp;
  <strong>Tested at:</strong> ${r.timestamp} &nbsp;|&nbsp;
  <strong>Load time:</strong> ${r.performance.loadTimeMs}ms &nbsp;|&nbsp;
  <strong>HTTP Status:</strong> ${r.pageInfo.httpStatus}
</div>
<div class="body">

<h2>Page Overview</h2>
<table>
  <tr><th>Field</th><th>Value</th></tr>
  <tr><td>Title</td><td>${r.pageInfo.title || '—'}</td></tr>
  <tr><td>Meta Description</td><td>${r.pageInfo.metaDescription || '<span style="color:#ef4444">MISSING</span>'}</td></tr>
  <tr><td>Viewport</td><td>${r.pageInfo.hasViewport || '<span style="color:#ef4444">MISSING</span>'}</td></tr>
</table>

<h2>Heading Structure</h2>
<table>
  <tr><th>Tag</th><th>Content</th></tr>
  <tr><td>H1</td><td>${r.headings.h1?.join(', ') || 'None'}</td></tr>
  <tr><td>H2</td><td>${(r.headings.h2?.slice(0,5).join(', ') || 'None')}${r.headings.h2?.length > 5 ? ` (+${r.headings.h2.length - 5} more)` : ''}</td></tr>
  <tr><td>H3</td><td>${r.headings.h3?.join(', ') || 'None'}</td></tr>
</table>

<h2>Links Summary</h2>
<table>
  <tr><th>Category</th><th>Count</th></tr>
  <tr><td>Total</td><td>${r.links.total}</td></tr>
  <tr><td>Internal (sampled)</td><td>${r.links.internal.length}</td></tr>
  <tr><td>External (sampled)</td><td>${r.links.external.length}</td></tr>
  <tr><td>Broken</td><td style="color:${r.links.broken.length ? '#ef4444' : 'inherit'}">${r.links.broken.length}</td></tr>
</table>
${brokenLinksHtml}

<h2>Forms</h2>
${formsHtml}

<h2>Images</h2>
<table>
  <tr><th>Total</th><th>Missing Alt Text</th></tr>
  <tr><td>${r.images.total}</td><td style="color:${r.images.withoutAlt.length ? '#f59e0b' : 'inherit'}">${r.images.withoutAlt.length}</td></tr>
</table>
${r.images.withoutAlt.length ? `<ul style="margin-top:8px">${r.images.withoutAlt.map(s => `<li style="font-size:12px;color:#64748b">${s}</li>`).join('')}</ul>` : ''}

<h2>Console Errors</h2>
${r.consoleErrors.length === 0 ? '<p style="color:#16a34a">None</p>' : `<ul>${r.consoleErrors.map(e => `<li style="color:#ef4444">${e}</li>`).join('')}</ul>`}

<h2>Issues Found</h2>
${issuesHtml}

<div class="footer">Generated by test-website agent on ${r.timestamp} — Skills/test-website/runner.js</div>
</div>
</body>
</html>`;
}

app.listen(PORT, () => {
  console.log(`Test agent UI running at http://localhost:${PORT}`);
});
