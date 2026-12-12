/* 数字图书馆页面脚本 */

type Dict = Record<string, unknown>;

function token(): string {
  try {
    return localStorage.getItem("hub_admin_token") || "";
  } catch {
    return "";
  }
}
function authHeaders(): Record<string, string> {
  const t = token();
  return t ? { Authorization: `Bearer ${t}` } : {};
}
function esc(v: unknown): string {
  return String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}
function fmtSize(n: number): string {
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
async function postJson(url: string, body: Dict) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...authHeaders() },
    body: JSON.stringify(body),
  });
  return res.json();
}

/* ============================== 数字图书馆 ============================== */
let libFilter = "all";
let libQuery = "";
let libItems: Dict[] = [];
let libAdmin = false;

const STATUS_LABEL: Record<string, string> = { want: "想读", reading: "在读", done: "读过" };
const bookCollator = new Intl.Collator("zh-CN", { numeric: true });
const SHELF_ARTICLES = "文章";
const SHELF_OTHER = "未分类";

function bookTags(book: Dict): string[] {
  return Array.isArray(book.tags) ? book.tags.map(String) : [];
}

/** 书架分组：文章单独一组，书籍按第一个标签分组（在书籍详情里编辑标签即可调整分类） */
function shelfFor(book: Dict): string {
  if (book.kind === "article") return SHELF_ARTICLES;
  return bookTags(book)[0]?.trim() || SHELF_OTHER;
}

function compareBooks(a: Dict, b: Dict): number {
  return bookCollator.compare(String(a.title), String(b.title));
}

function stars(n: number): string {
  return n > 0 ? "★".repeat(n) + "☆".repeat(5 - n) : "";
}

function coverHtml(b: Dict, cls = "lib-cover"): string {
  if (b.cover_url) return `<img class="${cls}" src="${esc(b.cover_url)}" alt="${esc(b.title)} 封面" loading="lazy" decoding="async" />`;
  return `<div class="${cls} lib-cover-ph"><span>${esc(b.title)}</span><em>${esc(b.author || "")}</em></div>`;
}

function renderLibrary() {
  const grid = document.querySelector<HTMLElement>("[data-lib-grid]");
  const meta = document.querySelector<HTMLElement>("[data-lib-meta]");
  if (!grid) return;
  const list = libItems
    .map((book) => ({ book, shelf: shelfFor(book) }))
    .filter(({ book }) => [book.title, book.author, ...bookTags(book)].some((value) =>
      String(value ?? "").normalize("NFKC").toLowerCase().includes(libQuery)));
  const shelfNames = Array.from(new Set(list.map((item) => item.shelf)))
    .sort((a, b) => (a === SHELF_OTHER ? 1 : b === SHELF_OTHER ? -1 : a === SHELF_ARTICLES ? 1 : b === SHELF_ARTICLES ? -1 : bookCollator.compare(a, b)));
  if (libFilter !== "all" && !shelfNames.includes(libFilter)) shelfNames.push(libFilter);
  const groups = shelfNames.map((name, index) => ({
    id: name,
    key: `s${index}`,
    label: esc(name),
    books: list.filter((item) => item.shelf === name).map((item) => item.book).sort(compareBooks),
  }));
  const filters = document.querySelector<HTMLElement>("[data-lib-filters]");
  if (filters) {
    const focused = (document.activeElement as HTMLElement | null)?.dataset.libFilter;
    const active = [{ id: "all", label: "全部", count: list.length },
      ...groups.filter((s) => s.books.length || s.id === libFilter).map((s) => ({ ...s, count: s.books.length }))];
    filters.innerHTML = active.map((s) =>
      `<button type="button" class="filter-tab${s.id === libFilter ? " active" : ""}" data-lib-filter="${esc(s.id)}" aria-pressed="${s.id === libFilter}">${s.label}<span>${s.count}</span></button>`).join("");
    if (focused) filters.querySelector<HTMLButtonElement>(`[data-lib-filter="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  }
  const shown = groups.filter((s) => s.books.length && (libFilter === "all" || s.id === libFilter));
  if (meta) {
    const count = shown.reduce((total, shelf) => total + shelf.books.length, 0);
    meta.textContent = `${libQuery ? "找到" : "共"} ${count} 项`;
  }
  if (!shown.length) {
    grid.innerHTML = `<div class="card app-empty">${libItems.length ? "此分类没有匹配项。" : "书架还是空的。"}</div>`;
    return;
  }
  grid.innerHTML = shown.map((shelf) => `<section class="lib-shelf" aria-labelledby="shelf-${shelf.key}">
    <h2 id="shelf-${shelf.key}">${shelf.label}</h2>
    <div class="lib-grid">${shelf.books.map((b) =>
      `<button type="button" class="lib-item" data-lib-open="${esc(b.id)}" id="${esc(b.id)}">
        ${coverHtml(b)}
        <span class="lib-title">${esc(b.title)}</span>
        ${b.author ? `<span class="lib-author">${esc(b.author)}</span>` : ""}
        ${libAdmin && b.is_public === false ? `<span class="lib-tags"><span class="chip">未公开</span></span>` : ""}
      </button>`).join("")}</div>
    </section>`).join("");
  grid.querySelectorAll<HTMLButtonElement>("[data-lib-open]").forEach((el) => {
    el.onclick = () => openBook(el.dataset.libOpen || "");
  });
}

function closeModal() {
  const m = document.querySelector<HTMLElement>("[data-lib-modal]");
  if (m) m.hidden = true;
}

function openBook(id: string) {
  const b = libItems.find((x) => x.id === id);
  const m = document.querySelector<HTMLElement>("[data-lib-modal]");
  const body = document.querySelector<HTMLElement>("[data-lib-modal-body]");
  if (!b || !m || !body) return;
  const tags = (b.tags as string[]) || [];
  const fileUrl = `/media/library/file/${encodeURIComponent(String(b.id))}?t=${encodeURIComponent(token())}`;
  const fmt = String(b.format || "").toLowerCase();

  let actions = "";
  if (b.url) actions += `<a class="btn compact-btn" href="${esc(b.url)}" target="_blank" rel="noopener noreferrer">阅读原文 ↗</a>`;
  if (b.has_file) {
    if (libAdmin) {
      if (fmt === "epub") actions += `<button type="button" class="btn primary compact-btn" data-lib-read-epub>在线阅读</button>`;
      else if (fmt === "pdf" || fmt === "txt") actions += `<a class="btn primary compact-btn" href="${fileUrl}" target="_blank" rel="noopener">在线阅读</a>`;
      actions += `<a class="btn compact-btn" href="${fileUrl}&dl=1">下载 ${esc(b.format)} · ${fmtSize(Number(b.file_size || 0))}</a>`;
    } else {
      actions += `<span class="lib-lock">🔒 登录站长后可在线阅读与下载</span>`;
    }
  }

  const adminPanel = libAdmin
    ? `<form class="lib-edit" data-lib-edit>
        <div class="lib-edit-grid">
          <label>书名<input class="input-control" name="title" value="${esc(b.title)}" /></label>
          <label>作者<input class="input-control" name="author" value="${esc(b.author)}" /></label>
          <label>标签（逗号分隔）<input class="input-control" name="tags" value="${esc(tags.join(","))}" /></label>
          <label>评分<select class="input-control" name="rating">${[0, 1, 2, 3, 4, 5].map((n) => `<option value="${n}"${Number(b.rating) === n ? " selected" : ""}>${n ? stars(n) : "不评分"}</option>`).join("")}</select></label>
          <label>状态<select class="input-control" name="status">${Object.entries(STATUS_LABEL).map(([k, v]) => `<option value="${k}"${b.status === k ? " selected" : ""}>${v}</option>`).join("")}</select></label>
          <label>原文链接<input class="input-control" name="url" value="${esc(b.url)}" placeholder="https://" /></label>
        </div>
        <label>简介（访客可见）<textarea class="input-control" name="summary" rows="3">${esc(b.summary)}</textarea></label>
        <label>读书笔记（仅站长可见）<textarea class="input-control" name="notes" rows="5">${esc(b.notes)}</textarea></label>
        <label class="lib-check"><input type="checkbox" name="is_public"${b.is_public !== false ? " checked" : ""} /> 在书架上对访客显示</label>
        <div class="lib-edit-actions">
          <label class="btn compact-btn">换封面<input type="file" accept="image/*" data-lib-cover hidden /></label>
          <button type="button" class="btn compact-btn lib-danger" data-lib-delete>删除</button>
          <span class="lib-edit-msg" data-lib-edit-msg></span>
          <button type="submit" class="btn primary compact-btn">保存</button>
        </div>
      </form>`
    : "";

  body.innerHTML = `
    <div class="modal-head">
      <div><span class="kicker">${b.kind === "article" ? "ARTICLE" : "BOOK"}</span></div>
      <button type="button" class="icon-close-btn" data-lib-close aria-label="关闭">✕</button>
    </div>
    <div class="lib-detail">
      ${coverHtml(b, "lib-cover lib-cover-lg")}
      <div>
        <h2>${esc(b.title)}</h2>
        <div class="lib-author">${esc(b.author)}</div>
        <div class="lib-rating">${stars(Number(b.rating || 0))} ${b.status ? `<span class="chip">${STATUS_LABEL[String(b.status)] || ""}</span>` : ""}</div>
        ${tags.length ? `<div class="lab-topics">${tags.map((t) => `<span class="chip">${esc(t)}</span>`).join("")}</div>` : ""}
        <p class="lib-summary">${esc(b.summary || "暂无简介")}</p>
        <div class="lib-actions">${actions}</div>
      </div>
    </div>
    ${adminPanel}`;
  m.hidden = false;

  body.querySelector<HTMLButtonElement>("[data-lib-close]")!.onclick = closeModal;
  body.querySelector<HTMLButtonElement>("[data-lib-read-epub]")?.addEventListener("click", () => void openEpub(b));

  const form = body.querySelector<HTMLFormElement>("[data-lib-edit]");
  if (form) {
    const msg = body.querySelector<HTMLElement>("[data-lib-edit-msg]");
    form.onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(form);
      const payload: Dict = { id: b.id, is_public: fd.get("is_public") === "on" };
      for (const k of ["title", "author", "tags", "status", "url", "summary", "notes"]) payload[k] = String(fd.get(k) || "");
      payload.rating = Number(fd.get("rating") || 0);
      const r = await postJson("/api/library/update", payload);
      if (msg) msg.textContent = r.ok ? "已保存" : r.error || "保存失败";
      if (r.ok) {
        await loadLibrary();
        openBook(String(b.id));
      }
    };
    body.querySelector<HTMLButtonElement>("[data-lib-delete]")!.onclick = async () => {
      if (!confirm(`确定删除《${b.title}》吗？书籍文件和封面会一起删除，无法恢复。`)) return;
      const r = await postJson("/api/library/delete", { id: b.id });
      if (r.ok) {
        closeModal();
        void loadLibrary();
      } else if (msg) msg.textContent = r.error || "删除失败";
    };
    body.querySelector<HTMLInputElement>("[data-lib-cover]")!.onchange = async (ev) => {
      const f = (ev.target as HTMLInputElement).files?.[0];
      if (!f) return;
      if (msg) msg.textContent = "上传封面中...";
      const res = await fetch(`/api/library/cover/${encodeURIComponent(String(b.id))}`, {
        method: "POST",
        headers: { "Content-Type": f.type || "image/jpeg", ...authHeaders() },
        body: f,
      });
      const r = await res.json();
      if (msg) msg.textContent = r.ok ? "封面已更新" : r.error || "封面上传失败";
      if (r.ok) {
        await loadLibrary();
        openBook(String(b.id));
      }
    };
  }
}

/* ---- EPUB 阅读器：按需从 CDN 加载 epub.js（仅站长使用） ---- */
function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) return resolve();
    const s = document.createElement("script");
    s.src = src;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error(src));
    document.head.appendChild(s);
  });
}

let readerCleanup: (() => void) | null = null;

async function openEpub(b: Dict) {
  const reader = document.querySelector<HTMLElement>("[data-lib-reader]");
  const view = document.querySelector<HTMLElement>("[data-lib-reader-view]");
  const title = document.querySelector<HTMLElement>("[data-lib-reader-title]");
  if (!reader || !view) return;
  closeModal();
  reader.hidden = false;
  view.innerHTML = `<p class="app-sub" style="padding:24px">正在打开《${esc(b.title)}》...</p>`;
  if (title) title.textContent = String(b.title);
  try {
    await loadScript("https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js");
    await loadScript("https://cdn.jsdelivr.net/npm/epubjs@0.3.93/dist/epub.min.js");
    const res = await fetch(`/media/library/file/${encodeURIComponent(String(b.id))}`, { headers: authHeaders() });
    if (!res.ok) throw new Error("file");
    const buf = await res.arrayBuffer();
    view.innerHTML = "";
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const ePub = (window as any).ePub;
    const book = ePub(buf);
    const rendition = book.renderTo(view, { width: "100%", height: "100%", spread: "auto" });
    const dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    rendition.themes.default({ body: { color: "#f3ecdd", background: "transparent", "line-height": "1.8" } });
    const posKey = `hub_epub_pos_${b.id}`;
    let start: string | undefined;
    try {
      start = localStorage.getItem(posKey) || undefined;
    } catch {
      start = undefined;
    }
    await rendition.display(start);
    rendition.on("relocated", (loc: { start: { cfi: string } }) => {
      try {
        localStorage.setItem(posKey, loc.start.cfi);
      } catch {
        /* ignore */
      }
    });
    const prev = () => rendition.prev();
    const next = () => rendition.next();
    const key = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft") prev();
      if (e.key === "ArrowRight") next();
      if (e.key === "Escape") close();
    };
    const close = () => {
      reader.hidden = true;
      document.removeEventListener("keydown", key);
      try {
        book.destroy();
      } catch {
        /* ignore */
      }
      view.innerHTML = "";
      readerCleanup = null;
    };
    document.querySelector<HTMLButtonElement>("[data-lib-reader-prev]")!.onclick = prev;
    document.querySelector<HTMLButtonElement>("[data-lib-reader-next]")!.onclick = next;
    document.querySelector<HTMLButtonElement>("[data-lib-reader-close]")!.onclick = close;
    document.addEventListener("keydown", key);
    readerCleanup = close;
  } catch {
    view.innerHTML = `<p class="app-sub" style="padding:24px">阅读器加载失败，可以先下载后用本地阅读器打开。</p>`;
    document.querySelector<HTMLButtonElement>("[data-lib-reader-close]")!.onclick = () => (reader.hidden = true);
  }
}

async function uploadBooks(files: FileList) {
  const box = document.querySelector<HTMLElement>("[data-lib-progress]");
  const fill = document.querySelector<HTMLElement>("[data-lib-progress-fill]");
  const text = document.querySelector<HTMLElement>("[data-lib-progress-text]");
  const list = Array.from(files);
  if (box) box.hidden = false;
  const failed: string[] = [];
  for (let i = 0; i < list.length; i++) {
    const f = list[i];
    await new Promise<void>((resolve) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/library/upload");
      xhr.setRequestHeader("Authorization", `Bearer ${token()}`);
      xhr.setRequestHeader("Content-Type", "application/octet-stream");
      xhr.setRequestHeader("X-Book-Meta", encodeURIComponent(JSON.stringify({ filename: f.name })));
      xhr.upload.onprogress = (ev) => {
        if (!ev.lengthComputable) return;
        const pct = Math.round((ev.loaded / ev.total) * 100);
        if (fill) fill.style.width = `${pct}%`;
        if (text) text.textContent = `上传中 (${i + 1}/${list.length}) ${f.name} · ${pct}%`;
      };
      xhr.onload = () => {
        try {
          if (!JSON.parse(xhr.responseText).ok) failed.push(f.name);
        } catch {
          failed.push(f.name);
        }
        resolve();
      };
      xhr.onerror = () => {
        failed.push(f.name);
        resolve();
      };
      xhr.send(f);
    });
  }
  if (text) text.textContent = failed.length ? `上传完成，失败：${failed.join("、")}` : "上传完成";
  window.setTimeout(() => box && (box.hidden = true), 2500);
  void loadLibrary();
}

async function loadLibrary() {
  try {
    const res = await fetch("/api/library/list", { headers: authHeaders(), cache: "no-store" });
    const data = await res.json();
    libItems = data.items || [];
    libAdmin = Boolean(data.admin);
    const adminBar = document.querySelector<HTMLElement>("[data-lib-admin]");
    if (adminBar) adminBar.hidden = !libAdmin;
    renderLibrary();
    if (location.hash) {
      const id = decodeURIComponent(location.hash.slice(1));
      if (libItems.some((b) => b.id === id)) openBook(id);
    }
  } catch {
    const meta = document.querySelector<HTMLElement>("[data-lib-meta]");
    if (meta) meta.textContent = "书架暂时无法加载，请稍后再试。";
  }
}

function initLibrary() {
  if (!document.querySelector("[data-lib-grid]")) return;
  libFilter = "all";
  libQuery = "";
  const filters = document.querySelector<HTMLElement>("[data-lib-filters]");
  if (filters) filters.onclick = (event) => {
    const button = (event.target as Element).closest<HTMLButtonElement>("[data-lib-filter]");
    if (!button) return;
    libFilter = button.dataset.libFilter || "all";
    renderLibrary();
  };
  const search = document.querySelector<HTMLInputElement>("[data-lib-search]");
  if (search) search.oninput = () => {
    libQuery = search.value.trim().normalize("NFKC").toLowerCase();
    renderLibrary();
  };
  const up = document.querySelector<HTMLInputElement>("[data-lib-upload]");
  if (up) {
    up.onchange = () => {
      if (up.files?.length) void uploadBooks(up.files);
      up.value = "";
    };
  }
  const addArticle = document.querySelector<HTMLButtonElement>("[data-lib-add-article]");
  if (addArticle) {
    addArticle.onclick = async () => {
      const title = prompt("文章标题");
      if (!title) return;
      const url = prompt("文章链接（可留空）") || "";
      const r = await postJson("/api/library/create", { title, url, kind: "article" });
      if (r.ok) {
        await loadLibrary();
        openBook(String(r.item.id));
      } else alert(r.error || "添加失败");
    };
  }
  const modal = document.querySelector<HTMLElement>("[data-lib-modal]");
  if (modal) modal.onclick = (e) => e.target === modal && closeModal();
  void loadLibrary();
}

function mountApps() {
  readerCleanup?.();
  initLibrary();
}

document.addEventListener("astro:page-load", mountApps);
document.addEventListener("hub:admin-changed", () => {
  if (document.querySelector("[data-lib-grid]")) void loadLibrary();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeModal();
});
