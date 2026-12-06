// ============================================================================
// REPOSITÓRIO PRIVADO GITHUB: jirineu/dados-herkon
// Banco de dados lido e salvo exclusivamente no repositório via Token.
// Nenhum dado pré-populado/hardcoded no código.
// ============================================================================
const GITHUB_CFG = {
  owner: "jirineu",
  repo: "dados-herkon",
  branch: "main",
  path: "herkon_db.json"
};

const SESSION_KEY = "herkon_mobile_session_v1";
const CACHE_KEY = "herkon_mobile_cache_v1";

// ============================================================================
// ESTADO VAZIO (PREENCHIDO PELO REPOSITÓRIO / USUÁRIO)
// ============================================================================
let db = {
  users: [],
  products: [],
  sales: [],
  logs: [],
  config: { gasPrice: 0, consumption: 0 }
};

let session = null; // { cadastro, token }
let remoteSha = null;

// Estado de filtros e rascunho de venda
let summaryPeriod = "MONTH"; // DAY | WEEK | FORTNIGHT | MONTH | M3 | M6 | Y1 | ALL
let saleMonthFilter = "ALL";
let stockStatusFilter = "ALL";

let pickedDraftProductId = null;
let saleCartItems = []; // [{ productId, name, cost, qty, price }]
let discountMode = "BRL"; // BRL | PCT

// ============================================================================
// HELPERS
// ============================================================================
function brl(v) {
  return Number(v || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function toast(msg) {
  const box = document.getElementById("toast-box");
  if (!box) return;
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => el.remove(), 3000);
}

function setSyncBadge(txt, err = false) {
  const pill = document.getElementById("sync-indicator");
  if (!pill) return;
  pill.textContent = txt;
  pill.style.background = err ? "rgba(239, 68, 68, 0.16)" : "rgba(16, 185, 129, 0.14)";
  pill.style.color = err ? "#fca5a5" : "#6ee7b7";
}

async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, "0")).join("");
}

function toB64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  bytes.forEach(b => (bin += String.fromCharCode(b)));
  return btoa(bin);
}

function fromB64(b64) {
  const bin = atob(b64.replace(/\n/g, ""));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function triggerFileDownload(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

// ============================================================================
// GITHUB API (BANCO NO REPOSITÓRIO PRIVADO)
// ============================================================================
function apiUrl() {
  return `https://api.github.com/repos/${GITHUB_CFG.owner}/${GITHUB_CFG.repo}/contents/${GITHUB_CFG.path}`;
}

async function pullRemoteDb(token) {
  const res = await fetch(`${apiUrl()}?ref=${GITHUB_CFG.branch}&t=${Date.now()}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json"
    }
  });

  if (res.status === 401 || res.status === 403) {
    throw new Error("Token inválido ou sem acesso ao repositório privado.");
  }

  if (res.status === 404) {
    remoteSha = null;
    db = {
      users: [],
      products: [],
      sales: [],
      logs: [],
      config: { gasPrice: 0, consumption: 0 }
    };
    return { isNew: true };
  }

  if (!res.ok) throw new Error(`Erro GitHub (${res.status}).`);

  const data = await res.json();
  remoteSha = data.sha;
  const parsed = JSON.parse(fromB64(data.content));

  db = {
    users: Array.isArray(parsed.users) ? parsed.users : [],
    products: Array.isArray(parsed.products) ? parsed.products : [],
    sales: Array.isArray(parsed.sales) ? parsed.sales : [],
    logs: Array.isArray(parsed.logs) ? parsed.logs : [],
    config: {
      gasPrice: Number(parsed.config?.gasPrice ?? 0),
      consumption: Number(parsed.config?.consumption ?? 0)
    }
  };

  localStorage.setItem(CACHE_KEY, JSON.stringify(db));
  return { isNew: false };
}

async function pushRemoteDb(msg = "Atualização") {
  if (!session?.token) return;
  setSyncBadge("Salvando...");
  localStorage.setItem(CACHE_KEY, JSON.stringify(db));

  const payload = {
    message: `${msg} (${session.cadastro})`,
    content: toB64(JSON.stringify(db, null, 2)),
    branch: GITHUB_CFG.branch
  };
  if (remoteSha) payload.sha = remoteSha;

  try {
    let res = await fetch(apiUrl(), {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${session.token}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload)
    });

    if (res.status === 409) {
      const head = await fetch(`${apiUrl()}?ref=${GITHUB_CFG.branch}&t=${Date.now()}`, {
        headers: { Authorization: `Bearer ${session.token}` }
      });
      if (head.ok) {
        payload.sha = (await head.json()).sha;
        res = await fetch(apiUrl(), {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${session.token}`,
            Accept: "application/vnd.github+json",
            "Content-Type": "application/json"
          },
          body: JSON.stringify(payload)
        });
      }
    }

    if (!res.ok) throw new Error(`Falha ${res.status}`);
    const out = await res.json();
    remoteSha = out.content.sha;
    setSyncBadge("Sincronizado");
  } catch (e) {
    console.error(e);
    setSyncBadge("Erro sync", true);
    toast("Salvo em cache. Falha ao gravar no GitHub.");
  }
}

function logAction(action) {
  db.logs.unshift({
    action,
    user: session ? session.cadastro : "",
    at: new Date().toLocaleString("pt-BR")
  });
  if (db.logs.length > 100) db.logs.length = 100;
}

// ============================================================================
// POP-UP MODELADO DE LISTAS (SEM LISTA PADRÃO DO NAVEGADOR)
// ============================================================================
const customListModal = document.getElementById("custom-list-modal");
const customListTitle = document.getElementById("custom-list-title");
const customListSearchWrap = document.getElementById("custom-list-search-wrap");
const customListSearch = document.getElementById("custom-list-search");
const customListOptions = document.getElementById("custom-list-options");

let currentPopupConfig = null;

function openCustomListPopup({ title, searchable = false, items = [], selectedValue = null, onSelect }) {
  currentPopupConfig = { items, selectedValue, onSelect };
  customListTitle.textContent = title;
  customListSearch.value = "";
  customListSearchWrap.classList.toggle("hidden", !searchable);
  renderCustomPopupOptions("");
  customListModal.classList.remove("hidden");
  if (searchable) setTimeout(() => customListSearch.focus(), 60);
}

function renderCustomPopupOptions(filterText) {
  if (!currentPopupConfig) return;
  const q = filterText.trim().toLowerCase();
  const list = currentPopupConfig.items.filter(item => {
    if (!q) return true;
    const hay = `${item.label} ${item.sub || ""} ${item.badge || ""}`.toLowerCase();
    return hay.includes(q);
  });

  if (!list.length) {
    customListOptions.innerHTML = `<p class="muted-txt">Nenhuma opção encontrada.</p>`;
    return;
  }

  customListOptions.innerHTML = list.map((item, idx) => {
    const isSel = String(item.value) === String(currentPopupConfig.selectedValue);
    return `
      <button type="button" class="popup-option-btn ${isSel ? "selected" : ""}" data-opt-idx="${idx}">
        <div>
          <div class="popup-opt-main">${esc(item.label)}</div>
          ${item.sub ? `<div class="popup-opt-sub">${esc(item.sub)}</div>` : ""}
        </div>
        ${item.badge ? `<span class="popup-opt-badge">${esc(item.badge)}</span>` : ""}
      </button>
    `;
  }).join("");

  customListOptions.querySelectorAll(".popup-option-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.optIdx);
      const chosen = list[idx];
      const cb = currentPopupConfig.onSelect;
      closeCustomListPopup();
      if (cb && chosen) cb(chosen);
    });
  });
}

function closeCustomListPopup() {
  customListModal.classList.add("hidden");
  currentPopupConfig = null;
}

customListSearch.addEventListener("input", () => renderCustomPopupOptions(customListSearch.value));
document.getElementById("close-custom-list").addEventListener("click", closeCustomListPopup);
customListModal.addEventListener("click", e => {
  if (e.target === customListModal) closeCustomListPopup();
});

// ============================================================================
// TELAS DE ACESSO: ESCOLHA -> TELA LOGAR | TELA CRIAR LOGIN
// ============================================================================
const screens = {
  choice: document.getElementById("auth-choice-screen"),
  login: document.getElementById("login-screen"),
  register: document.getElementById("register-screen"),
  app: document.getElementById("app-shell")
};

function showScreen(name) {
  Object.values(screens).forEach(el => el.classList.add("hidden"));
  screens[name].classList.remove("hidden");
  document.getElementById("login-feedback").classList.add("hidden");
  document.getElementById("register-feedback").classList.add("hidden");
}

document.getElementById("go-to-login").addEventListener("click", () => showScreen("login"));
document.getElementById("go-to-create").addEventListener("click", () => showScreen("register"));
document.querySelectorAll("[data-back='choice']").forEach(btn =>
  btn.addEventListener("click", () => showScreen("choice"))
);

function startSession(sess) {
  session = sess;
  localStorage.setItem(SESSION_KEY, JSON.stringify(sess));
  showScreen("app");
  document.getElementById("session-user-label").textContent = sess.cadastro;
  syncFormDefaults();
  renderAll();
}

// Tela Logar: pede cadastro, senha e token
document.getElementById("login-form").addEventListener("submit", async e => {
  e.preventDefault();
  const fb = document.getElementById("login-feedback");
  fb.classList.add("hidden");

  const cadastro = document.getElementById("login-cadastro").value.trim();
  const password = document.getElementById("login-password").value;
  const token = document.getElementById("login-token").value.trim();

  try {
    const { isNew } = await pullRemoteDb(token);
    const passHash = await sha256(password);

    if (isNew || db.users.length === 0) {
      db.users.push({ cadastro, passHash });
      session = { cadastro, token };
      logAction(`Login inicial: ${cadastro}`);
      await pushRemoteDb(`Login inicial ${cadastro}`);
      startSession(session);
      toast("Conectado com sucesso!");
      return;
    }

    const user = db.users.find(u => u.cadastro.toLowerCase() === cadastro.toLowerCase());
    if (!user) {
      fb.textContent = "Cadastro não encontrado.";
      fb.classList.remove("hidden");
      return;
    }
    if (user.passHash !== passHash) {
      fb.textContent = "Senha incorreta.";
      fb.classList.remove("hidden");
      return;
    }

    startSession({ cadastro: user.cadastro, token });
    toast(`Bem-vindo, ${user.cadastro}!`);
  } catch (err) {
    fb.textContent = err.message;
    fb.classList.remove("hidden");
  }
});

// Tela Criar um Login: pede cadastro, senha e token
document.getElementById("register-form").addEventListener("submit", async e => {
  e.preventDefault();
  const fb = document.getElementById("register-feedback");
  fb.classList.add("hidden");

  const cadastro = document.getElementById("reg-cadastro").value.trim();
  const password = document.getElementById("reg-password").value;
  const token = document.getElementById("reg-token").value.trim();

  try {
    await pullRemoteDb(token);

    if (db.users.some(u => u.cadastro.toLowerCase() === cadastro.toLowerCase())) {
      fb.textContent = "Esse cadastro já existe.";
      fb.classList.remove("hidden");
      return;
    }

    const passHash = await sha256(password);
    db.users.push({ cadastro, passHash });
    session = { cadastro, token };
    logAction(`Novo login criado: ${cadastro}`);
    await pushRemoteDb(`Novo usuário ${cadastro}`);
    startSession(session);
    toast("Login criado e conectado!");
  } catch (err) {
    fb.textContent = err.message;
    fb.classList.remove("hidden");
  }
});

// Logout
document.getElementById("btn-logout").addEventListener("click", () => {
  localStorage.removeItem(SESSION_KEY);
  session = null;
  remoteSha = null;
  saleCartItems = [];
  pickedDraftProductId = null;
  closeSidebarMobile();
  document.getElementById("login-password").value = "";
  showScreen("choice");
  toast("Logout realizado.");
});

async function restoreSession() {
  const raw = localStorage.getItem(SESSION_KEY);
  if (!raw) return;

  try {
    const saved = JSON.parse(raw);
    if (!saved?.cadastro || !saved?.token) return;

    const cached = localStorage.getItem(CACHE_KEY);
    if (cached) db = JSON.parse(cached);

    startSession(saved);
    await pullRemoteDb(saved.token);
    renderAll();
  } catch (err) {
    setSyncBadge("Offline", true);
  }
}

// ============================================================================
// MENU LATERAL MOBILE + POP-UP DE USUÁRIOS + DOWNLOAD NO MENU SUPERIOR
// ============================================================================
const sidebar = document.getElementById("sidebar");
const backdrop = document.getElementById("sidebar-backdrop");
const usersPopover = document.getElementById("users-popover");
const downloadPopover = document.getElementById("download-popover");

function openSidebarMobile() {
  sidebar.classList.add("open");
  backdrop.classList.remove("hidden");
}

function closeSidebarMobile() {
  sidebar.classList.remove("open");
  backdrop.classList.add("hidden");
  usersPopover.classList.add("hidden");
  downloadPopover.classList.add("hidden");
}

document.getElementById("open-sidebar-mobile").addEventListener("click", openSidebarMobile);
document.getElementById("close-sidebar-mobile").addEventListener("click", closeSidebarMobile);
backdrop.addEventListener("click", closeSidebarMobile);

document.getElementById("btn-users-popup").addEventListener("click", e => {
  e.stopPropagation();
  downloadPopover.classList.add("hidden");
  renderUsersPopupList();
  usersPopover.classList.toggle("hidden");
});
document.getElementById("close-users-popup").addEventListener("click", () => usersPopover.classList.add("hidden"));

document.getElementById("btn-download-popup").addEventListener("click", e => {
  e.stopPropagation();
  usersPopover.classList.add("hidden");
  downloadPopover.classList.toggle("hidden");
});
document.getElementById("close-download-popup").addEventListener("click", () => downloadPopover.classList.add("hidden"));

document.addEventListener("click", e => {
  if (!usersPopover.contains(e.target) && e.target.id !== "btn-users-popup") {
    usersPopover.classList.add("hidden");
  }
  if (!downloadPopover.contains(e.target) && e.target.id !== "btn-download-popup") {
    downloadPopover.classList.add("hidden");
  }
});

function renderUsersPopupList() {
  const ul = document.getElementById("users-name-list");
  if (!db.users.length) {
    ul.innerHTML = `<li class="muted-txt">Nenhum usuário</li>`;
    return;
  }
  ul.innerHTML = db.users.map(u => `<li>${esc(u.cadastro)}</li>`).join("");
}

document.getElementById("dl-json").addEventListener("click", () => {
  triggerFileDownload("dados_herkon.json", JSON.stringify(db, null, 2), "application/json");
  toast("JSON baixado!");
  downloadPopover.classList.add("hidden");
});

document.getElementById("dl-estoque-csv").addEventListener("click", () => {
  const header = "ID,Produto,Custo,Venda,Estoque,Minimo,Usuario\n";
  const rows = db.products.map(p =>
    `${p.id},"${String(p.name).replace(/"/g, '""')}",${p.cost},${p.price},${p.stock},${p.minStock},"${p.by || ""}"`
  );
  triggerFileDownload("estoque_herkon.csv", "\uFEFF" + header + rows.join("\n"), "text/csv;charset=utf-8;");
  toast("Estoque CSV baixado!");
  downloadPopover.classList.add("hidden");
});

document.getElementById("dl-vendas-csv").addEventListener("click", () => {
  const header = "Data,Cliente,Itens,Subtotal,Desconto,Total_Venda,KM,Preco_Gasolina,Custo_Gasolina,Lucro_Liquido,Usuario\n";
  const rows = db.sales.map(s => {
    const resumoItens = Array.isArray(s.items)
      ? s.items.map(i => `${i.qty}x ${i.name}`).join(" | ")
      : `${s.qty || 0}x ${s.productName || ""}`;
    return `${s.date},"${String(s.client || "").replace(/"/g, '""')}","${String(resumoItens).replace(/"/g, '""')}",${s.subtotal ?? s.totalSale ?? 0},${s.discountAmount ?? 0},${s.totalSale ?? 0},${s.km ?? 0},${s.gasPrice ?? 0},${s.gasCost ?? 0},${s.netProfit ?? 0},"${s.by || ""}"`;
  });
  triggerFileDownload("vendas_herkon.csv", "\uFEFF" + header + rows.join("\n"), "text/csv;charset=utf-8;");
  toast("Vendas CSV baixado!");
  downloadPopover.classList.add("hidden");
});

// Navegação
const TITLES = {
  dashboard: "Resumo",
  "nova-venda": "Nova Venda",
  "historico-vendas": "Histórico",
  estoque: "Estoque",
  configuracoes: "Combustível"
};

document.querySelectorAll(".nav-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    const view = btn.dataset.view;
    document.querySelectorAll(".nav-btn").forEach(b => b.classList.remove("active"));
    btn.classList.add("active");

    document.querySelectorAll(".view-panel").forEach(p => p.classList.add("hidden"));
    document.getElementById(`view-${view}`).classList.remove("hidden");
    document.getElementById("view-title").textContent = TITLES[view] || "";
    closeSidebarMobile();
  });
});

document.getElementById("btn-sync").addEventListener("click", async () => {
  if (!session?.token) return;
  setSyncBadge("Sincronizando...");
  try {
    await pullRemoteDb(session.token);
    renderAll();
    setSyncBadge("Sincronizado");
    toast("Dados sincronizados!");
  } catch (e) {
    setSyncBadge("Erro sync", true);
    toast(e.message);
  }
});

// ============================================================================
// FILTRO DE PERÍODO DO RESUMO (DIA, SEMANA, QUINZENA, MÊS, 3M, 6M, 1 ANO)
// ============================================================================
const PERIOD_OPTIONS = [
  { value: "DAY", label: "Dia", sub: "Vendas de hoje" },
  { value: "WEEK", label: "Semana", sub: "Últimos 7 dias" },
  { value: "FORTNIGHT", label: "Quinzena", sub: "Últimos 15 dias" },
  { value: "MONTH", label: "Mês", sub: "Mês atual" },
  { value: "M3", label: "3 Meses", sub: "Últimos 3 meses" },
  { value: "M6", label: "6 Meses", sub: "Últimos 6 meses" },
  { value: "Y1", label: "1 Ano", sub: "Últimos 12 meses" },
  { value: "ALL", label: "Todo período", sub: "Todas as vendas" }
];

function parseSaleDate(dateStr) {
  if (!dateStr) return null;
  const parts = String(dateStr).split("-");
  if (parts.length !== 3) return null;
  const dt = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  return Number.isNaN(dt.getTime()) ? null : dt;
}

function isSaleInSummaryPeriod(sale, period) {
  if (period === "ALL") return true;
  const dt = parseSaleDate(sale.date);
  if (!dt) return false;

  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const saleDay = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate());

  if (period === "DAY") {
    return saleDay.getTime() === startToday.getTime();
  }
  if (period === "MONTH") {
    return dt.getFullYear() === now.getFullYear() && dt.getMonth() === now.getMonth();
  }

  const diffDays = Math.floor((startToday.getTime() - saleDay.getTime()) / 86400000);
  if (period === "WEEK") return diffDays >= 0 && diffDays < 7;
  if (period === "FORTNIGHT") return diffDays >= 0 && diffDays < 15;

  const cutoff = new Date(startToday);
  if (period === "M3") cutoff.setMonth(cutoff.getMonth() - 3);
  else if (period === "M6") cutoff.setMonth(cutoff.getMonth() - 6);
  else if (period === "Y1") cutoff.setFullYear(cutoff.getFullYear() - 1);

  return saleDay >= cutoff && saleDay <= startToday;
}

document.getElementById("btn-period-popup").addEventListener("click", () => {
  openCustomListPopup({
    title: "Período do Resumo",
    searchable: false,
    items: PERIOD_OPTIONS.map(o => ({
      value: o.value,
      label: o.label,
      sub: o.sub
    })),
    selectedValue: summaryPeriod,
    onSelect: chosen => {
      summaryPeriod = chosen.value;
      document.getElementById("period-label").textContent = chosen.label;
      renderDashboard();
    }
  });
});

// ============================================================================
// VENDAS: MÚLTIPLOS ITENS, DESCONTO TOTAL, GASOLINA & ABATIMENTO DE ESTOQUE
// ============================================================================
function syncFormDefaults() {
  document.getElementById("sale-date").value = new Date().toISOString().split("T")[0];
  document.getElementById("sale-gas").value = db.config.gasPrice ?? 0;
  document.getElementById("cfg-gas").value = db.config.gasPrice ?? 0;
  document.getElementById("cfg-consumo").value = db.config.consumption ?? 0;
}

function setDraftProduct(prod) {
  const banner = document.getElementById("sale-selected-product-banner");
  if (!prod) {
    pickedDraftProductId = null;
    banner.innerHTML = `<span class="muted-txt">Nenhum produto selecionado</span>`;
    document.getElementById("draft-price").value = "0.00";
    return;
  }
  pickedDraftProductId = prod.id;
  document.getElementById("draft-price").value = Number(prod.price || 0).toFixed(2);
  banner.innerHTML = `
    <strong>#${prod.id} • ${esc(prod.name)}</strong><br/>
    <span class="muted-txt">Custo: ${brl(prod.cost)} • Estoque: <strong class="${prod.stock <= 0 ? "c-red" : "c-green"}">${prod.stock}</strong></span>
  `;
}

document.getElementById("btn-open-product-picker").addEventListener("click", () => {
  if (!db.products.length) {
    return toast("Cadastre produtos no estoque primeiro.");
  }
  openCustomListPopup({
    title: "Escolher Produto",
    searchable: true,
    items: db.products.map(p => ({
      value: p.id,
      label: `#${p.id} • ${p.name}`,
      sub: `Custo ${brl(p.cost)} • Venda ${brl(p.price)}`,
      badge: `Est: ${p.stock}`,
      raw: p
    })),
    selectedValue: pickedDraftProductId,
    onSelect: chosen => setDraftProduct(chosen.raw)
  });
});

document.getElementById("btn-add-item-to-sale").addEventListener("click", () => {
  const prod = db.products.find(p => String(p.id) === String(pickedDraftProductId));
  if (!prod) return toast("Toque em 'Escolher Produto' primeiro.");

  const qty = Number(document.getElementById("draft-qty").value) || 0;
  const price = Number(document.getElementById("draft-price").value) || 0;
  if (qty <= 0) return toast("Informe uma quantidade válida.");

  const existing = saleCartItems.find(i => String(i.productId) === String(prod.id));
  const futureQty = (existing ? existing.qty : 0) + qty;
  if (prod.stock < futureQty && !confirm(`Estoque de "${prod.name}" é ${prod.stock} (total na venda: ${futureQty}). Adicionar mesmo assim?`)) {
    return;
  }

  if (existing) {
    existing.qty += qty;
    existing.price = price;
  } else {
    saleCartItems.push({
      productId: prod.id,
      name: prod.name,
      cost: Number(prod.cost || 0),
      qty,
      price
    });
  }

  document.getElementById("draft-qty").value = "1";
  renderSaleCartList();
  updateSaleCalc();
});

function renderSaleCartList() {
  const container = document.getElementById("sale-items-list");
  if (!saleCartItems.length) {
    container.innerHTML = `<p class="muted-txt">Adicione um ou mais produtos à venda.</p>`;
    return;
  }

  container.innerHTML = saleCartItems.map((item, idx) => {
    const lineTotal = item.qty * item.price;
    return `
      <div class="sale-item-row">
        <div class="sale-item-info">
          <div class="sale-item-title">${item.qty}x ${esc(item.name)}</div>
          <div class="sale-item-sub">${brl(item.price)} un. • Custo ${brl(item.cost)} un.</div>
        </div>
        <div class="sale-item-right">
          <strong>${brl(lineTotal)}</strong>
          <button type="button" class="icon-mini-del" onclick="removeSaleCartItem(${idx})" title="Remover">&times;</button>
        </div>
      </div>
    `;
  }).join("");
}

window.removeSaleCartItem = function (idx) {
  saleCartItems.splice(idx, 1);
  renderSaleCartList();
  updateSaleCalc();
};

// Modo de desconto total (R$ ou %)
document.querySelectorAll("[data-disc-mode]").forEach(btn => {
  btn.addEventListener("click", () => {
    discountMode = btn.dataset.discMode;
    document.querySelectorAll("[data-disc-mode]").forEach(b => b.classList.remove("active"));
    btn.classList.add("active");
    updateSaleCalc();
  });
});

function computeSaleSummary() {
  const subtotal = saleCartItems.reduce((acc, i) => acc + i.qty * i.price, 0);
  const itemsCost = saleCartItems.reduce((acc, i) => acc + i.qty * i.cost, 0);

  const rawDisc = Math.max(0, Number(document.getElementById("sale-discount-val").value) || 0);
  let discountAmount = discountMode === "PCT" ? subtotal * (Math.min(100, rawDisc) / 100) : rawDisc;
  if (discountAmount > subtotal) discountAmount = subtotal;

  const totalSale = Math.max(0, subtotal - discountAmount);
  const km = Math.max(0, Number(document.getElementById("sale-km").value) || 0);
  const gas = Math.max(0, Number(document.getElementById("sale-gas").value) || 0);
  const cons = Math.max(0, Number(db.config.consumption) || 0);

  const gasCost = cons > 0 ? (km / cons) * gas : 0;
  const netProfit = totalSale - itemsCost - gasCost;

  return { subtotal, discountAmount, totalSale, itemsCost, km, gas, cons, gasCost, netProfit };
}

function updateSaleCalc() {
  const c = computeSaleSummary();
  document.getElementById("calc-consumo-txt").textContent = c.cons.toFixed(1);
  document.getElementById("calc-subtotal").textContent = brl(c.subtotal);
  document.getElementById("calc-desconto").textContent = `- ${brl(c.discountAmount)}`;
  document.getElementById("calc-total").textContent = brl(c.totalSale);
  document.getElementById("calc-custo-item").textContent = brl(c.itemsCost);
  document.getElementById("calc-gas").textContent = brl(c.gasCost);
  document.getElementById("calc-lucro").textContent = brl(c.netProfit);
}

["sale-km", "sale-gas", "sale-discount-val"].forEach(id =>
  document.getElementById(id).addEventListener("input", updateSaleCalc)
);

document.getElementById("sale-form").addEventListener("submit", async e => {
  e.preventDefault();
  if (!saleCartItems.length) {
    return toast("Adicione pelo menos 1 produto à venda.");
  }

  const date = document.getElementById("sale-date").value;
  const client = document.getElementById("sale-client").value.trim();
  const c = computeSaleSummary();

  // Abate o estoque de todos os itens adicionados
  for (const item of saleCartItems) {
    const prod = db.products.find(p => String(p.id) === String(item.productId));
    if (prod) {
      prod.stock -= item.qty;
      prod.by = session.cadastro;
    }
  }

  db.config.gasPrice = c.gas;

  const totalQty = saleCartItems.reduce((a, i) => a + i.qty, 0);
  const resumoNome = saleCartItems.map(i => `${i.qty}x ${i.name}`).join(" + ");

  db.sales.unshift({
    id: Date.now(),
    date,
    client,
    items: structuredClone(saleCartItems),
    productName: resumoNome,
    qty: totalQty,
    subtotal: c.subtotal,
    discountMode,
    discountAmount: c.discountAmount,
    totalSale: c.totalSale,
    km: c.km,
    gasPrice: c.gas,
    gasCost: c.gasCost,
    netProfit: c.netProfit,
    by: session.cadastro
  });

  const descTxt = c.discountAmount > 0 ? ` (desc. ${brl(c.discountAmount)})` : "";
  logAction(`Venda p/ ${client}: ${resumoNome}${descTxt} = ${brl(c.totalSale)}`);

  saleCartItems = [];
  document.getElementById("sale-client").value = "";
  document.getElementById("sale-km").value = "0";
  document.getElementById("sale-discount-val").value = "0";
  renderSaleCartList();
  renderAll();
  await pushRemoteDb(`Venda ${client}`);
  toast("Venda salva e estoque abatido!");
});

// ============================================================================
// HISTÓRICO / CONSULTA DE VENDAS
// ============================================================================
const MONTH_OPTIONS = [
  { value: "ALL", label: "Todos os meses" },
  { value: "01", label: "Janeiro" },
  { value: "02", label: "Fevereiro" },
  { value: "03", label: "Março" },
  { value: "04", label: "Abril" },
  { value: "05", label: "Maio" },
  { value: "06", label: "Junho" },
  { value: "07", label: "Julho" },
  { value: "08", label: "Agosto" },
  { value: "09", label: "Setembro" },
  { value: "10", label: "Outubro" },
  { value: "11", label: "Novembro" },
  { value: "12", label: "Dezembro" }
];

document.getElementById("btn-month-picker").addEventListener("click", () => {
  openCustomListPopup({
    title: "Filtrar por Mês",
    searchable: false,
    items: MONTH_OPTIONS.map(m => ({ value: m.value, label: m.label })),
    selectedValue: saleMonthFilter,
    onSelect: chosen => {
      saleMonthFilter = chosen.value;
      document.getElementById("sale-month-label").textContent = chosen.label;
      renderSalesList();
    }
  });
});

function renderSalesList() {
  const list = document.getElementById("sales-cards-list");
  const q = document.getElementById("sale-search").value.trim().toLowerCase();

  const items = db.sales.filter(s => {
    const itensStr = Array.isArray(s.items)
      ? s.items.map(i => i.name).join(" ")
      : (s.productName || "");
    const okQ =
      !q ||
      (s.client || "").toLowerCase().includes(q) ||
      itensStr.toLowerCase().includes(q) ||
      (s.by || "").toLowerCase().includes(q);
    const okM = saleMonthFilter === "ALL" || (s.date || "").split("-")[1] === saleMonthFilter;
    return okQ && okM;
  });

  if (!items.length) {
    list.innerHTML = `<p class="muted-txt">Nenhuma venda encontrada.</p>`;
    return;
  }

  list.innerHTML = items.map(s => {
    const dt = s.date ? s.date.split("-").reverse().join("/") : "-";
    const linhas = Array.isArray(s.items) && s.items.length
      ? s.items.map(i => `${i.qty}x ${esc(i.name)} (${brl(i.qty * i.price)})`).join(" • ")
      : `${s.qty || 0}x ${esc(s.productName || "")}`;
    const discInfo = (Number(s.discountAmount) || 0) > 0
      ? `<span>Desc.: <strong>-${brl(s.discountAmount)}</strong></span>`
      : "";

    return `
      <div class="item-card">
        <div class="item-card-top">
          <div class="item-card-title">${esc(s.client)}</div>
          <strong class="c-green">${brl(s.totalSale)}</strong>
        </div>
        <div class="item-card-meta">
          <span>${linhas}</span>
        </div>
        <div class="item-card-meta">
          <span>${dt}</span>
          ${discInfo}
          <span>Gasolina: ${brl(s.gasCost)} (${s.km || 0} km)</span>
          <span>Lucro: <strong>${brl(s.netProfit)}</strong></span>
          <span>${esc(s.by || "")}</span>
        </div>
        <div class="item-card-actions">
          <button type="button" class="btn btn-danger-soft btn-sm" onclick="estornarVenda(${s.id})">Estornar</button>
        </div>
      </div>
    `;
  }).join("");
}

window.estornarVenda = async function (id) {
  const idx = db.sales.findIndex(s => s.id === id);
  if (idx === -1) return;
  const s = db.sales[idx];
  if (!confirm(`Estornar venda de "${s.client}"?`)) return;

  if (Array.isArray(s.items) && s.items.length) {
    s.items.forEach(item => {
      const prod = db.products.find(p => String(p.id) === String(item.productId));
      if (prod) {
        prod.stock += Number(item.qty || 0);
        prod.by = session.cadastro;
      }
    });
  } else if (s.productId) {
    const prod = db.products.find(p => String(p.id) === String(s.productId));
    if (prod) {
      prod.stock += Number(s.qty || 0);
      prod.by = session.cadastro;
    }
  }

  db.sales.splice(idx, 1);
  logAction(`Estorno de venda: ${s.client} (${brl(s.totalSale)})`);
  renderAll();
  await pushRemoteDb(`Estorno #${id}`);
  toast("Venda estornada e estoque devolvido!");
};

document.getElementById("sale-search").addEventListener("input", renderSalesList);

// ============================================================================
// GESTÃO COMPLETA DE ESTOQUE
// ============================================================================
const STOCK_FILTER_OPTIONS = [
  { value: "ALL", label: "Todos" },
  { value: "OK", label: "OK" },
  { value: "REPOR", label: "Repor Estoque" },
  { value: "ZERADO", label: "Zerado (0)" }
];

document.getElementById("btn-stock-filter-picker").addEventListener("click", () => {
  openCustomListPopup({
    title: "Filtrar Estoque",
    searchable: false,
    items: STOCK_FILTER_OPTIONS.map(o => ({ value: o.value, label: o.label })),
    selectedValue: stockStatusFilter,
    onSelect: chosen => {
      stockStatusFilter = chosen.value;
      document.getElementById("stock-filter-label").textContent = chosen.label;
      renderStockList();
    }
  });
});

function renderStockList() {
  const list = document.getElementById("stock-cards-list");
  const q = document.getElementById("stock-search").value.trim().toLowerCase();

  let costSum = 0;
  let saleSum = 0;
  let zerados = 0;
  let repor = 0;

  db.products.forEach(p => {
    const qty = Math.max(0, Number(p.stock) || 0);
    costSum += qty * Number(p.cost || 0);
    saleSum += qty * Number(p.price || 0);
    if (qty === 0) zerados++;
    if (qty < Number(p.minStock || 0)) repor++;
  });

  document.getElementById("est-custo-total").textContent = brl(costSum);
  document.getElementById("est-skus-count").textContent = `${db.products.length} produtos`;
  document.getElementById("est-venda-total").textContent = brl(saleSum);
  document.getElementById("est-margem-total").textContent = `Lucro pot.: ${brl(saleSum - costSum)}`;
  document.getElementById("est-zerados-qtd").textContent = zerados;
  document.getElementById("est-repor-qtd").textContent = `${repor} p/ repor`;

  const filtered = db.products.filter(p => {
    const okQ = !q || (p.name || "").toLowerCase().includes(q) || String(p.id).includes(q);
    if (!okQ) return false;
    if (stockStatusFilter === "ZERADO") return p.stock <= 0;
    if (stockStatusFilter === "REPOR") return p.stock < p.minStock;
    if (stockStatusFilter === "OK") return p.stock >= p.minStock;
    return true;
  });

  if (!filtered.length) {
    list.innerHTML = `<p class="muted-txt">Nenhum produto encontrado.</p>`;
    return;
  }

  list.innerHTML = filtered.map(p => {
    let tag = `<span class="tag tag-ok">OK</span>`;
    if (p.stock <= 0) tag = `<span class="tag tag-zerado">ZERADO</span>`;
    else if (p.stock < p.minStock) tag = `<span class="tag tag-repor">REPOR</span>`;

    return `
      <div class="item-card">
        <div class="item-card-top">
          <div class="item-card-title">#${p.id} • ${esc(p.name)}</div>
          ${tag}
        </div>
        <div class="item-card-meta">
          <span>Est.: <strong>${p.stock}</strong> (Mín: ${p.minStock})</span>
          <span>Custo: ${brl(p.cost)}</span>
          <span>Venda: <strong>${brl(p.price)}</strong></span>
          <span>${esc(p.by || "")}</span>
        </div>
        <div class="item-card-actions">
          <button type="button" class="btn btn-secondary btn-sm" onclick="editProd(${p.id})">Editar</button>
          <button type="button" class="btn btn-danger-soft btn-sm" onclick="removeProd(${p.id})">Excluir</button>
        </div>
      </div>
    `;
  }).join("");
}

document.getElementById("stock-search").addEventListener("input", renderStockList);

const prodModal = document.getElementById("prod-modal");

document.getElementById("btn-add-prod").addEventListener("click", () => {
  document.getElementById("prod-modal-title").textContent = "Novo Produto";
  document.getElementById("prod-id").value = "";
  document.getElementById("prod-name").value = "";
  document.getElementById("prod-cost").value = "";
  document.getElementById("prod-price").value = "";
  document.getElementById("prod-stock").value = "0";
  document.getElementById("prod-min").value = "1";
  prodModal.classList.remove("hidden");
});

window.editProd = function (id) {
  const p = db.products.find(x => x.id === id);
  if (!p) return;
  document.getElementById("prod-modal-title").textContent = `Editar #${p.id}`;
  document.getElementById("prod-id").value = p.id;
  document.getElementById("prod-name").value = p.name;
  document.getElementById("prod-cost").value = p.cost;
  document.getElementById("prod-price").value = p.price;
  document.getElementById("prod-stock").value = p.stock;
  document.getElementById("prod-min").value = p.minStock;
  prodModal.classList.remove("hidden");
};

function hideProdModal() {
  prodModal.classList.add("hidden");
}
document.getElementById("close-prod-modal").addEventListener("click", hideProdModal);
document.getElementById("cancel-prod-modal").addEventListener("click", hideProdModal);

document.getElementById("prod-form").addEventListener("submit", async e => {
  e.preventDefault();
  const idVal = document.getElementById("prod-id").value;
  const name = document.getElementById("prod-name").value.trim().toUpperCase();
  const cost = Number(document.getElementById("prod-cost").value);
  const price = Number(document.getElementById("prod-price").value);
  const stock = Number(document.getElementById("prod-stock").value);
  const minStock = Number(document.getElementById("prod-min").value);

  if (idVal) {
    const p = db.products.find(x => x.id === Number(idVal));
    if (p) {
      p.name = name;
      p.cost = cost;
      p.price = price;
      p.stock = stock;
      p.minStock = minStock;
      p.by = session.cadastro;
      logAction(`Editou estoque: ${name} (${stock})`);
    }
  } else {
    const nextId = db.products.length ? Math.max(...db.products.map(x => Number(x.id) || 0)) + 1 : 1;
    db.products.push({ id: nextId, name, cost, price, stock, minStock, by: session.cadastro });
    logAction(`Criou produto: ${name} (${stock})`);
  }

  hideProdModal();
  renderAll();
  await pushRemoteDb(`Estoque: ${name}`);
  toast("Estoque salvo!");
});

window.removeProd = async function (id) {
  const idx = db.products.findIndex(x => x.id === id);
  if (idx === -1) return;
  const p = db.products[idx];
  if (!confirm(`Excluir "${p.name}"?`)) return;

  db.products.splice(idx, 1);
  logAction(`Excluiu produto: ${p.name}`);
  renderAll();
  await pushRemoteDb(`Excluiu ${p.name}`);
  toast("Produto excluído.");
};

// ============================================================================
// CONFIGURAÇÃO DE GASOLINA & CONSUMO
// ============================================================================
document.getElementById("config-form").addEventListener("submit", async e => {
  e.preventDefault();
  db.config.gasPrice = Number(document.getElementById("cfg-gas").value) || 0;
  db.config.consumption = Number(document.getElementById("cfg-consumo").value) || 0;
  document.getElementById("sale-gas").value = db.config.gasPrice;

  logAction(`Combustível: ${brl(db.config.gasPrice)}/L | ${db.config.consumption} km/L`);
  renderAll();
  await pushRemoteDb("Atualizou combustível");
  toast("Configuração salva!");
});

// ============================================================================
// RESUMO / DASHBOARD
// ============================================================================
function renderDashboard() {
  const periodSales = db.sales.filter(s => isSaleInSummaryPeriod(s, summaryPeriod));

  const rev = periodSales.reduce((a, s) => a + (Number(s.totalSale) || 0), 0);
  const qtdSold = periodSales.reduce((a, s) => a + (Number(s.qty) || 0), 0);
  const gasTot = periodSales.reduce((a, s) => a + (Number(s.gasCost) || 0), 0);
  const profitTot = periodSales.reduce((a, s) => a + (Number(s.netProfit) || 0), 0);

  const estVal = db.products.reduce((a, p) => a + Math.max(0, Number(p.stock) || 0) * (Number(p.price) || 0), 0);
  const estQtd = db.products.reduce((a, p) => a + Math.max(0, Number(p.stock) || 0), 0);
  const reporList = db.products.filter(p => p.stock < p.minStock);

  document.getElementById("stat-faturamento").textContent = brl(rev);
  document.getElementById("stat-qtd-vendida").textContent = `${qtdSold} itens`;
  document.getElementById("stat-lucro").textContent = brl(profitTot);
  document.getElementById("stat-gas-total").textContent = `Gasolina: ${brl(gasTot)}`;
  document.getElementById("stat-estoque-val").textContent = brl(estVal);
  document.getElementById("stat-estoque-qtd").textContent = `${estQtd} un.`;
  document.getElementById("stat-repor").textContent = reporList.length;

  document.getElementById("gas-summary-pill").textContent =
    `${brl(db.config.gasPrice)}/L • ${Number(db.config.consumption || 0).toFixed(1)} km/L`;

  const reporBody = document.getElementById("dash-repor-body");
  reporBody.innerHTML = reporList.length
    ? reporList.slice(0, 10).map(p => `
        <tr>
          <td>${p.id}</td>
          <td>${esc(p.name)}</td>
          <td class="c-red"><strong>${p.stock}</strong></td>
          <td>${p.minStock}</td>
        </tr>
      `).join("")
    : `<tr><td colspan="4" class="muted-txt">Nenhum item pendente.</td></tr>`;

  const logsEl = document.getElementById("dash-logs");
  logsEl.innerHTML = db.logs.length
    ? db.logs.slice(0, 8).map(l => `
        <li>
          <div>${esc(l.action)}</div>
          <small>${esc(l.user)} • ${esc(l.at)}</small>
        </li>
      `).join("")
    : `<li class="muted-txt">Sem registros.</li>`;
}

function renderAll() {
  renderDashboard();
  renderSaleCartList();
  updateSaleCalc();
  renderSalesList();
  renderStockList();
  renderUsersPopupList();
}

// ============================================================================
// INSTALAÇÃO NA TELA INICIAL DO SMARTPHONE (BOTÃO NA TELA DE LOGIN)
// ============================================================================
let deferredInstallPrompt = null;

function isStandaloneMode() {
  return window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
}

function updateInstallButtonsVisibility() {
  const installed = isStandaloneMode();
  document.querySelectorAll("[data-install-app]").forEach(btn => {
    btn.classList.toggle("hidden", installed);
  });
}

window.addEventListener("beforeinstallprompt", e => {
  e.preventDefault();
  deferredInstallPrompt = e;
  updateInstallButtonsVisibility();
});

window.addEventListener("appinstalled", () => {
  deferredInstallPrompt = null;
  updateInstallButtonsVisibility();
  toast("Aplicativo instalado na tela inicial!");
});

document.querySelectorAll("[data-install-app]").forEach(btn => {
  btn.addEventListener("click", async () => {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      const { outcome } = await deferredInstallPrompt.userChoice;
      if (outcome === "accepted") toast("Instalando aplicativo...");
      deferredInstallPrompt = null;
      return;
    }

    const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
    if (isIos) {
      toast("No Safari, toque em Compartilhar e em 'Adicionar à Tela de Início'.");
    } else {
      toast("Use o menu do navegador (⋮) e toque em 'Adicionar à tela inicial'.");
    }
  });
});

updateInstallButtonsVisibility();

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(err => console.error("SW:", err));
  });
}

restoreSession();