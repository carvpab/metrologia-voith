#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const errors = [];
const ok = [];

function rel(p) {
  return path.relative(ROOT, p).replace(/\\/g, '/');
}

function existsFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function checkJsSyntax(file) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (result.status !== 0) {
    errors.push(`Sintaxe JS inválida em ${rel(file)}:\n${result.stderr || result.stdout || result.error?.message || ''}`);
  } else {
    ok.push(`JS OK: ${rel(file)}`);
  }
}

function checkInlineScripts(htmlFile) {
  if (!existsFile(htmlFile)) {
    errors.push(`Arquivo HTML ausente: ${rel(htmlFile)}`);
    return;
  }
  const html = fs.readFileSync(htmlFile, 'utf8');
  const re = /<script([^>]*)>([\s\S]*?)<\/script>/gi;
  let m;
  let idx = 0;
  while ((m = re.exec(html)) !== null) {
    const attrs = m[1] || '';
    if (/\bsrc\s*=/i.test(attrs)) continue;
    const typeMatch = attrs.match(/\btype\s*=\s*["']([^"']+)["']/i);
    if (typeMatch && !/^(text\/javascript|application\/javascript|module)$/i.test(typeMatch[1].trim())) continue;
    idx++;
    const code = (m[2] || '').trim();
    if (!code) continue;
    try {
      new vm.Script(code, { filename: `${rel(htmlFile)}#script-${idx}` });
      ok.push(`HTML OK: ${rel(htmlFile)} [script #${idx}]`);
    } catch (err) {
      errors.push(`Erro de sintaxe em ${rel(htmlFile)} [script #${idx}]: ${err.message}`);
    }
  }
}

function checkManifest() {
  const manifestPath = path.join(ROOT, 'manifest.json');
  if (!existsFile(manifestPath)) {
    errors.push('manifest.json ausente');
    return;
  }
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    errors.push(`manifest.json inválido: ${err.message}`);
    return;
  }
  const required = ['name', 'short_name', 'start_url', 'display', 'icons', 'theme_color', 'background_color'];
  for (const key of required) {
    if (!manifest[key]) errors.push(`manifest.json sem campo obrigatório: ${key}`);
  }
  if (!Array.isArray(manifest.icons) || manifest.icons.length < 2) {
    errors.push('manifest.json deve declarar ícones 192 e 512');
  } else {
    for (const icon of manifest.icons) {
      if (!icon.src) {
        errors.push('manifest.json contém ícone sem src');
        continue;
      }
      const iconPath = path.join(ROOT, icon.src.replace(/^\.\//, ''));
      if (!existsFile(iconPath)) errors.push(`Ícone do manifest não encontrado: ${icon.src}`);
    }
  }
  if (Array.isArray(manifest.shortcuts)) {
    for (const shortcut of manifest.shortcuts) {
      if (!shortcut.name || !shortcut.url) errors.push('manifest.json contém atalho sem name/url');
    }
  }
  ok.push('manifest.json válido');
}

function checkServiceWorkerAssets() {
  const swPath = path.join(ROOT, 'sw.js');
  if (!existsFile(swPath)) return;
  const sw = fs.readFileSync(swPath, 'utf8');
  if (!/SKIP_WAITING/.test(sw)) errors.push('sw.js não trata mensagem SKIP_WAITING');
  if (!/\.\/offline\.html/.test(sw)) errors.push('sw.js não referencia offline.html');
  const match = sw.match(/const\s+APP_SHELL\s*=\s*\[([\s\S]*?)\];/);
  if (!match) {
    errors.push('sw.js sem APP_SHELL');
    return;
  }
  const entries = [...match[1].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]);
  for (const entry of entries) {
    if (entry === './') continue;
    const target = path.join(ROOT, entry.replace(/^\.\//, ''));
    if (!existsFile(target)) errors.push(`APP_SHELL aponta para arquivo inexistente: ${entry}`);
  }
  ok.push(`SW APP_SHELL verificado (${entries.length} entradas)`);
}

function checkLocalFonts() {
  const cssPath = path.join(ROOT, 'fonts', 'fonts.css');
  if (!existsFile(cssPath)) {
    errors.push('fonts/fonts.css ausente');
    return;
  }
  const css = fs.readFileSync(cssPath, 'utf8');
  const urls = [...css.matchAll(/url\(['"]?([^'")]+)['"]?\)/g)].map((m) => m[1]);
  for (const url of urls) {
    if (/^https?:/i.test(url)) {
      errors.push(`fonts/fonts.css contém URL externa: ${url}`);
      continue;
    }
    const target = path.resolve(path.dirname(cssPath), url);
    if (!existsFile(target)) errors.push(`Fonte referenciada não encontrada: ${url}`);
  }
  for (const htmlName of ['index.html', 'solicitar.html']) {
    const p = path.join(ROOT, htmlName);
    if (!existsFile(p)) continue;
    const html = fs.readFileSync(p, 'utf8');
    if (/fonts\.googleapis\.com|fonts\.gstatic\.com/i.test(html)) {
      errors.push(`${htmlName} ainda referencia Google Fonts externo`);
    }
    if (!/fonts\/fonts\.css/.test(html)) {
      errors.push(`${htmlName} não referencia ./fonts/fonts.css`);
    }
  }
  ok.push('Fontes locais verificadas');
}

function main() {
  const jsFiles = [];
  if (existsFile(path.join(ROOT, 'sw.js'))) jsFiles.push(path.join(ROOT, 'sw.js'));
  const modulesDir = path.join(ROOT, 'modules');
  if (fs.existsSync(modulesDir)) {
    for (const file of fs.readdirSync(modulesDir).sort()) {
      if (file.endsWith('.js')) jsFiles.push(path.join(modulesDir, file));
    }
  }
  for (const jsFile of jsFiles) checkJsSyntax(jsFile);
  for (const htmlName of ['index.html', 'solicitar.html', 'atualizar.html', 'offline.html']) {
    checkInlineScripts(path.join(ROOT, htmlName));
  }
  checkManifest();
  checkServiceWorkerAssets();
  checkLocalFonts();

  for (const line of ok) console.log(line);
  if (errors.length) {
    console.error('\nFalhas encontradas:');
    for (const err of errors) console.error(`- ${err}`);
    process.exit(1);
  }
  console.log(`\nValidação concluída com sucesso (${ok.length} verificações).`);
}

main();
