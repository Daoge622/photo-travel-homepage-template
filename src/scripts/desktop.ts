/* 首页桌面：可拖动组件、Dock、应用窗口、世界时钟。窄屏（≤ 900px）自动退化为卡片 + 图标网格。 */

const POS_KEY = "hub_dk_pos_v3";
const NARROW = "(max-width: 900px)";

type Pos = { left: number; top: number };

let worldTimer: number | undefined;
let zTop = 20;
let cleanup: Array<() => void> = [];

function isNarrow(): boolean {
  return window.matchMedia(NARROW).matches;
}

function loadPositions(): Record<string, Pos> {
  try {
    return JSON.parse(localStorage.getItem(POS_KEY) || "{}");
  } catch {
    return {};
  }
}

function savePositions(p: Record<string, Pos>) {
  try {
    localStorage.setItem(POS_KEY, JSON.stringify(p));
  } catch {
    /* 隐私模式等情况下忽略 */
  }
}

function clamp(v: number, min: number, max: number) {
  return Math.max(min, Math.min(max, v));
}

/** 让元素可以拖动（handle 为拖动把手），拖动结束回调新位置 */
function makeDraggable(el: HTMLElement, handle: HTMLElement, area: HTMLElement, onEnd: (p: Pos) => void) {
  let sx = 0, sy = 0, ox = 0, oy = 0, dragging = false;
  const down = (e: PointerEvent) => {
    if (isNarrow() || e.button !== 0) return;
    if ((e.target as HTMLElement).closest("button, a, input")) return;
    const r = el.getBoundingClientRect();
    const a = area.getBoundingClientRect();
    ox = r.left - a.left;
    oy = r.top - a.top;
    sx = e.clientX;
    sy = e.clientY;
    dragging = true;
    el.style.left = `${ox}px`;
    el.style.top = `${oy}px`;
    el.style.right = "auto";
    el.classList.add("dk-dragging");
    el.style.zIndex = String(++zTop);
    handle.setPointerCapture(e.pointerId);
    e.preventDefault();
  };
  const move = (e: PointerEvent) => {
    if (!dragging) return;
    const a = area.getBoundingClientRect();
    const left = clamp(ox + e.clientX - sx, 0, a.width - el.offsetWidth);
    const top = clamp(oy + e.clientY - sy, 0, Math.max(0, a.height - 60));
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  };
  const up = () => {
    if (!dragging) return;
    dragging = false;
    el.classList.remove("dk-dragging");
    onEnd({ left: parseFloat(el.style.left) || 0, top: parseFloat(el.style.top) || 0 });
  };
  handle.addEventListener("pointerdown", down);
  handle.addEventListener("pointermove", move);
  handle.addEventListener("pointerup", up);
  handle.addEventListener("pointercancel", up);
  cleanup.push(() => {
    handle.removeEventListener("pointerdown", down);
    handle.removeEventListener("pointermove", move);
    handle.removeEventListener("pointerup", up);
    handle.removeEventListener("pointercancel", up);
  });
}

/** 默认布局：左右对称护翼布局（左列：个人名片+主机状态；右列：时间天气+世界时钟），将画面正中完整留给壁纸 */
const LAYOUT: Array<[string, number]> = [
  ["profile", 0],
  ["host", 0],
  ["clock", 1],
  ["world", 1],
];
function applyDefaultLayout(desk: HTMLElement, onlyIds?: Set<string>) {
  if (isNarrow()) return;
  const PAD_X = 32;
  const Y0 = 26;
  const GAP = 16;
  const deskW = desk.clientWidth || window.innerWidth;
  const clockEl = desk.querySelector<HTMLElement>('[data-dk-widget="clock"]');
  const rightW = clockEl?.offsetWidth || 300;
  const colX = [PAD_X, Math.max(PAD_X + 372, deskW - rightW - PAD_X)];
  const colY = [Y0, Y0];
  for (const [id, col] of LAYOUT) {
    const w = desk.querySelector<HTMLElement>(`[data-dk-widget="${id}"]`);
    if (!w) continue;
    if (!onlyIds || onlyIds.has(id)) {
      w.style.left = `${colX[col]}px`;
      w.style.top = `${colY[col]}px`;
      w.style.right = "auto";
    }
    colY[col] += w.offsetHeight + GAP;
  }
}

function initWidgets(desk: HTMLElement) {
  const saved = loadPositions();
  const unsaved = new Set<string>();
  desk.querySelectorAll<HTMLElement>("[data-dk-widget]").forEach((w) => {
    if (!saved[w.dataset.dkWidget || ""]) unsaved.add(w.dataset.dkWidget || "");
  });
  applyDefaultLayout(desk, unsaved);
  desk.querySelectorAll<HTMLElement>("[data-dk-widget]").forEach((w) => {
    const id = w.dataset.dkWidget || "";
    const p = saved[id];
    if (p && !isNarrow()) {
      const a = desk.getBoundingClientRect();
      w.style.left = `${clamp(p.left, 0, Math.max(0, a.width - w.offsetWidth))}px`;
      w.style.top = `${clamp(p.top, 0, Math.max(0, a.height - 60))}px`;
      w.style.right = "auto";
    }
    const handle = w.querySelector<HTMLElement>("[data-dk-handle]");
    if (!handle) return;
    makeDraggable(w, handle, desk, (pos) => {
      const all = loadPositions();
      all[id] = pos;
      savePositions(all);
    });
    w.addEventListener("pointerdown", () => {
      if (!isNarrow()) w.style.zIndex = String(++zTop);
    });
  });

  const onResize = () => {
    if (isNarrow()) return;
    const savedNow = loadPositions();
    const unsavedNow = new Set<string>();
    desk.querySelectorAll<HTMLElement>("[data-dk-widget]").forEach((w) => {
      const id = w.dataset.dkWidget || "";
      if (!savedNow[id]) unsavedNow.add(id);
    });
    if (unsavedNow.size > 0) applyDefaultLayout(desk, unsavedNow);
  };
  window.addEventListener("resize", onResize, { passive: true });
  cleanup.push(() => window.removeEventListener("resize", onResize));

  desk.querySelector<HTMLButtonElement>("[data-dk-reset]")?.addEventListener("click", () => {
    try {
      localStorage.removeItem(POS_KEY);
    } catch {
      /* ignore */
    }
    desk.querySelectorAll<HTMLElement>("[data-dk-widget]").forEach((w) => {
      w.style.zIndex = "";
    });
    applyDefaultLayout(desk);
    desk.querySelectorAll<HTMLElement>(".dk-window").forEach((win) => win.remove());
    desk.querySelectorAll(".dk-app.running").forEach((a) => a.classList.remove("running"));
  });
}

function tickWorld(desk: HTMLElement) {
  const now = new Date();
  desk.querySelectorAll<HTMLElement>("[data-dk-world] li").forEach((li) => {
    const tz = li.dataset.tz || "UTC";
    const time = new Intl.DateTimeFormat("zh-CN", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).format(now);
    const day = new Intl.DateTimeFormat("zh-CN", { timeZone: tz, month: "numeric", day: "numeric", weekday: "short" }).format(now);
    const strong = li.querySelector("strong");
    const em = li.querySelector("em");
    if (strong) strong.textContent = time;
    if (em) em.textContent = day;
  });
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);
}

async function fillLibraryPreview(root: ParentNode) {
  const box = root.querySelector<HTMLElement>("[data-dk-library-preview]");
  if (!box) return;
  try {
    const res = await fetch("/api/library/list", { cache: "no-store" });
    const data = await res.json();
    const items: Array<Record<string, unknown>> = (data.items || []).slice(0, 6);
    box.innerHTML = items.length
      ? items
          .map((b) => {
            const cover = b.cover_url
              ? `<img src="${escapeHtml(String(b.cover_url))}" alt="" loading="lazy" />`
              : `<span class="dk-cover-ph">${escapeHtml(String(b.title).slice(0, 6))}</span>`;
            return `<a href="/library/#${encodeURIComponent(String(b.id))}" title="${escapeHtml(String(b.title))}">${cover}</a>`;
          })
          .join("")
      : `<span class="dk-muted">书架还是空的</span>`;
  } catch {
    box.innerHTML = `<span class="dk-muted">书架暂时无法加载</span>`;
  }
}

function openWindow(desk: HTMLElement, appEl: HTMLElement) {
  const id = appEl.dataset.dkApp || "";
  const layer = desk.querySelector<HTMLElement>("[data-dk-windows]");
  const tpl = document.querySelector<HTMLElement>(`[data-dk-tpl="${id}"]`);
  if (!layer || !tpl) return;

  const existing = layer.querySelector<HTMLElement>(`.dk-window[data-win="${id}"]`);
  if (existing) {
    existing.hidden = false;
    existing.style.zIndex = String(++zTop);
    existing.classList.remove("dk-min");
    return;
  }

  const label = appEl.getAttribute("title") || id;
  const win = document.createElement("section");
  win.className = "dk-window";
  win.dataset.win = id;
  win.setAttribute("role", "dialog");
  win.setAttribute("aria-label", label);
  win.innerHTML = `
    <header class="dk-win-bar" data-dk-winbar>
      <span class="dk-win-title">${escapeHtml(label)}</span>
      <span class="dk-win-btns">
        <button type="button" data-dk-min aria-label="最小化">–</button>
        <button type="button" data-dk-close aria-label="关闭">×</button>
      </span>
    </header>`;
  const body = tpl.firstElementChild;
  if (body) win.appendChild(body.cloneNode(true));

  // 打开动画：从 Dock 图标位置放大
  const a = desk.getBoundingClientRect();
  const iconR = appEl.getBoundingClientRect();
  const count = layer.children.length;
  const w = Math.min(560, a.width - 40);
  const left = clamp((a.width - w) / 2 + count * 28, 10, a.width - w - 10);
  const top = clamp(70 + count * 26, 10, Math.max(10, a.height - 420));
  win.style.width = `${w}px`;
  win.style.left = `${left}px`;
  win.style.top = `${top}px`;
  win.style.zIndex = String(++zTop);
  win.style.transformOrigin = `${iconR.left + iconR.width / 2 - a.left - left}px ${iconR.top - a.top - top}px`;
  layer.appendChild(win);
  appEl.classList.add("running");

  const close = () => {
    win.classList.add("dk-closing");
    window.setTimeout(() => win.remove(), 180);
    appEl.classList.remove("running");
  };
  win.querySelector<HTMLButtonElement>("[data-dk-close]")?.addEventListener("click", close);
  win.querySelector<HTMLButtonElement>("[data-dk-min]")?.addEventListener("click", () => {
    win.classList.add("dk-min");
    window.setTimeout(() => (win.hidden = true), 180);
  });
  win.addEventListener("pointerdown", () => (win.style.zIndex = String(++zTop)));
  const bar = win.querySelector<HTMLElement>("[data-dk-winbar]");
  if (bar) makeDraggable(win, bar, desk, () => undefined);

  if (id === "library") void fillLibraryPreview(win);
  if (id === "gallery") document.dispatchEvent(new CustomEvent("hub:gallery-strip"));
}

function initDock(desk: HTMLElement) {
  desk.querySelectorAll<HTMLAnchorElement>("a.dk-app[data-dk-app]").forEach((appEl) => {
    const onClick = (e: MouseEvent) => {
      const href = appEl.dataset.dkHref || "";
      // 窄屏：直接进入子站（书签等无独立页面的应用仍弹出窗口）
      if (isNarrow() && href) return;
      e.preventDefault();
      openWindow(desk, appEl);
    };
    const onDbl = () => {
      const href = appEl.dataset.dkHref;
      if (href && !isNarrow()) window.location.href = href;
    };
    appEl.addEventListener("click", onClick);
    appEl.addEventListener("dblclick", onDbl);
    cleanup.push(() => {
      appEl.removeEventListener("click", onClick);
      appEl.removeEventListener("dblclick", onDbl);
    });
  });

  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    const wins = Array.from(desk.querySelectorAll<HTMLElement>(".dk-window:not([hidden])"));
    const top = wins.sort((x, y) => Number(y.style.zIndex) - Number(x.style.zIndex))[0];
    top?.querySelector<HTMLButtonElement>("[data-dk-close]")?.click();
  };
  document.addEventListener("keydown", onKey);
  cleanup.push(() => document.removeEventListener("keydown", onKey));
}

function mountDesktop() {
  cleanup.forEach((fn) => fn());
  cleanup = [];
  if (worldTimer) window.clearInterval(worldTimer);

  const desk = document.querySelector<HTMLElement>("[data-dk-desktop]");
  if (!desk) return;
  initWidgets(desk);
  desk.classList.add("dk-ready");
  initDock(desk);
  tickWorld(desk);
  worldTimer = window.setInterval(() => tickWorld(desk), 15000);
  desk.classList.add("dk-ready");
}

document.addEventListener("astro:page-load", mountDesktop);
document.addEventListener("astro:before-swap", () => {
  cleanup.forEach((fn) => fn());
  cleanup = [];
  if (worldTimer) window.clearInterval(worldTimer);
});
