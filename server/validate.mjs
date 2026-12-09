// server/validate.mjs — QA 规则只在这里实现。kernel.mjs 的 validate_app 工具和 routes.mjs 的发布前检查都调用它。
// 规则是「能不能在浏览器里跑起来」的最低门槛，不是代码风格审查。
import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const MAX_FILES = 12;
const MAX_FILE_BYTES = 400 * 1024;

/**
 * @param {Record<string,string>} files
 * @returns {{ok:boolean, errors:string[], warnings:string[], stats:{files:number, bytes:number}}}
 */
export function validateApp(files) {
  const errors = [];
  const warnings = [];
  const names = Object.keys(files);

  if (!names.includes('index.html')) errors.push('index.html is missing (required entry file).');
  if (names.length > MAX_FILES) errors.push(`Too many files (${names.length} > ${MAX_FILES}).`);

  let bytes = 0;
  for (const [name, content] of Object.entries(files)) {
    if (typeof content !== 'string') { errors.push(`${name}: content is not text.`); continue; }
    bytes += content.length;
    if (content.length > MAX_FILE_BYTES) errors.push(`${name} is too large (${content.length} bytes > ${MAX_FILE_BYTES}).`);
    if (/^\s*$/.test(content)) warnings.push(`${name} is empty.`);
    if (name === 'index.html') checkHtml(content, errors, warnings);
    if (name.endsWith('.js')) checkJs(name, content, errors);
    if (name.endsWith('.css')) checkCss(name, content, warnings);
    if (name === 'index.html') checkInlineScripts(content, errors);
    // 引用了但没写的素材 → 预览裂图而验证是绿的。渲染时会把 assets/*.svg 内联，这里保证引用有对应文件。
    // 左边界 (?<![\w.-]) ：否则 "myassets/x.svg" 里的子串也会被当成引用；右边界 (?![\w.]) ："notes.svg.txt" 不是 svg。
    if (/\.(html|css|js)$/.test(name)) {
      for (const m of content.matchAll(/(?<![\w.-])assets\/[\w.-]+\.svg(?![\w.])/g)) {
        if (!(m[0] in files)) errors.push(`${name}: references ${m[0]} but that file was not written.`);
      }
    }
    if (name.endsWith('.svg') && !/<svg[\s>]/i.test(content)) errors.push(`${name}: not a valid SVG (no <svg> root).`);
  }

  return { ok: errors.length === 0, errors, warnings, stats: { files: names.length, bytes } };
}

function checkHtml(html, errors, warnings) {
  const open = (html.match(/<html[\s>]/gi) || []).length;
  const doctype = /^\s*<!doctype html/i.test(html);
  if (!doctype) warnings.push('index.html: missing <!doctype html> (quirks mode).');
  if (open === 0) warnings.push('index.html: no <html> element.');
  if (!/<body[\s>]/i.test(html)) errors.push('index.html: no <body> element.');
  if (!/<title[^>]*>[^<]+<\/title>/i.test(html)) warnings.push('index.html: no <title>.');
  // 未闭合的关键标签：只查最常出错的几个
  for (const tag of ['div', 'section', 'main', 'header', 'button']) {
    const opens = (html.match(new RegExp(`<${tag}[\\s>]`, 'gi')) || []).length;
    const closes = (html.match(new RegExp(`</${tag}>`, 'gi')) || []).length;
    if (opens !== closes) warnings.push(`index.html: <${tag}> open/close mismatch (${opens} vs ${closes}).`);
  }
}

function checkInlineScripts(html, errors) {
  const re = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
  let m; let i = 0;
  while ((m = re.exec(html))) {
    i += 1;
    if (/^\s*$/.test(m[1])) continue;
    const r = syntaxCheck('inline-' + i + '.js', m[1]);
    if (r) errors.push(`index.html inline script #${i}: ${r}`);
  }
}

function checkJs(name, content, errors) {
  const r = syntaxCheck(name, content);
  if (r) errors.push(`${name}: ${r}`);
}

function checkCss(name, content, warnings) {
  const open = (content.match(/\{/g) || []).length;
  const close = (content.match(/\}/g) || []).length;
  if (open !== close) warnings.push(`${name}: brace mismatch (${open} { vs ${close} }).`);
}

/** Syntax-check JS with node --check in a temp dir. Returns undefined if OK, else first error line. */
function syntaxCheck(name, code) {
  const dir = mkdtempSync(path.join(tmpdir(), 'atoms-check-'));
  const file = path.join(dir, name);
  try {
    writeFileSync(file, code);
    try {
      execFileSync(process.execPath, ['--check', file], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 10_000 });
    } catch (e) {
      const out = String(e.stderr || '');
      const lines = out.split('\n');
      const msg = lines.find((l) => /Error/.test(l)) || lines[0] || 'syntax error';
      const lineNo = lines.find((l) => /^\s*\d+\s*\|/.test(l));
      return lineNo ? `${msg.trim()} — near: ${lineNo.trim()}` : msg.trim();
    }
    return undefined;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
