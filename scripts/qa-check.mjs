#!/usr/bin/env node
/**
 * PartyGames fast zero-dependency QA validator.
 * Usage:
 *   node scripts/qa-check.mjs --changed         (default: check git modified/untracked HTML & JS)
 *   node scripts/qa-check.mjs --all             (check all root HTML & JS files)
 *   node scripts/qa-check.mjs file1.html ...    (check specific files)
 *   Add --strict to treat warnings as errors.
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { execSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const args = process.argv.slice(2);
const strict = args.includes('--strict');
const runAll = args.includes('--all');
const explicitFiles = args.filter((a) => !a.startsWith('--'));

function getChangedFiles() {
  try {
    const out = execSync('git status --porcelain', { cwd: ROOT, encoding: 'utf8' });
    const files = [];
    for (const line of out.split('\n')) {
      if (!line.trim()) continue;
      const status = line.slice(0, 2);
      if (status.includes('D')) continue;
      let file = line.slice(3).trim();
      if (file.includes(' -> ')) file = file.split(' -> ').pop().trim();
      file = file.replace(/^"(.*)"$/, '$1');
      if (/\.(html|js)$/i.test(file) && !file.startsWith('scripts/')) {
        files.push(file);
      }
    }
    return [...new Set(files)];
  } catch {
    return [];
  }
}

function getAllFiles() {
  return fs
    .readdirSync(ROOT)
    .filter((f) => /\.(html|js)$/i.test(f) && fs.statSync(path.join(ROOT, f)).isFile())
    .sort((a, b) => {
      const ma = a.match(/^game(\d+)\.html$/);
      const mb = b.match(/^game(\d+)\.html$/);
      if (ma && mb) return Number(ma[1]) - Number(mb[1]);
      return a.localeCompare(b);
    });
}

/**
 * Strip JS comments and string/template literals (preserving newlines) so regex
 * checks don't false-positive on comments or UI text.
 */
function stripJsCommentsAndStrings(code) {
  let out = '';
  let i = 0;
  const n = code.length;
  while (i < n) {
    const ch = code[i];
    const next = code[i + 1];
    // Single-line comment
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && code[i] !== '\n') i++;
      continue;
    }
    // Block comment
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(code[i] === '*' && code[i + 1] === '/')) {
        if (code[i] === '\n') out += '\n';
        i++;
      }
      i += 2;
      continue;
    }
    // Strings
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      out += ' ';
      i++;
      while (i < n) {
        if (code[i] === '\\') {
          if (code[i + 1] === '\n') out += '\n';
          i += 2;
          continue;
        }
        if (code[i] === quote) {
          i++;
          break;
        }
        if (code[i] === '\n') out += '\n';
        i++;
      }
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function findNativeDialogs(code, lineOffset = 1) {
  const stripped = stripJsCommentsAndStrings(code);
  const hits = [];
  const lines = stripped.split('\n');
  const re = /(?:^|[^\w$.])(?:window\.)?(alert|confirm|prompt)\s*\(/g;
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    // Skip function declarations like `function confirm(...)`
    const cleaned = line.replace(/\bfunction\s+(alert|confirm|prompt)\s*\(/g, 'function __skip__(');
    let m;
    while ((m = re.exec(cleaned)) !== null) {
      hits.push({ fn: m[1], line: lineOffset + idx });
    }
  }
  return hits;
}

function checkJsSyntax(code, label, lineOffset = 1) {
  try {
    new vm.Script(code, { filename: label, lineOffset: lineOffset - 1 });
    return null;
  } catch (err) {
    const stackLine = (err.stack || '').split('\n')[0] || '';
    return `${err.name}: ${err.message} (${stackLine})`;
  }
}

function checkJsFile(relPath) {
  const abs = path.join(ROOT, relPath);
  const errors = [];
  const warnings = [];
  const code = fs.readFileSync(abs, 'utf8');

  const synErr = checkJsSyntax(code, relPath, 1);
  if (synErr) errors.push(`JS syntax error: ${synErr}`);

  for (const hit of findNativeDialogs(code, 1)) {
    errors.push(`Native dialog \`${hit.fn}()\` forbidden at line ${hit.line}`);
  }

  return { file: relPath, errors, warnings };
}

function checkHtmlFile(relPath) {
  const abs = path.join(ROOT, relPath);
  const errors = [];
  const warnings = [];
  const html = fs.readFileSync(abs, 'utf8');
  const isGame = /^game\d+\.html$/i.test(path.basename(relPath));
  const sizeKB = Math.round(Buffer.byteLength(html, 'utf8') / 1024);

  // 1. Viewport meta
  if (!/<meta[^>]+name=["']viewport["']/i.test(html)) {
    errors.push('Missing <meta name="viewport"> tag');
  }

  // 2. External scripts & leading-slash local paths
  const scriptTagRe = /<script([^>]*)>([\s\S]*?)<\/script>/gi;
  let m;
  let scriptIdx = 0;
  let loadsCommon = false;
  while ((m = scriptTagRe.exec(html)) !== null) {
    const attrs = m[1] || '';
    const body = m[2] || '';
    const srcMatch = attrs.match(/\bsrc=["']([^"']+)["']/i);
    const typeMatch = attrs.match(/\btype=["']([^"']+)["']/i);
    const typeVal = (typeMatch ? typeMatch[1] : '').toLowerCase();

    if (srcMatch) {
      const src = srcMatch[1].trim();
      if (src === 'common.js' || src.endsWith('/common.js')) loadsCommon = true;
      if (!/^https?:\/\//i.test(src) && !src.startsWith('//')) {
        if (src.startsWith('/')) {
          errors.push(`Absolute path in <script src="${src}"> breaks GitHub Pages (use relative path)`);
        } else {
          const cleanSrc = src.split(/[?#]/)[0];
          if (!fs.existsSync(path.join(ROOT, cleanSrc))) {
            errors.push(`Missing script file: ${cleanSrc}`);
          }
        }
      }
      continue;
    }

    if (typeVal && !/javascript|ecmascript|module/.test(typeVal)) continue;
    if (!body.trim()) continue;

    scriptIdx++;
    const lineOffset = html.slice(0, m.index).split('\n').length;
    const synErr = checkJsSyntax(body, `${relPath}#script${scriptIdx}`, lineOffset);
    if (synErr) errors.push(`Inline <script> #${scriptIdx} syntax error (near L${lineOffset}): ${synErr}`);

    for (const hit of findNativeDialogs(body, lineOffset)) {
      errors.push(`Native dialog \`${hit.fn}()\` forbidden at line ${hit.line}`);
    }
  }

  // 3. Inline event handlers for native dialogs
  const inlineHandlerRe = /\bon\w+\s*=\s*["']([^"']*(?:alert|confirm|prompt)\s*\([^"']*)["']/gi;
  while ((m = inlineHandlerRe.exec(html)) !== null) {
    const line = html.slice(0, m.index).split('\n').length;
    errors.push(`Native dialog in inline HTML handler at line ${line}`);
  }

  // 4. Leading-slash local image/asset/href paths (GitHub Pages pitfall)
  const absAssetRe = /\b(?:src|href)=["'](\/(?:images|assets|game\d+\.html|common\.js)[^"']*)["']/gi;
  while ((m = absAssetRe.exec(html)) !== null) {
    const line = html.slice(0, m.index).split('\n').length;
    errors.push(`Leading-slash path "${m[1]}" at line ${line} breaks GitHub Pages`);
  }

  // 5. Local image/asset existence check (literal paths)
  const assetRefs = new Set();
  const assetRe = /["'(]((?:images|assets)\/[a-zA-Z0-9_./-]+\.(?:webp|jpg|jpeg|png|svg|gif))["')]/g;
  while ((m = assetRe.exec(html)) !== null) {
    assetRefs.add(m[1]);
  }
  const missingAssets = [...assetRefs].filter((p) => !fs.existsSync(path.join(ROOT, p)));
  if (missingAssets.length) {
    warnings.push(`Missing local asset(s): ${missingAssets.slice(0, 6).join(', ')}${missingAssets.length > 6 ? ` (+${missingAssets.length - 6} more)` : ''}`);
  }

  // 6. Game-specific PartyGames Golden Standards checks
  if (isGame) {
    if (!loadsCommon) {
      warnings.push('Does not load common.js');
    }
    if (!html.includes('submitFeedback')) {
      warnings.push('Missing PG.submitFeedback() feedback button (Golden Standard #6)');
    }
    const b64Count = (html.match(/data:image\//g) || []).length;
    if (sizeKB >= 250 || b64Count >= 5) {
      warnings.push(`Large HTML (${sizeKB} KB, ${b64Count} inline data:image) — consider extracting WebP assets/JS to save tokens`);
    }
  }

  return { file: relPath, errors, warnings };
}

function main() {
  let targets = [];
  if (explicitFiles.length > 0) {
    targets = explicitFiles;
  } else if (runAll) {
    targets = getAllFiles();
  } else {
    targets = getChangedFiles();
  }

  if (targets.length === 0) {
    console.log('QA OK: no target HTML/JS files to check.');
    process.exit(0);
  }

  let totalErrors = 0;
  let totalWarnings = 0;

  for (const rel of targets) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) {
      console.log(`FAIL ${rel}: file not found`);
      totalErrors++;
      continue;
    }
    const res = rel.endsWith('.js') ? checkJsFile(rel) : checkHtmlFile(rel);
    totalErrors += res.errors.length;
    totalWarnings += res.warnings.length;

    if (res.errors.length === 0 && res.warnings.length === 0) {
      console.log(`PASS ${res.file}`);
    } else {
      const badge = res.errors.length ? 'FAIL' : 'WARN';
      console.log(`${badge} ${res.file}`);
      for (const e of res.errors) console.log(`  [ERROR] ${e}`);
      for (const w of res.warnings) console.log(`  [WARN]  ${w}`);
    }
  }

  console.log(`\nSummary: ${targets.length} file(s), ${totalErrors} error(s), ${totalWarnings} warning(s).`);
  if (totalErrors > 0 || (strict && totalWarnings > 0)) {
    process.exit(1);
  }
}

main();
