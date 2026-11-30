/* VOITH_MOD_IMPORTER_V5 (LAZY LOADED) */
export function openImporterModal(initialTab = "inventory", opts = {}) {
  const { fleet, utils, ui, cloud } = window.VoithCore;
  const { norm, escHtml, sleep, setControlValue, getFieldHint, parseDateInfo, toast } = utils;

  const old = document.getElementById("vu-imp-modal");
  if (old) old.remove();

  const ac = new AbortController();
  const sig = { signal: ac.signal };

  let activeTab = initialTab || "inventory"; // "inventory" | "diff" | "lost"
  let parsedRows = [];
  const GEMINI_KEY = "voith_gemini_api_key_v1";

  const parseExcelOrText = (rawText) => {
    const lines = String(rawText || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const out = [], seen = new Set();

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.includes("\t")) {
        const cols = line.split("\t").map((c) => c.trim());
        while (cols.length && !cols[0]) cols.shift();
        if (cols.length < 2) continue;
        if (/^(instrumento|codigo|cod|patrimonio|tag|total)$/i.test(norm(cols[0]))) continue;
        const code = String(cols[0] || "").toUpperCase().replace(/[^A-Z0-9-]/g, "");
        if (!code || code.length < 3 || seen.has(code)) continue;
        seen.add(code);

        const desc = cols[1] || "";
        const valInfo = parseDateInfo(cols[2] || "");
        const validade = valInfo.valid ? valInfo.str : (cols[2] || "");
        const cc = cols[3] || "";
        const setor = cols[4] || "";
        const responsavel = cols[5] || "";
        const fIni = cols[6] || "";
        const fFim = cols[7] || "";
        const faixa = (fIni && fFim) ? `${fIni} ~ ${fFim}` : (fIni || fFim || "");
        out.push({ code, desc, validade, cc, setor, responsavel, faixa, category: "perdido", motivo: "" });
      } else {
        const cm = line.match(/\b([A-Z]{2,4}[-]?\d{4,7}[A-Z0-9-]*)\b/i);
        if (!cm) continue;
        const code = cm[1].toUpperCase();
        if (seen.has(code)) continue;
        seen.add(code);
        const rest = line.slice(cm.index + cm[0].length).trim();
        const dm = rest.match(/\b(\d{2}[\/.-]\d{2}[\/.-]\d{4})\b/);
        const desc = dm ? rest.slice(0, dm.index).trim() : rest;
        const validade = dm ? parseDateInfo(dm[1]).str : "";
        out.push({ code, desc, validade, cc: "", setor: "", responsavel: "", faixa: "", category: "perdido", motivo: "" });
      }
    }
    return out;
  };

  const computeDiffForRow = (row) => {
    const existing = fleet.map.get(row.code);
    if (!existing) return { status: "new", existing: null, changes: [] };
    const changes = [];
    const check = (field, label, oldVal, newVal) => {
      const nNew = String(newVal || "").trim();
      const nOld = String(oldVal || "").trim();
      if (!nNew || norm(nNew) === norm(nOld)) return;
      changes.push({ field, label, oldVal: nOld || "Vazio", newVal: nNew });
    };
    check("validade", "Validade", existing.validade, row.validade);
    check("responsavel", "Respons\u00e1vel", existing.resp, row.responsavel);
    check("setor", "Setor", existing.setor, row.setor);
    check("cc", "C. Custo", existing.cc, row.cc);
    check("faixa", "Faixa", existing.faixa, row.faixa);
    check("desc", "Descri\u00e7\u00e3o", existing.desc, row.desc);
    return { status: changes.length ? "changed" : "equal", existing, changes };
  };

  const overlay = document.createElement("div");
  overlay.id = "vu-imp-modal";
  overlay.style.cssText = "position:fixed;inset:0;z-index:2147482900;background:rgba(15,23,42,.68);display:flex;align-items:center;justify-content:center;padding:12px;font-family:Inter,system-ui,sans-serif;";
  overlay.innerHTML =
    `<div class="vu-modal-card" style="width:min(1040px,97vw);max-height:92vh;background:#ffffff;color:#0f172a;border-radius:16px;overflow:hidden;box-shadow:0 28px 70px rgba(0,0,0,.48);display:flex;flex-direction:column;">` +
      `<div style="background:linear-gradient(90deg,#002466,#004899);color:#fff;padding:14px 20px;display:flex;justify-content:space-between;align-items:center;">` +
        `<div>` +
          `<div style="font-size:15.5px;font-weight:800;">Importador &amp; Atualizador Inteligente (Excel / Imagem / IA)</div>` +
          `<div style="font-size:11.5px;color:#bfdbfe;">Cadastre novos itens, atualize validades/respons\u00e1veis em lote (Modo Diff) ou lance Perdidos.</div>` +
        `</div>` +
        `<button type="button" id="vu-imp-x" style="width:32px;height:32px;border-radius:8px;border:1px solid rgba(255,255,255,.35);background:rgba(255,255,255,.15);color:#fff;font-size:18px;cursor:pointer;">&times;</button>` +
      `</div>` +
      `<div class="vu-modal-sub" style="display:flex;gap:8px;padding:10px 20px;background:#f1f5f9;border-bottom:1px solid #cbd5e1;flex-wrap:wrap;">` +
        `<button type="button" data-itab="inventory" class="vu-pill active">1. Cadastrar Novos</button>` +
        `<button type="button" data-itab="diff" class="vu-pill">2. Atualizar Existentes (Modo Diff Excel)</button>` +
        `<button type="button" data-itab="lost" class="vu-pill">3. Perdidos / Desativados</button>` +
      `</div>` +
      `<div style="padding:15px 20px;overflow-y:auto;display:grid;gap:12px;flex:1;">` +
        `<div class="vu-modal-box" style="padding:9px 12px;border-radius:10px;border:1px solid #bae6fd;background:#f0f9ff;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:12px;">` +
          `<span style="font-weight:800;color:#0369a1;">Vis\u00e3o por IA (Gemini / Vertex):</span>` +
          `<div style="display:flex;gap:6px;flex:1;min-width:220px;justify-content:flex-end;">` +
            `<input id="vu-ai-k" type="password" value="${escHtml(localStorage.getItem(GEMINI_KEY) || "")}" placeholder="Chave API (AIza... ou AQ.)..." style="max-width:250px;flex:1;padding:5px 8px;border-radius:7px;border:1px solid #7dd3fc;font-size:11.5px;">` +
            `<button type="button" id="vu-ai-save" class="vu-btn-sm">Salvar Chave</button>` +
          `</div>` +
        `</div>` +
        `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px;">` +
          `<div class="vu-modal-box" style="border:1px solid #cbd5e1;border-radius:11px;padding:10px;display:grid;gap:6px;">` +
            `<div style="display:flex;justify-content:space-between;align-items:center;"><strong style="font-size:12px;">Colar linhas do Excel (Ctrl+C &rarr; Ctrl+V):</strong><button type="button" id="vu-imp-parse" class="vu-btn-sm">Analisar</button></div>` +
            `<textarea id="vu-imp-raw" rows="3" placeholder="Cole as linhas copiadas do Excel aqui..." style="width:100%;padding:7px;border-radius:7px;border:1px solid #cbd5e1;font-size:12px;font-family:monospace;box-sizing:border-box;"></textarea>` +
          `</div>` +
          `<label class="vu-modal-box" style="border:2px dashed #60a5fa;border-radius:11px;padding:14px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;text-align:center;cursor:pointer;">` +
            `<input id="vu-imp-file" type="file" accept="image/*" style="display:none;">` +
            `<strong style="font-size:13px;color:#004899;">Enviar Print ou Foto da Tabela</strong>` +
            `<span style="font-size:11.5px;color:#64748b;">Usa Gemini Vision IA (se chave salva) ou OCR local offline</span>` +
          `</label>` +
        `</div>` +
        `<div id="vu-imp-summary" style="font-size:12.5px;font-weight:700;color:#0369a1;"></div>` +
        `<div id="vu-imp-table-wrap" style="display:none;overflow-x:auto;border:1px solid #cbd5e1;border-radius:10px;">` +
          `<table style="width:100%;border-collapse:collapse;font-size:12px;min-width:780px;"><thead id="vu-imp-th"></thead><tbody id="vu-imp-tb"></tbody></table>` +
        `</div>` +
      `</div>` +
      `<div class="vu-modal-sub" style="padding:12px 20px;border-top:1px solid #e2e8f0;background:#f8fafc;display:flex;justify-content:flex-end;gap:10px;">` +
        `<button type="button" id="vu-imp-cancel" class="vu-btn-sm">Cancelar</button>` +
        `<button type="button" id="vu-imp-run" disabled style="padding:8px 16px;border-radius:8px;border:none;background:#16a34a;color:#fff;font-weight:800;font-size:12.5px;cursor:pointer;opacity:.55;">Executar (0)</button>` +
      `</div>` +
    `</div>`;

  document.body.appendChild(overlay);
  const close = () => { ac.abort(); overlay.remove(); };
  overlay.querySelector("#vu-imp-x").onclick = close;
  overlay.querySelector("#vu-imp-cancel").onclick = close;

  const rawInp = overlay.querySelector("#vu-imp-raw");
  const sumEl = overlay.querySelector("#vu-imp-summary");
  const wrapEl = overlay.querySelector("#vu-imp-table-wrap");
  const thEl = overlay.querySelector("#vu-imp-th");
  const tbEl = overlay.querySelector("#vu-imp-tb");
  const runBtn = overlay.querySelector("#vu-imp-run");
  const keyInp = overlay.querySelector("#vu-ai-k");

  overlay.querySelector("#vu-ai-save").onclick = () => {
    const k = keyInp.value.trim();
    if (k) { localStorage.setItem(GEMINI_KEY, k); toast("Chave IA salva!", "success"); }
    else { localStorage.removeItem(GEMINI_KEY); toast("Chave removida.", "info"); }
  };

  const renderPreview = () => {
    wrapEl.style.display = parsedRows.length ? "block" : "none";
    if (!parsedRows.length) { runBtn.disabled = true; runBtn.style.opacity = ".55"; return; }

    if (activeTab === "diff") {
      let cVal = 0, cResp = 0, cOther = 0, cNew = 0;
      const evaluated = parsedRows.map((r) => {
        const d = computeDiffForRow(r);
        if (d.status === "new") cNew++;
        d.changes.forEach((ch) => {
          if (ch.field === "validade") cVal++;
          else if (ch.field === "responsavel") cResp++;
          else cOther++;
        });
        return { row: r, diff: d };
      });

      const actionable = evaluated.filter((x) => x.diff.status === "changed").length;
      sumEl.style.color = "#004899";
      sumEl.textContent = `Resumo Diff: ${actionable} instrumento(s) com altera\u00e7\u00f5es (${cVal} validade(s), ${cResp} respons\u00e1vel(is), ${cOther} outro(s)) \u2022 ${cNew} novo(s) n\u00e3o cadastrado(s).`;

      thEl.innerHTML = `<tr style="background:#eff6ff;text-align:left;"><th style="padding:8px;width:30px;"><input type="checkbox" id="vu-diff-all" checked></th><th style="padding:8px;width:110px;">C\u00f3digo</th><th style="padding:8px;">Instrumento</th><th style="padding:8px;">Altera\u00e7\u00f5es Detectadas (Antes &rarr; Depois)</th></tr>`;
      tbEl.innerHTML = evaluated.map(({ row, diff }, idx) => {
        const canUpdate = diff.status === "changed";
        const badge = diff.status === "new"
          ? `<span style="padding:2px 8px;border-radius:999px;background:#fef3c7;color:#92400e;font-weight:800;font-size:11px;">N\u00e3o cadastrado (use aba Cadastrar Novos)</span>`
          : diff.status === "equal"
          ? `<span style="color:#64748b;font-size:11.5px;">Sem altera\u00e7\u00f5es (igual ao banco)</span>`
          : diff.changes.map((c) => `<span style="display:inline-block;margin:2px 4px 2px 0;padding:3px 8px;border-radius:7px;background:#dbeafe;color:#1e3a8a;font-size:11.5px;"><strong>${c.label}:</strong> ${escHtml(c.oldVal)} &rarr; <strong>${escHtml(c.newVal)}</strong></span>`).join("");

        return `<tr data-idx="${idx}" style="border-top:1px solid #e2e8f0;opacity:${canUpdate ? "1" : ".65"};">` +
          `<td style="padding:7px 8px;"><input type="checkbox" class="vu-imp-chk" ${canUpdate ? "checked" : "disabled"}></td>` +
          `<td style="padding:7px 8px;font-weight:800;color:#004899;">${escHtml(row.code)}</td>` +
          `<td style="padding:7px 8px;">${escHtml((diff.existing && diff.existing.desc) || row.desc || "-")}</td>` +
          `<td style="padding:7px 8px;">${badge}</td>` +
        `</tr>`;
      }).join("");

      runBtn.textContent = `Aplicar Atualizações (${actionable})`;
      runBtn.disabled = actionable === 0;
      runBtn.style.opacity = actionable ? "1" : ".55";
      runBtn.onclick = () => executeDiffUpdates(evaluated);
    } else {
      thEl.innerHTML = `<tr style="background:#f1f5f9;text-align:left;"><th style="padding:8px;width:30px;"><input type="checkbox" id="vu-diff-all" checked></th><th style="padding:8px;width:120px;">C\u00f3digo</th><th style="padding:8px;">Descri\u00e7\u00e3o</th><th style="padding:8px;width:110px;">Validade</th><th style="padding:8px;">Setor</th><th style="padding:8px;">Respons\u00e1vel</th><th style="padding:8px;width:105px;">Faixa</th></tr>`;
      let newCount = 0;
      tbEl.innerHTML = parsedRows.map((r, idx) => {
        const exists = activeTab === "inventory" && fleet.map.has(r.code);
        if (!exists) newCount++;
        return `<tr data-idx="${idx}" style="border-top:1px solid #e2e8f0;background:${exists ? "rgba(220,38,38,.08)" : "transparent"};">` +
          `<td style="padding:7px 8px;"><input type="checkbox" class="vu-imp-chk" ${exists ? "disabled" : "checked"}></td>` +
          `<td style="padding:7px 8px;font-weight:800;">${escHtml(r.code)}${exists ? '<div style="font-size:10px;color:#dc2626;">C\u00f3digo j\u00e1 cadastrado</div>' : ""}</td>` +
          `<td style="padding:7px 8px;">${escHtml(r.desc)}</td>` +
          `<td style="padding:7px 8px;">${escHtml(r.validade)}</td>` +
          `<td style="padding:7px 8px;">${escHtml(r.setor)}</td>` +
          `<td style="padding:7px 8px;">${escHtml(r.responsavel)}</td>` +
          `<td style="padding:7px 8px;">${escHtml(r.faixa)}</td>` +
        `</tr>`;
      }).join("");
      sumEl.textContent = `${parsedRows.length} linha(s) lida(s) \u2022 ${newCount} pronta(s) para cadastro.`;
      runBtn.textContent = activeTab === "lost" ? `Cadastrar Perdidos (${newCount})` : `Cadastrar Novos (${newCount})`;
      runBtn.disabled = newCount === 0;
      runBtn.style.opacity = newCount ? "1" : ".55";
      runBtn.onclick = () => executeCreateBatch(parsedRows.filter((r, i) => tbEl.querySelectorAll(".vu-imp-chk")[i]?.checked));
    }
  };

  const executeDiffUpdates = async (evaluated) => {
    const selected = evaluated.filter((x, i) => tbEl.querySelectorAll(".vu-imp-chk")[i]?.checked && x.diff.status === "changed");
    if (!selected.length) return;
    close();
    const hud = ui.createProgressHud("Atualizando Cadastro (Modo Diff)", "#0284c7");

    for (let i = 0; i < selected.length; i++) {
      const { row, diff } = selected[i];
      hud.update(i, selected.length, row.code, "Abrindo e aplicando mudan\u00e7as");

      const searchInp = Array.from(document.querySelectorAll("main input")).find((el) => /buscar|pesquis|codigo/.test(norm(el.placeholder)));
      if (searchInp) { setControlValue(searchInp, row.code); await sleep(280); }

      const hit = Array.from(document.querySelectorAll("main table tbody tr")).find((tr) => String(tr.textContent || "").toUpperCase().includes(row.code));
      if (!hit) continue;
      hit.click();
      await sleep(280);

      const saveBtn = Array.from(document.querySelectorAll("button")).find((b) => norm(b.textContent) === "salvar" && !b.closest("[id^='vu-']"));
      const drawer = saveBtn && saveBtn.closest("div[class*='fixed'], [role='dialog'], aside");
      if (drawer && saveBtn) {
        const ctrls = Array.from(drawer.querySelectorAll("input, select"));
        diff.changes.forEach((ch) => {
          const reMap = { validade: /(calibr|valid|prox)/, responsavel: /(respons|tecnic)/, setor: /(setor|sector)/, cc: /(custo|\bcc\b)/, faixa: /(faixa|capac)/, desc: /(descri|instrument)/ };
          const tgt = ctrls.find((c) => reMap[ch.field] && reMap[ch.field].test(getFieldHint(c)));
          if (tgt) setControlValue(tgt, ch.newVal);
        });
        await sleep(120);
        saveBtn.click();
        await sleep(650);
        cloud.pushTimelineEvent(row.code, "edit", "Atualizado via Excel (Diff)", diff.changes.map((c) => `${c.label}: ${c.oldVal} \u2192 ${c.newVal}`).join(" | "));
      }
      hud.update(i + 1, selected.length, row.code, "Atualizado");
    }
    hud.done(`\u2713 ${selected.length} instrumento(s) atualizado(s) com sucesso!`);
  };

  const executeCreateBatch = async (rows) => {
    if (!rows.length) return;
    close();
    const hud = ui.createProgressHud(activeTab === "lost" ? "Cadastrando Perdidos" : "Cadastrando Novos", "#16a34a");
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      hud.update(i, rows.length, r.code, "Gravando no banco");
      const newBtn = Array.from(document.querySelectorAll("button")).find((b) => !b.closest("[id^='vu-']") && /(novo item|novo instrumento|cadastrar perdido)/.test(norm(b.textContent)));
      if (!newBtn) break;
      newBtn.click();
      await sleep(260);
      const saveBtn = Array.from(document.querySelectorAll("button")).find((b) => norm(b.textContent) === "salvar" && !b.closest("[id^='vu-']"));
      const drawer = saveBtn && saveBtn.closest("div[class*='fixed'], [role='dialog'], aside");
      if (drawer && saveBtn) {
        const ctrls = Array.from(drawer.querySelectorAll("input:not([type='hidden']):not([type='checkbox']), select"));
        if (ctrls[0]) setControlValue(ctrls[0], r.code);
        ctrls.forEach((c) => {
          const h = getFieldHint(c);
          if (r.desc && /(descri|instrument)/.test(h)) setControlValue(c, r.desc);
          else if (r.validade && /(calibr|valid|prox|ultima)/.test(h)) setControlValue(c, r.validade);
          else if (r.setor && /(setor|sector)/.test(h)) setControlValue(c, r.setor);
          else if (r.responsavel && /(respons|tecnic)/.test(h)) setControlValue(c, r.responsavel);
          else if (r.cc && /(custo|\bcc\b)/.test(h)) setControlValue(c, r.cc);
        });
        await sleep(140);
        saveBtn.click();
        await sleep(750);
      }
      hud.update(i + 1, rows.length, r.code, "Salvo");
    }
    hud.done(`\u2713 ${rows.length} registro(s) conclu\u00eddo(s)!`);
  };

  overlay.querySelectorAll("[data-itab]").forEach((b) => {
    b.onclick = () => {
      activeTab = b.getAttribute("data-itab");
      overlay.querySelectorAll("[data-itab]").forEach((x) => x.classList.toggle("active", x === b));
      renderPreview();
    };
  });

  overlay.querySelector("#vu-imp-parse").onclick = () => {
    parsedRows = parseExcelOrText(rawInp.value);
    renderPreview();
  };

  document.addEventListener("paste", (ev) => {
    if (ev.target && ev.target.id === "vu-ai-k") return;
    const txt = String(ev.clipboardData?.getData("text/plain") || "").trim();
    if (txt) {
      if (document.activeElement !== rawInp) { ev.preventDefault(); rawInp.value = txt; }
      setTimeout(() => { parsedRows = parseExcelOrText(rawInp.value); renderPreview(); }, 30);
    }
  }, sig);

  if (opts.focusExcel) setTimeout(() => rawInp.focus(), 60);
}