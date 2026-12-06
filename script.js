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
  closeSidebarMobile();
  document.getElementById("login-password").value = "";
  showScreen("choice");
  toast("Logout realizado.");
});

// Login único automático até logout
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

// Pop-up de usuários (apenas nomes)
document.getElementById("btn-users-popup").addEventListener("click", e => {
  e.stopPropagation();
  downloadPopover.classList.add("hidden");
  renderUsersPopupList();
  usersPopover.classList.toggle("hidden");
});
document.getElementById("close-users-popup").addEventListener("click", () => usersPopover.classList.add("hidden"));

// Pop-up de download no menu superior lateral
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

// Downloads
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
  const header = "Data,Cliente,Produto,Qtd,Total_Venda,KM,Preco_Gasolina,Custo_Gasolina,Lucro_Liquido,Usuario\n";
  const rows = db.sales.map(s =>
    `${s.date},"${String(s.client).replace(/"/g, '""')}","${String(s.productName).replace(/"/g, '""')}",${s.qty},${s.totalSale},${s.km},${s.gasPrice},${s.gasCost},${s.netProfit},"${s.by || ""}"`
  );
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
// VENDAS, GASOLINA, CONSUMO DO VEÍCULO E ABATIMENTO AUTOMÁTICO
// ============================================================================
function syncFormDefaults() {
  document.getElementById("sale-date").value = new Date().toISOString().split("T")[0];
  document.getElementById("sale-gas").value = db.config.gasPrice ?? 0;
  document.getElementById("cfg-gas").value = db.config.gasPrice ?? 0;
  document.getElementById("cfg-consumo").value = db.config.consumption ?? 0;
}

function fillSaleProducts() {
  const sel = document.getElementById("sale-product");
  const prev = sel.value;

  if (!db.products.length) {
    sel.innerHTML = `<option value="">Cadastre um produto no estoque</option>`;
    onSaleProductChange();
    return;
  }

  sel.innerHTML = db.products
    .map(p => `<option value="${p.id}">#${p.id} - ${esc(p.name)} (${p.stock})</option>`)
    .join("");
  if (prev && db.products.some(p => String(p.id) === String(prev))) sel.value = prev;
  onSaleProductChange();
}

function onSaleProductChange() {
  const p = db.products.find(x => String(x.id) === String(document.getElementById("sale-product").value));
  const info = document.getElementById("sale-product-info");
  if (!p) {
    info.textContent = "Nenhum produto selecionado.";
    updateSaleCalc();
    return;
  }
  document.getElementById("sale-price").value = Number(p.price || 0).toFixed(2);
  info.innerHTML = `Custo: <strong>${brl(p.cost)}</strong> • Venda: <strong>${brl(p.price)}</strong> • Estoque: <strong class="${p.stock <= 0 ? "c-red" : "c-green"}">${p.stock}</strong>`;
  updateSaleCalc();
}

function updateSaleCalc() {
  const p = db.products.find(x => String(x.id) === String(document.getElementById("sale-product").value));
  const qty = Math.max(0, Number(document.getElementById("sale-qty").value) || 0);
  const price = Math.max(0, Number(document.getElementById("sale-price").value) || 0);
  const km = Math.max(0, Number(document.getElementById("sale-km").value) || 0);
  const gas = Math.max(0, Number(document.getElementById("sale-gas").value) || 0);
  const cons = Math.max(0, Number(db.config.consumption) || 0);

  const prodCostUnit = p ? Number(p.cost || 0) : 0;
  const totalSale = qty * price;
  const prodCost = qty * prodCostUnit;
  const gasCost = cons > 0 ? (km / cons) * gas : 0;
  const netProfit = totalSale - prodCost - gasCost;

  document.getElementById("calc-consumo-txt").textContent = cons.toFixed(1);
  document.getElementById("calc-total").textContent = brl(totalSale);
  document.getElementById("calc-custo-item").textContent = brl(prodCost);
  document.getElementById("calc-gas").textContent = brl(gasCost);
  document.getElementById("calc-lucro").textContent = brl(netProfit);
}

document.getElementById("sale-product").addEventListener("change", onSaleProductChange);
["sale-qty", "sale-price", "sale-km", "sale-gas"].forEach(id =>
  document.getElementById(id).addEventListener("input", updateSaleCalc)
);

document.getElementById("sale-form").addEventListener("submit", async e => {
  e.preventDefault();
  const p = db.products.find(x => String(x.id) === String(document.getElementById("sale-product").value));
  if (!p) return toast("Selecione um produto válido.");

  const date = document.getElementById("sale-date").value;
  const client = document.getElementById("sale-client").value.trim();
  const qty = Number(document.getElementById("sale-qty").value);
  const price = Number(document.getElementById("sale-price").value);
  const km = Number(document.getElementById("sale-km").value) || 0;
  const gasPrice = Number(document.getElementById("sale-gas").value) || 0;
  const cons = Number(db.config.consumption) || 0;

  if (qty <= 0) return toast("Quantidade inválida.");
  if (p.stock < qty && !confirm(`Estoque atual de "${p.name}" é ${p.stock}. Continuar?`)) return;

  const totalSale = qty * price;
  const gasCost = cons > 0 ? (km / cons) * gasPrice : 0;
  const netProfit = totalSale - qty * Number(p.cost || 0) - gasCost;

  db.config.gasPrice = gasPrice;
  p.stock -= qty;
  p.by = session.cadastro;

  db.sales.unshift({
    id: Date.now(),
    date,
    client,
    productId: p.id,
    productName: p.name,
    qty,
    price,
    totalSale,
    km,
    gasPrice,
    gasCost,
    netProfit,
    by: session.cadastro
  });

  logAction(`Venda: ${qty}x ${p.name} p/ ${client} (${brl(totalSale)})`);
  renderAll();
  await pushRemoteDb(`Venda ${qty}x ${p.name}`);

  document.getElementById("sale-client").value = "";
  document.getElementById("sale-qty").value = "1";
  document.getElementById("sale-km").value = "0";
  updateSaleCalc();
  toast("Venda salva e estoque abatido!");
});

function renderSalesList() {
  const list = document.getElementById("sales-cards-list");
  const q = document.getElementById("sale-search").value.trim().toLowerCase();
  const m = document.getElementById("sale-month").value;

  const items = db.sales.filter(s => {
    const okQ =
      !q ||
      (s.client || "").toLowerCase().includes(q) ||
      (s.productName || "").toLowerCase().includes(q) ||
      (s.by || "").toLowerCase().includes(q);
    const okM = m === "ALL" || (s.date || "").split("-")[1] === m;
    return okQ && okM;
  });

  if (!items.length) {
    list.innerHTML = `<p class="muted-txt">Nenhuma venda encontrada.</p>`;
    return;
  }

  list.innerHTML = items.map(s => {
    const dt = s.date ? s.date.split("-").reverse().join("/") : "-";
    return `
      <div class="item-card">
        <div class="item-card-top">
          <div class="item-card-title">${esc(s.client)} • ${s.qty}x ${esc(s.productName)}</div>
          <strong class="c-green">${brl(s.totalSale)}</strong>
        </div>
        <div class="item-card-meta">
          <span>${dt}</span>
          <span>${brl(s.gasCost)} (${s.km} km)</span>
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
  if (!confirm(`Estornar venda de ${s.qty}x "${s.productName}"?`)) return;

  const prod = db.products.find(p => p.id === s.productId);
  if (prod) {
    prod.stock += s.qty;
    prod.by = session.cadastro;
  }
  db.sales.splice(idx, 1);
  logAction(`Estorno: ${s.qty}x ${s.productName} (${s.client})`);
  renderAll();
  await pushRemoteDb(`Estorno #${id}`);
  toast("Venda estornada!");
};

document.getElementById("sale-search").addEventListener("input", renderSalesList);
document.getElementById("sale-month").addEventListener("change", renderSalesList);

// ============================================================================
// GESTÃO COMPLETA DE ESTOQUE (CRIAÇÃO, EDIÇÃO, EXCLUSÃO E ANÁLISE)
// ============================================================================
function renderStockList() {
  const list = document.getElementById("stock-cards-list");
  const q = document.getElementById("stock-search").value.trim().toLowerCase();
  const f = document.getElementById("stock-filter").value;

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
    if (f === "ZERADO") return p.stock <= 0;
    if (f === "REPOR") return p.stock < p.minStock;
    if (f === "OK") return p.stock >= p.minStock;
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
document.getElementById("stock-filter").addEventListener("change", renderStockList);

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
      if (outcome === "accepted") {
        toast("Instalando aplicativo...");
      }
      deferredInstallPrompt = null;
      return;
    }

    const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
    if (isIos) {
      toast("No Safari, toque em Compartilhar e depois em 'Adicionar à Tela de Início'.");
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
// ============================================================================
// RESUMO / DASHBOARD
// ============================================================================
function renderDashboard() {
  const rev = db.sales.reduce((a, s) => a + (Number(s.totalSale) || 0), 0);
  const qtdSold = db.sales.reduce((a, s) => a + (Number(s.qty) || 0), 0);
  const gasTot = db.sales.reduce((a, s) => a + (Number(s.gasCost) || 0), 0);
  const profitTot = db.sales.reduce((a, s) => a + (Number(s.netProfit) || 0), 0);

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
  fillSaleProducts();
  renderSalesList();
  renderStockList();
  renderUsersPopupList();
}

// ============================================================================
// SERVICE WORKER (ATALHO NA TELA INICIAL DO SMARTPHONE / PWA)
// ============================================================================
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(err => console.error("SW:", err));
  });
}

restoreSession();
