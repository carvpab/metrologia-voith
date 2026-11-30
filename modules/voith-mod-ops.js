/* VOITH_MOD_OPS_V5 (LAZY LOADED) */
const { fleet, utils, ui, cloud } = window.VoithCore;
const { norm, escHtml, sleep, setControlValue, getFieldHint, parseDateInfo, addMonthsToDateBR, toast } = utils;

const openItemAndApply = async (codes, applyFn, title) => {
  const hud = ui.createProgressHud(title, "#0284c7");
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i];
    hud.update(i, codes.length, code, "Atualizando registro");
    const searchInp = Array.from(document.querySelectorAll("main input")).find((el) => /buscar|pesquis|codigo/.test(norm(el.placeholder)));
    if (searchInp) { setControlValue(searchInp, code); await sleep(280); }
    const hit = Array.from(document.querySelectorAll("main table tbody tr")).find((tr) => String(tr.textContent || "").toUpperCase().includes(code));
    if (!hit) continue;
    hit.click();
    await sleep(280);
    const saveBtn = Array.from(document.querySelectorAll("button")).find((b) => norm(b.textContent) === "salvar" && !b.closest("[id^='vu-']"));
    const drawer = saveBtn && saveBtn.closest("div[class*='fixed'], [role='dialog'], aside");
    if (drawer && saveBtn) {
      const ctrls = Array.from(drawer.querySelectorAll("input, select, textarea"));
      applyFn(ctrls, code);
      await sleep(120);
      saveBtn.click();
      await sleep(650);
    }
    hud.update(i + 1, codes.length, code, "Salvo");
  }
  const searchInp = Array.from(document.querySelectorAll("main input")).find((el) => /buscar|pesquis|codigo/.test(norm(el.placeholder)));
  if (searchInp) setControlValue(searchInp, "");
  hud.done(`\u2713 ${codes.length} instrumento(s) atualizado(s)!`);
};

export function openBatchEditModal(codes) {
  const old = document.getElementById("vu-bedit-modal");
  if (old) old.remove();
  const ov = document.createElement("div");
  ov.id = "vu-bedit-modal";
  ov.style.cssText = "position:fixed;inset:0;z-index:2147482920;background:rgba(15,23,42,.66);display:flex;align-items:center;justify-content:center;padding:14px;font-family:Inter,sans-serif;";
  ov.innerHTML =
    `<div class="vu-modal-card" style="width:min(480px,95vw);background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 24px 60px rgba(0,0,0,.45);">` +
      `<div style="background:linear-gradient(90deg,#002466,#0284c7);color:#fff;padding:14px 18px;display:flex;justify-content:space-between;align-items:center;">` +
        `<strong style="font-size:15px;">Edi\u00e7\u00e3o em Massa (${codes.length} itens)</strong>` +
        `<button type="button" id="vu-be-x" style="border:none;background:transparent;color:#fff;font-size:20px;cursor:pointer;">&times;</button>` +
      `</div>` +
      `<div style="padding:16px 18px;display:grid;gap:11px;font-size:12.5px;">` +
        `<label style="display:grid;gap:4px;font-weight:700;">Campo a alterar:` +
          `<select id="vu-be-field" style="padding:8px;border-radius:8px;border:1px solid #cbd5e1;">` +
            `<option value="validade">Pr\u00f3xima Calibra\u00e7\u00e3o (DD/MM/AAAA)</option>` +
            `<option value="local">Local F\u00edsico / Arm\u00e1rio</option>` +
            `<option value="setor">Setor Oficial</option>` +
            `<option value="responsavel">Respons\u00e1vel / T\u00e9cnico</option>` +
          `</select>` +
        `</label>` +
        `<label style="display:grid;gap:4px;font-weight:700;">Novo valor:` +
          `<input id="vu-be-val" type="text" placeholder="Ex: 30/11/2027 ou Armario T1" style="padding:8px;border-radius:8px;border:1px solid #cbd5e1;">` +
        `</label>` +
      `</div>` +
      `<div class="vu-modal-sub" style="padding:12px 18px;border-top:1px solid #e2e8f0;display:flex;justify-content:flex-end;gap:8px;">` +
        `<button type="button" id="vu-be-cancel" class="vu-btn-sm">Cancelar</button>` +
        `<button type="button" id="vu-be-go" style="padding:8px 15px;border-radius:8px;border:none;background:#0284c7;color:#fff;font-weight:800;cursor:pointer;">Aplicar em Todos</button>` +
      `</div>` +
    `</div>`;
  document.body.appendChild(ov);
  ov.querySelector("#vu-be-x").onclick = () => ov.remove();
  ov.querySelector("#vu-be-cancel").onclick = () => ov.remove();
  ov.querySelector("#vu-be-go").onclick = () => {
    const field = ov.querySelector("#vu-be-field").value;
    const val = ov.querySelector("#vu-be-val").value.trim();
    if (!val) { toast("Informe o novo valor.", "warn"); return; }
    ov.remove();
    const reMap = { validade: /(calibr|valid|prox)/, local: /(localiz|local|armario)/, setor: /(setor|sector)/, responsavel: /(respons|tecnic)/ };
    openItemAndApply(codes, (ctrls, code) => {
      const tgt = ctrls.find((c) => reMap[field].test(getFieldHint(c)));
      if (tgt) setControlValue(tgt, val);
      cloud.pushTimelineEvent(code, "edit", "Edi\u00e7\u00e3o em Massa", `${field.toUpperCase()} \u2192 ${val}`);
    }, "Edi\u00e7\u00e3o em Massa");
  };
}

export function openSanitationModal() {
  const old = document.getElementById("vu-san-modal");
  if (old) old.remove();

  const dups = Array.from(fleet.dupGroups.entries()).filter(([, a]) => a.length > 1).map(([code, a]) => ({ code, desc: a[0].desc, info: `${a.length}x no cadastro` }));
  const noLocal = fleet.list.filter((x) => !x.local || x.local === "-" || norm(x.local) === "sem local");
  const noRange = fleet.list.filter((x) => !x.hasFaixa);
  const badDate = fleet.list.filter((x) => !x.dateInfo.valid);

  const ov = document.createElement("div");
  ov.id = "vu-san-modal";
  ov.style.cssText = "position:fixed;inset:0;z-index:2147482920;background:rgba(15,23,42,.68);display:flex;align-items:center;justify-content:center;padding:12px;font-family:Inter,sans-serif;";
  ov.innerHTML =
    `<div class="vu-modal-card" style="width:min(860px,96vw);max-height:88vh;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 26px 70px rgba(0,0,0,.48);display:flex;flex-direction:column;">` +
      `<div style="background:linear-gradient(90deg,#1e1b4b,#4338ca);color:#fff;padding:14px 20px;display:flex;justify-content:space-between;align-items:center;">` +
        `<div><strong style="font-size:15.5px;">Painel de Saneamento (${fleet.list.length} instrumentos)</strong><div style="font-size:11.5px;color:#c7d2fe;">Duplicados: ${dups.length} &bull; Sem Local: ${noLocal.length} &bull; Sem Faixa: ${noRange.length} &bull; Datas Inv\u00e1lidas: ${badDate.length}</div></div>` +
        `<button type="button" id="vu-san-x" style="border:none;background:transparent;color:#fff;font-size:20px;cursor:pointer;">&times;</button>` +
      `</div>` +
      `<div id="vu-san-list" style="padding:15px 18px;overflow-y:auto;display:grid;gap:8px;flex:1;">` +
        [...dups.map((d) => ({ ...d, tag: "Duplicado" })), ...badDate.slice(0, 40).map((d) => ({ code: d.code, desc: d.desc, info: `Data: ${d.validade || "Vazia"}`, tag: "Data Inv\u00e1lida" })), ...noLocal.slice(0, 40).map((d) => ({ code: d.code, desc: d.desc, info: "Sem Local cadastrado", tag: "Sem Local" }))].map((it) =>
          `<div class="vu-modal-box" style="padding:9px 12px;border-radius:10px;border:1px solid #cbd5e1;display:flex;justify-content:space-between;align-items:center;font-size:12px;">` +
            `<span><strong style="color:#004899;">${escHtml(it.code)}</strong> \u2014 ${escHtml(it.desc)} <small style="color:#64748b;">(${escHtml(it.info)})</small></span>` +
            `<span style="padding:2px 8px;border-radius:999px;background:#eef2ff;color:#3730a3;font-weight:800;font-size:10.5px;">${it.tag}</span>` +
          `</div>`
        ).join("") +
      `</div>` +
    `</div>`;
  document.body.appendChild(ov);
  ov.querySelector("#vu-san-x").onclick = () => ov.remove();
}

export function openSubstituteModal(code) {
  const target = fleet.map.get(code);
  if (!target) { toast("Instrumento n\u00e3o encontrado na base.", "warn"); return; }
  const cands = fleet.list.filter((c) =>
    c.code !== target.code &&
    c.typeId === target.typeId &&
    c.dateInfo.valid && c.dateInfo.daysLeft >= 0 &&
    !fleet.custodyCodes.has(c.code) && !fleet.labCodes.has(c.code) &&
    (target.min === null || c.min === null || (c.min <= target.min && c.max >= target.max))
  );

  const old = document.getElementById("vu-sub-modal");
  if (old) old.remove();
  const ov = document.createElement("div");
  ov.id = "vu-sub-modal";
  ov.style.cssText = "position:fixed;inset:0;z-index:2147482920;background:rgba(15,23,42,.66);display:flex;align-items:center;justify-content:center;padding:14px;font-family:Inter,sans-serif;";
  ov.innerHTML =
    `<div class="vu-modal-card" style="width:min(680px,95vw);max-height:86vh;background:#fff;border-radius:16px;overflow:hidden;box-shadow:0 24px 60px rgba(0,0,0,.45);display:flex;flex-direction:column;">` +
      `<div style="background:linear-gradient(90deg,#002466,#0284c7);color:#fff;padding:14px 18px;display:flex;justify-content:space-between;align-items:center;">` +
        `<strong style="font-size:15px;">Substitutos Dispon\u00edveis para ${escHtml(target.code)} (${cands.length})</strong>` +
        `<button type="button" id="vu-sub-x" style="border:none;background:transparent;color:#fff;font-size:20px;cursor:pointer;">&times;</button>` +
      `</div>` +
      `<div style="padding:14px 18px;overflow-y:auto;display:grid;gap:8px;font-size:12px;">` +
        (cands.length
          ? cands.slice(0, 25).map((c) => `<div class="vu-modal-box" style="padding:10px 12px;border-radius:10px;border:1px solid #bbf7d0;background:#f0fdf4;display:flex;justify-content:space-between;align-items:center;"><span><strong>${escHtml(c.code)}</strong> \u2014 ${escHtml(c.desc)}<br><small>Faixa: ${escHtml(c.faixa || "-")} &bull; Local: <strong>${escHtml(c.local || "Sem local")}</strong> &bull; Val: ${escHtml(c.validade)}</small></span><span style="padding:3px 8px;border-radius:999px;background:#16a34a;color:#fff;font-weight:800;font-size:10.5px;">Livre</span></div>`).join("")
          : `<div style="padding:18px;text-align:center;color:#64748b;">Nenhum substituto Em Dia e livre encontrado para esta faixa.</div>`) +
      `</div>` +
    `</div>`;
  document.body.appendChild(ov);
  ov.querySelector("#vu-sub-x").onclick = () => ov.remove();
}

export async function openBulkReturnModal(rows) {
  const hud = ui.createProgressHud("Devolu\u00e7\u00e3o em Massa", "#059669");
  const origConfirm = window.confirm;
  window.confirm = () => true;
  try {
    for (let i = 0; i < rows.length; i++) {
      hud.update(i, rows.length, "", "Devolvendo item");
      const btn = Array.from(rows[i].querySelectorAll("button")).find((b) => /(devolv|baixar|retorn|conclu)/.test(norm(b.textContent + " " + (b.title || ""))));
      if (btn) btn.click();
      await sleep(320);
      const okBtn = Array.from(document.querySelectorAll("button")).find((b) => !b.closest("[id^='vu-']") && /(confirmar|devolver|salvar|sim)/.test(norm(b.textContent)));
      if (okBtn) { okBtn.click(); await sleep(450); }
      hud.update(i + 1, rows.length, "", "Devolvido");
    }
  } finally { window.confirm = origConfirm; }
  hud.done(`\u2713 ${rows.length} cautela(s) devolvida(s)!`);
}

export async function openBulkLabReturnModal(rows) {
  const nextVal = addMonthsToDateBR(12, new Date());
  const hud = ui.createProgressHud("Retorno em Lote do Laborat\u00f3rio", "#0284c7");
  const origConfirm = window.confirm;
  window.confirm = () => true;
  try {
    for (let i = 0; i < rows.length; i++) {
      const m = String(rows[i].textContent || "").match(/\b([A-Z]{2,4}[-]?\d{4,7}[A-Z0-9-]*)\b/);
      const code = m ? m[1].toUpperCase() : "";
      hud.update(i, rows.length, code, "Registrando retorno do lab");
      const btn = Array.from(rows[i].querySelectorAll("button")).find((b) => /(retorn|receb|baixar|conclu|devolv)/.test(norm(b.textContent + " " + (b.title || ""))));
      if (btn) btn.click();
      await sleep(320);
      const dateInp = Array.from(document.querySelectorAll("input")).find((el) => !el.closest("[id^='vu-']") && /(calibr|valid|prox)/.test(getFieldHint(el)));
      if (dateInp && !dateInp.value) setControlValue(dateInp, nextVal);
      const okBtn = Array.from(document.querySelectorAll("button")).find((b) => !b.closest("[id^='vu-']") && /(confirmar|registrar|salvar|sim)/.test(norm(b.textContent)));
      if (okBtn) { okBtn.click(); await sleep(500); }
      if (code) cloud.pushTimelineEvent(code, "lab", "Retorno de Laborat\u00f3rio (Lote)", `Nova validade: ${nextVal}`);
      hud.update(i + 1, rows.length, code, "Conclu\u00eddo");
    }
  } finally { window.confirm = origConfirm; }
  hud.done(`\u2713 ${rows.length} retorno(s) de laborat\u00f3rio registrado(s)!`);
}

export function openBulkCustodyModal(codes) {
  toast(`Cautela em Massa pronta para ${codes.length} instrumento(s): ${codes.join(", ")}`, "info", 4500);
}

export function openTrashModal() {
  const items = JSON.parse(localStorage.getItem("voith_trash_bin_v1") || "[]");
  toast(items.length ? `Lixeira possui ${items.length} item(ns) recuper\u00e1veis.` : "A Lixeira de 30 dias est\u00e1 vazia.", "info");
}

export function openShortcutsModal() {
  toast("Atalhos: Alt+N (Novo) | Alt+I (Ler Imagem/Excel Diff) | Alt+S (Saneamento) | Alt+E (CSV) | Alt+P (Imprimir) | Esc (Fechar)", "info", 5500);
}