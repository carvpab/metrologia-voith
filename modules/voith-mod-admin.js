/* VOITH_MOD_ADMIN_V5 (LAZY LOADED) */
const { utils, cloud } = window.VoithCore;
const { norm, copyText, toast } = utils;

const REMOVE_IDS = ["admTabBatchDraft", "admTabDueWindow", "admTabHolderPend", "admTabSlaInline", "admTabSplit"];

export function upgradeAdminModal() {
  const titleEl = Array.from(document.querySelectorAll("h1, h2, h3, div, span")).find((el) =>
    String(el.textContent || "").includes("Painel Administrativo (Voith)") && el.children.length <= 1
  );
  if (!titleEl) return;

  let card = titleEl.parentElement;
  while (card && card !== document.body && !String(card.textContent || "").includes("OTA & Telemetria")) {
    card = card.parentElement;
  }
  if (!card || card === document.body || card.dataset.vuAdminV5 === "1") return;
  card.dataset.vuAdminV5 = "1";

  REMOVE_IDS.forEach((id) => { const el = card.querySelector(`#${id}`); if (el) el.remove(); });

  // Adiciona botao de ativacao da Sincronizacao entre PC e Celular no rodape do modal
  const sqlSnippet = "create table if not exists public.voith_suite_meta (id text primary key, payload jsonb not null default '{}'::jsonb, updated_at timestamptz default now()); alter table public.voith_suite_meta enable row level security; create policy \"allow_all\" on public.voith_suite_meta for all using (true) with check (true);";
  const syncBar = document.createElement("div");
  syncBar.style.cssText = "margin-top:12px;padding:10px 14px;border-radius:10px;background:rgba(2,132,199,.08);border:1px solid rgba(2,132,199,.3);display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;font-size:12px;";
  syncBar.innerHTML =
    `<span><strong>Sincroniza\u00e7\u00e3o PC &harr; Celular (Hist\u00f3rico, Lixeira, Favoritos e RBAC):</strong> Ativa automaticamente ao criar a tabela <code>voith_suite_meta</code> no Supabase.</span>` +
    `<div style="display:flex;gap:6px;">` +
      `<button type="button" id="vu-copy-sql" class="vu-btn-sm">Copiar SQL Supabase</button>` +
      `<button type="button" id="vu-sync-now" class="vu-btn-sm">Sincronizar Agora</button>` +
    `</div>`;
  syncBar.querySelector("#vu-copy-sql").onclick = async () => { await copyText(sqlSnippet); toast("SQL copiado! Cole no SQL Editor do Supabase e clique em Run.", "success", 5000); };
  syncBar.querySelector("#vu-sync-now").onclick = async () => { await cloud.syncExtraMetaWithCloud(true); toast("Sincroniza\u00e7\u00e3o enviada para a nuvem!", "success"); };
  card.appendChild(syncBar);
}

export function openDownloadPage() {
  window.open("https://github.com/carvpab/voith-metrologia-app/releases/latest", "_blank", "noopener");
}