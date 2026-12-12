import { FootprintMapController, hasHardwareWebGL, type MapCluster, type MapMode } from "./globe";

const WEEKDAYS = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];

export interface PhotoItem {
  id: string;
  title: string;
  story: string;
  category: string;
  location: string;
  taken_at: string;
  camera: string;
  lens: string;
  focal_length: string;
  aperture: string;
  shutter: string;
  iso: string;
  width: number;
  height: number;
  aspect_ratio: number;
  thumb_url: string;
  preview_url: string;
  original_url: string;
  original_ext?: string;
  original_size?: number;
  raw_url?: string;
  raw_ext?: string;
  raw_size?: number;
  is_public: number;
  is_wallpaper: number;
  is_pinned: number;
  lat?: number | null;
  lng?: number | null;
}

const FALLBACK_PHOTOS: PhotoItem[] = [];

let clockTimer: number | undefined;
let statusTimer: number | undefined;
let statsTimer: number | undefined;
let stageCleanup: (() => void) | undefined;

let galleryPhotos: PhotoItem[] = [...FALLBACK_PHOTOS];
let serverPinnedWallpaperId = "";
let isAdmin = false;
let currentLightboxIdx = 0;
let filteredPhotos: PhotoItem[] = [...FALLBACK_PHOTOS];

function pad(n: number) {
  return String(n).padStart(2, "0");
}

function getAdminToken(): string {
  return localStorage.getItem("hub_admin_token") || "";
}

function authHeaders(): Record<string, string> {
  const tk = getAdminToken();
  return tk ? { Authorization: `Bearer ${tk}`, "X-Admin-Token": tk } : {};
}

const CAT_LABELS: Record<string, string> = {
  landscape: "风光",
  city: "城市",
  wildlife: "生灵",
  daily: "日常",
  cloud: "风光",
  mountain: "风光",
  ocean: "风光",
  风光: "风光",
  城市: "城市",
  生灵: "生灵",
  日常: "日常",
  云海: "风光",
  山川: "风光",
  大海: "风光",
};

function normCat(c: string): string {
  return CAT_LABELS[c] || c || "风光";
}

/* =========================================================================
   1. 时钟、问候语与实时天气
   ========================================================================= */
function tick() {
  const now = new Date();
  const y = now.getFullYear();
  const mo = now.getMonth() + 1;
  const d = now.getDate();
  const hh = pad(now.getHours());
  const mm = pad(now.getMinutes());
  const ss = pad(now.getSeconds());
  const weekday = WEEKDAYS[now.getDay()];
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Shanghai";

  const dateText = `${y} 年 ${mo} 月 ${d} 日 · ${weekday}`;
  const timeText = `${hh}:${mm}:${ss}`;

  document.querySelectorAll<HTMLElement>("[data-live-date], [data-hero-date]").forEach((el) => {
    el.textContent = dateText;
  });
  document.querySelectorAll<HTMLElement>("[data-live-time], [data-hero-clock]").forEach((el) => {
    el.textContent = timeText;
  });
  document.querySelectorAll<HTMLElement>("[data-live-tz]").forEach((el) => {
    el.textContent = tz;
  });
  document.querySelectorAll<HTMLElement>("[data-nav-clock]").forEach((el) => {
    el.textContent = `${hh}:${mm}`;
    el.title = `${dateText} · ${tz}`;
  });
}

async function refreshWeather() {
  try {
    const res = await fetch("/api/weather", { cache: "no-store" });
    if (!res.ok) return;
    const w = await res.json();
    const tempVal = w.temp ?? w.temp_c ?? 20;
    const tempStr = `${Math.round(Number(tempVal))}°C`;
    const descStr = String(w.desc || "晴");
    const windVal = w.wind ?? w.wind_kmh ?? 6.5;
    const navW = document.querySelector<HTMLElement>("[data-nav-weather-text]");
    if (navW) navW.textContent = `${descStr} · ${tempStr}`;
    const tEl = document.querySelector<HTMLElement>("[data-weather-temp]");
    const dEl = document.querySelector<HTMLElement>("[data-weather-desc]");
    const mEl = document.querySelector<HTMLElement>("[data-weather-meta]");
    if (tEl) tEl.textContent = tempStr;
    if (dEl) dEl.textContent = `${w.location || "本地天气"} · ${descStr}`;
    if (mEl) mEl.textContent = `风速 ${windVal} km/h`;
  } catch {
    /* keep default */
  }
}

/* =========================================================================
   2. 服务健康检测与服务器状态
   ========================================================================= */
async function check(el: HTMLElement) {
  const url = el.dataset.health;
  if (!url) return;
  try {
    const ctrl = new AbortController();
    const t = window.setTimeout(() => ctrl.abort(), 4000);
    const res = await fetch(url, { method: "GET", cache: "no-store", signal: ctrl.signal });
    window.clearTimeout(t);
    el.dataset.state = res.ok ? "up" : "down";
    const label = el.querySelector("[data-state-label], [data-status-text]");
    if (label) label.textContent = res.ok ? "运行中" : "异常";
    const dot = el.querySelector("[data-status-dot]");
    if (dot) {
      dot.classList.toggle("ok", res.ok);
    }
  } catch {
    el.dataset.state = "down";
    const label = el.querySelector("[data-state-label], [data-status-text]");
    if (label) label.textContent = "不可达";
  }
}

function initStatus() {
  document.querySelectorAll<HTMLElement>("[data-health]").forEach((el) => {
    void check(el);
  });
}

function fmtUptime(seconds: number) {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  if (d > 0) return `${d} 天 ${h} 小时`;
  const m = Math.floor((seconds % 3600) / 60);
  return `${h} 小时 ${m} 分`;
}

async function refreshStats() {
  try {
    const res = await fetch("/api/stats.json", { cache: "no-store" });
    if (!res.ok) return;
    const d = await res.json();
    const cpu = typeof d.cpu === "number" ? `${d.cpu.toFixed(0)}%` : "--%";
    const mem = d.mem && typeof d.mem.percent === "number" ? `${d.mem.percent.toFixed(0)}%` : "--%";
    const dataDisk = Array.isArray(d.disks) ? d.disks.find((x: { mount?: string }) => x.mount === "/data") : null;
    const rootDisk = Array.isArray(d.disks) ? d.disks.find((x: { mount?: string }) => x.mount === "/") : null;
    const diskPct = dataDisk ? `${Number(dataDisk.percent).toFixed(0)}%` : rootDisk ? `${Number(rootDisk.percent).toFixed(0)}%` : "--%";

    document.querySelectorAll<HTMLElement>('[data-stat="cpu"]').forEach((el) => (el.textContent = cpu));
    document.querySelectorAll<HTMLElement>('[data-stat="mem"]').forEach((el) => (el.textContent = mem));
    document.querySelectorAll<HTMLElement>('[data-stat="disk"]').forEach((el) => (el.textContent = diskPct));

    const up = document.querySelector<HTMLElement>("[data-uptime]");
    if (up && typeof d.uptime_s === "number") up.textContent = `已运行 ${fmtUptime(d.uptime_s)}`;
  } catch {
    /* keep placeholders */
  }
}

/* =========================================================================
   3. 首页摄影实景背景轮播 & 设为首页背景 (Wallpaper Engine)
   ========================================================================= */
function applyWallpaperPhoto(photo: PhotoItem | null) {
  const layer = document.querySelector<HTMLElement>("[data-wallpaper-layer]");
  const img = document.querySelector<HTMLImageElement>("[data-wallpaper-img]");
  const titleEl = document.querySelector<HTMLElement>("[data-wallpaper-title]");
  const exifEl = document.querySelector<HTMLElement>("[data-wallpaper-exif]");
  const labelEl = document.querySelector<HTMLElement>("[data-wallpaper-label]");
  const captionBar = document.querySelector<HTMLElement>("[data-wallpaper-caption-bar]");

  if (!layer || !img) return;
  const mode = localStorage.getItem("hub_wallpaper_mode") || "photo";

  if (!photo || mode === "illustration") {
    layer.classList.remove("active");
    if (labelEl) labelEl.textContent = "动态画卷";
    if (captionBar) captionBar.style.opacity = "0.55";
    return;
  }

  img.src = photo.preview_url || photo.thumb_url;
  img.onload = () => {
    layer.classList.add("active");
  };
  if (img.complete) {
    layer.classList.add("active");
  }
  if (titleEl) titleEl.textContent = `${photo.title} · ${photo.location || "未标注地点"}`;
  if (exifEl) {
    const parts = [photo.camera, photo.focal_length, photo.aperture, photo.shutter].filter(Boolean);
    exifEl.textContent = parts.join(" · ");
  }
  if (labelEl) {
    const customId = localStorage.getItem("hub_wallpaper_id");
    labelEl.textContent = customId ? "已锁定自选摄影" : "摄影实景轮播";
  }
  if (captionBar) captionBar.style.opacity = "1";
}

function selectInitialWallpaper(): PhotoItem | null {
  const pool = galleryPhotos.filter((p) => p.is_wallpaper || p.is_pinned);
  const list = pool.length > 0 ? pool : galleryPhotos;
  if (!list.length) return null;

  // 1) 访客自己点击过“设为首页背景”
  const localId = localStorage.getItem("hub_wallpaper_id");
  if (localId) {
    const found = galleryPhotos.find((p) => p.id === localId);
    if (found) return found;
  }
  // 2) 站长全局锁定的默认壁纸
  if (serverPinnedWallpaperId) {
    const pinned = galleryPhotos.find((p) => p.id === serverPinnedWallpaperId);
    if (pinned) return pinned;
  }
  // 3) 每次会话随机挑选一张摄影作品（同一标签页跳转保持稳定，点按按钮可随时换下一张）
  const sessionKey = "hub_session_wp_id";
  const currentSessionId = sessionStorage.getItem(sessionKey);
  if (currentSessionId) {
    const found = list.find((p) => p.id === currentSessionId);
    if (found) return found;
  }
  const picked = list[Math.floor(Math.random() * list.length)];
  sessionStorage.setItem(sessionKey, picked.id);
  return picked;
}

function initWallpaperControls() {
  const nextBtn = document.querySelector<HTMLButtonElement>("[data-wallpaper-next]");
  const toggleBtn = document.querySelector<HTMLButtonElement>("[data-wallpaper-toggle]");

  if (nextBtn) {
    nextBtn.onclick = () => {
      localStorage.setItem("hub_wallpaper_mode", "photo");
      localStorage.removeItem("hub_wallpaper_id");
      const pool = galleryPhotos.filter((p) => p.is_wallpaper);
      const list = pool.length > 0 ? pool : galleryPhotos;
      if (!list.length) return;
      const curSrc = document.querySelector<HTMLImageElement>("[data-wallpaper-img]")?.getAttribute("src") || "";
      const candidates = list.filter((p) => p.preview_url !== curSrc);
      const picked = (candidates.length ? candidates : list)[
        Math.floor(Math.random() * (candidates.length || list.length))
      ];
      sessionStorage.setItem("hub_session_wp_id", picked.id);
      applyWallpaperPhoto(picked);
    };
  }

  if (toggleBtn) {
    toggleBtn.onclick = () => {
      const cur = localStorage.getItem("hub_wallpaper_mode") || "photo";
      const next = cur === "photo" ? "illustration" : "photo";
      localStorage.setItem("hub_wallpaper_mode", next);
      toggleBtn.textContent = next === "photo" ? "画卷" : "实景";
      applyWallpaperPhoto(selectInitialWallpaper());
    };
  }
}

/* =========================================================================
   4. 私密管理入口 (Owner Admin Modal & Session)
   ========================================================================= */
async function syncAdminStatus() {
  try {
    const res = await fetch("/api/gallery/list", { headers: authHeaders(), cache: "no-store" });
    if (res.ok) {
      const data = await res.json();
      isAdmin = Boolean(data.admin ?? data.is_admin);
    }
  } catch {
    isAdmin = false;
  }
  updateAdminUI();
}

function updateAdminUI() {
  document.querySelectorAll<HTMLElement>("[data-admin-trigger]").forEach((btn) => {
    btn.classList.toggle("authed", isAdmin);
    btn.title = isAdmin ? "站长管理模式（已解锁）" : "站长私密管理入口";
  });
  const guestView = document.querySelector<HTMLElement>("[data-admin-guest-view]");
  const authedView = document.querySelector<HTMLElement>("[data-admin-authed-view]");
  if (guestView && authedView) {
    guestView.hidden = isAdmin;
    authedView.hidden = !isAdmin;
  }
  const lbAdminBox = document.querySelector<HTMLElement>("[data-lb-admin-box]");
  if (lbAdminBox) lbAdminBox.hidden = !isAdmin;
  const aboutEditBtn = document.querySelector<HTMLElement>("[data-about-edit-toggle]");
  if (aboutEditBtn) aboutEditBtn.hidden = !isAdmin;
  const aboutAvatarLabel = document.querySelector<HTMLElement>("[data-about-avatar-label]");
  if (aboutAvatarLabel) aboutAvatarLabel.hidden = !isAdmin;
  if (!isAdmin) {
    const aboutForm = document.querySelector<HTMLElement>("[data-about-edit-form]");
    if (aboutForm) aboutForm.hidden = true;
  }
}

function initAdminModal() {
  const modal = document.querySelector<HTMLElement>("[data-admin-modal]");
  if (!modal) return;

  const openModal = (ev?: Event) => {
    if (ev) ev.preventDefault();
    modal.hidden = false;
    updateAdminUI();
  };
  const closeModal = () => {
    modal.hidden = true;
  };

  document.querySelectorAll<HTMLElement>("[data-admin-trigger]").forEach((el) => {
    el.onclick = openModal;
  });
  document.querySelectorAll<HTMLElement>("[data-admin-close]").forEach((el) => {
    el.onclick = closeModal;
  });
  modal.addEventListener("click", (ev) => {
    if (ev.target === modal) closeModal();
  });

  const loginForm = document.querySelector<HTMLFormElement>("[data-admin-login-form]");
  const feedback = document.querySelector<HTMLElement>("[data-admin-feedback]");
  if (loginForm) {
    loginForm.onsubmit = async (ev) => {
      ev.preventDefault();
      if (feedback) feedback.textContent = "正在验证管理口令...";
      const fd = new FormData(loginForm);
      const password = String(fd.get("password") || "");
      try {
        const res = await fetch("/api/admin/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ password }),
        });
        const data = await res.json();
        if (res.ok && data.ok && data.token) {
          localStorage.setItem("hub_admin_token", data.token);
          isAdmin = true;
          document.dispatchEvent(new CustomEvent("hub:admin-changed"));
          loginForm.reset();
          if (feedback) feedback.textContent = "";
          updateAdminUI();
          void loadGalleryData();
          const adminPanel = document.querySelector<HTMLElement>("[data-gallery-admin-panel]");
          if (adminPanel) adminPanel.hidden = false;
        } else {
          if (feedback) feedback.textContent = data.error || "管理口令不正确";
        }
      } catch {
        if (feedback) feedback.textContent = "网络请求失败，请稍后重试";
      }
    };
  }

  const logoutBtn = document.querySelector<HTMLButtonElement>("[data-admin-logout]");
  if (logoutBtn) {
    logoutBtn.onclick = async () => {
      try {
        await fetch("/api/admin/logout", { method: "POST", headers: authHeaders() });
      } catch {
        /* ignore */
      }
      localStorage.removeItem("hub_admin_token");
      isAdmin = false;
      document.dispatchEvent(new CustomEvent("hub:admin-changed"));
      updateAdminUI();
      const adminPanel = document.querySelector<HTMLElement>("[data-gallery-admin-panel]");
      if (adminPanel) adminPanel.hidden = true;
      void loadGalleryData();
    };
  }

  const goUpload = document.querySelector<HTMLAnchorElement>("[data-admin-go-upload]");
  if (goUpload) {
    goUpload.onclick = () => {
      closeModal();
      const adminPanel = document.querySelector<HTMLElement>("[data-gallery-admin-panel]");
      if (adminPanel) {
        adminPanel.hidden = false;
        adminPanel.scrollIntoView({ behavior: "smooth" });
      }
    };
  }

  const passwdForm = document.querySelector<HTMLFormElement>("[data-admin-passwd-form]");
  const pwFeedback = document.querySelector<HTMLElement>("[data-admin-passwd-feedback]");
  if (passwdForm) {
    passwdForm.onsubmit = async (ev) => {
      ev.preventDefault();
      const fd = new FormData(passwdForm);
      const new_password = String(fd.get("new_password") || "");
      try {
        const res = await fetch("/api/admin/password", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...authHeaders() },
          body: JSON.stringify({ new_password }),
        });
        const data = await res.json();
        if (res.ok && data.ok) {
          if (pwFeedback) pwFeedback.textContent = "管理口令已更新！";
          passwdForm.reset();
        } else {
          if (pwFeedback) pwFeedback.textContent = data.error || "更新失败";
        }
      } catch {
        if (pwFeedback) pwFeedback.textContent = "网络异常";
      }
    };
  }
}

/* =========================================================================
   5. 02. 个人摄影作品馆 (Masonry Gallery + Lightbox + EXIF + Admin Upload)
   ========================================================================= */
async function loadGalleryData() {
  try {
    const res = await fetch("/api/gallery/list", { headers: authHeaders(), cache: "no-store" });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.photos) && data.photos.length > 0) {
        galleryPhotos = data.photos.map((raw: Record<string, unknown>) => ({
          id: String(raw.id || ""),
          title: String(raw.title || "未命名作品"),
          story: String(raw.story || ""),
          category: normCat(String(raw.category || "cloud")),
          location: String(raw.location || ""),
          taken_at: String(raw.taken_at || ""),
          camera: String(raw.camera || ""),
          lens: String(raw.lens || ""),
          focal_length: String(raw.focal_length || raw.focal || ""),
          aperture: String(raw.aperture || ""),
          shutter: String(raw.shutter || ""),
          iso: String(raw.iso || ""),
          width: Number(raw.width || 1920),
          height: Number(raw.height || 1080),
          aspect_ratio: Number(raw.aspect_ratio || raw.aspect || 1.5),
          thumb_url: String(raw.thumb_url || ""),
          preview_url: String(raw.preview_url || ""),
          original_url: String(raw.original_url || ""),
          original_ext: String(raw.original_ext || ""),
          original_size: Number(raw.original_size || 0),
          raw_url: String(raw.raw_url || ""),
          raw_ext: String(raw.raw_ext || ""),
          raw_size: Number(raw.raw_size || 0),
          is_public: Number(raw.is_public ?? 1),
          is_wallpaper: Number(raw.is_wallpaper ?? 1),
          is_pinned: Number(raw.is_pinned ?? 0),
          lat: raw.lat !== null && raw.lat !== undefined ? Number(raw.lat) : null,
          lng: raw.lng !== null && raw.lng !== undefined ? Number(raw.lng) : null,
        }));
      }
      if (data.pinned && typeof data.pinned === "object" && data.pinned.id) {
        serverPinnedWallpaperId = String(data.pinned.id);
      } else {
        serverPinnedWallpaperId = String(data.pinned_wallpaper_id || "");
      }
      isAdmin = Boolean(data.admin ?? data.is_admin);
      updateAdminUI();
    }
  } catch {
    /* fallback to built-in photography */
  }

  applyWallpaperPhoto(selectInitialWallpaper());
  updateHomeGalleryStrip();
  renderGalleryMasonry("all");
  renderGalleryMap();
}

function updateHomeGalleryStrip() {
  const strip = document.querySelector<HTMLElement>("[data-home-gallery-strip]");
  if (!strip || !galleryPhotos.length) return;
  const top3 = galleryPhotos.slice(0, 3);
  strip.innerHTML = top3
    .map(
      (p) => `
    <a href="/gallery/#${encodeURIComponent(p.id)}" class="strip-thumb">
      <img src="${p.thumb_url}" alt="${p.title}" loading="lazy" decoding="async" />
      <span>${p.title.split("·")[0].trim()}</span>
    </a>
  `,
    )
    .join("");
}

function renderGalleryMasonry(category = "all", photos?: PhotoItem[], locationLabel?: string) {
  const grid = document.querySelector<HTMLElement>("[data-gallery-grid]");
  const countEl = document.querySelector<HTMLElement>("[data-gallery-count]");
  if (!grid) return;

  filteredPhotos = photos ??
    (category === "all" ? [...galleryPhotos] : galleryPhotos.filter((p) => p.category === category));

  if (countEl) {
    countEl.textContent = galleryPhotos.length
      ? `${locationLabel ? `${locationLabel} · ` : ""}${filteredPhotos.length} 张作品`
      : "还没有作品，登录站长后点「上传作品」开始";
  }

  grid.innerHTML = filteredPhotos
    .map(
      (p, idx) => `
    <article class="masonry-item" data-photo-idx="${idx}" data-photo-id="${p.id}" data-category="${p.category}">
      <div class="masonry-card">
        <img
          src="${p.thumb_url}"
          alt="${p.title}"
          width="${p.width || 680}"
          height="${p.height || 453}"
          loading="lazy"
          decoding="async"
        />
        <div class="masonry-overlay">
          <span class="masonry-cat">${p.category}${p.is_public ? "" : " · 私密"}</span>
          <h3>${p.title}</h3>
          <p class="masonry-loc">${p.location || "未标注地点"} · ${p.taken_at || ""}</p>
          <div class="masonry-exif-bar">
            ${p.camera ? `<span>${p.camera}</span>` : ""}
            ${p.focal_length ? `<span>${p.focal_length}</span>` : ""}
            ${p.aperture ? `<span>${p.aperture}</span>` : ""}
            ${p.shutter ? `<span>${p.shutter}</span>` : ""}
            ${p.iso ? `<span>ISO ${p.iso}</span>` : ""}
          </div>
        </div>
      </div>
    </article>
  `,
    )
    .join("");

  grid.querySelectorAll<HTMLElement>(".masonry-item").forEach((item) => {
    item.onclick = () => {
      const idx = Number(item.dataset.photoIdx || "0");
      openLightbox(idx);
    };
  });
}

function openLightbox(idx: number) {
  const lb = document.querySelector<HTMLElement>("[data-lightbox]");
  if (!lb || !filteredPhotos.length) return;
  currentLightboxIdx = (idx + filteredPhotos.length) % filteredPhotos.length;
  const p = filteredPhotos[currentLightboxIdx];

  const img = lb.querySelector<HTMLImageElement>("[data-lightbox-img]");
  if (img) {
    img.src = p.preview_url || p.thumb_url;
    img.alt = p.title;
  }
  const setTxt = (sel: string, val: string) => {
    const el = lb.querySelector<HTMLElement>(sel);
    if (el) el.textContent = val || "--";
  };
  setTxt("[data-lb-category]", p.category);
  setTxt("[data-lb-resolution]", `${p.width || 1920} × ${p.height || 1280}`);
  setTxt("[data-lb-title]", p.title);
  setTxt("[data-lb-location]", p.location || "未标注地点");
  setTxt("[data-lb-story]", p.story || "定格自然之中的光影瞬间。");
  setTxt("[data-lb-camera]", p.camera || "数码相机");
  setTxt("[data-lb-lens]", p.lens || "标准定焦/变焦镜头");
  setTxt("[data-lb-focal]", p.focal_length || "--");
  setTxt("[data-lb-aperture]", p.aperture || "--");
  setTxt("[data-lb-shutter]", p.shutter || "--");
  setTxt("[data-lb-iso]", p.iso || "--");
  setTxt("[data-lb-date]", p.taken_at || "--");

  const privBadge = lb.querySelector<HTMLElement>("[data-lb-private]");
  if (privBadge) privBadge.hidden = Boolean(p.is_public);

  const dlPreview = lb.querySelector<HTMLAnchorElement>("[data-lb-download-preview]");
  if (dlPreview) dlPreview.href = p.preview_url;

  const setDlLink = (
    el: HTMLAnchorElement | null,
    url: string | undefined,
    prefix: string,
    ext: string | undefined,
    size: number | undefined,
  ) => {
    if (!el) return;
    if (url) {
      const extLabel = (ext || "").replace(/^\./, "").toUpperCase();
      const parts = [extLabel, size && size > 0 ? fmtSize(size) : ""].filter(Boolean);
      el.textContent = parts.length ? `${prefix} (${parts.join(" · ")})` : prefix;
      el.href = url;
      el.hidden = false;
    } else {
      el.hidden = true;
      el.href = "#";
    }
  };

  setDlLink(
    lb.querySelector<HTMLAnchorElement>("[data-lb-download-orig]"),
    p.original_url,
    "下载完整原图",
    p.original_ext,
    p.original_size,
  );
  setDlLink(
    lb.querySelector<HTMLAnchorElement>("[data-lb-download-raw]"),
    p.raw_url,
    "下载 RAW",
    p.raw_ext,
    p.raw_size,
  );

  const attachInput = lb.querySelector<HTMLInputElement>("[data-lb-attach-input]");
  const attachFb = lb.querySelector<HTMLElement>("[data-lb-attach-feedback]");
  if (attachInput) attachInput.value = "";
  if (attachFb) attachFb.textContent = "JPEG 与 RAW 可分别独立上传，上限 200MB";

  const wpText = lb.querySelector<HTMLElement>("[data-lb-wp-text]");
  const curWp = localStorage.getItem("hub_wallpaper_id");
  if (wpText) {
    wpText.textContent = curWp === p.id ? "已设为我的首页背景 ✓" : "设为首页背景";
  }

  const adminBox = lb.querySelector<HTMLElement>("[data-lb-admin-box]");
  if (adminBox) adminBox.hidden = !isAdmin;

  const editForm = lb.querySelector<HTMLFormElement>("[data-lb-edit-form]");
  const editFb = lb.querySelector<HTMLElement>("[data-lb-edit-feedback]");
  if (editForm) {
    editForm.hidden = true;
    if (editFb) editFb.textContent = "";
    const catMapRev: Record<string, string> = { 风光: "landscape", 城市: "city", 生灵: "wildlife", 日常: "daily" };
    (editForm.elements.namedItem("title") as HTMLInputElement).value = p.title || "";
    (editForm.elements.namedItem("category") as HTMLSelectElement).value = catMapRev[p.category] || "landscape";
    (editForm.elements.namedItem("location") as HTMLInputElement).value = p.location || "";
    (editForm.elements.namedItem("lat") as HTMLInputElement).value = p.lat != null ? String(p.lat) : "";
    (editForm.elements.namedItem("lng") as HTMLInputElement).value = p.lng != null ? String(p.lng) : "";
    (editForm.elements.namedItem("story") as HTMLTextAreaElement).value = p.story || "";
    const presetSel = editForm.querySelector<HTMLSelectElement>("[data-lb-city-preset]");
    if (presetSel) presetSel.value = "";
  }

  lb.hidden = false;
}

/* 摄影足迹地图：硬件 WebGL 可用时默认 GPU 3D 黑金地球仪，否则自动默认暗黑街道地图 */
let currentMapScope: MapMode | null = null;
let mapController: FootprintMapController | null = null;

function resolveDefaultMapScope(): MapMode {
  if (currentMapScope) return currentMapScope;
  currentMapScope = hasHardwareWebGL() ? "globe" : "street";
  document.querySelectorAll<HTMLButtonElement>("[data-map-scope]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.mapScope === currentMapScope);
  });
  return currentMapScope;
}

function renderGalleryMap(customPhotos?: PhotoItem[]) {
  const svgWrap = document.querySelector<HTMLElement>("[data-gallery-map-svg]");
  const listWrap = document.querySelector<HTMLElement>("[data-gallery-map-list]");
  if (!svgWrap || !listWrap) return;

  const activeScope = resolveDefaultMapScope();
  const source = customPhotos || galleryPhotos;

  // 在全球视图按城市聚合；在街道视图按更精细的坐标（约0.02°）拆分具体景点
  const precision = activeScope === "street" || activeScope === "sat" ? 50 : 2;
  const clusterMap = new Map<string, MapCluster>();
  const unlocated: PhotoItem[] = [];

  for (const p of source) {
    if (p.lat != null && p.lng != null && Number.isFinite(p.lat) && Number.isFinite(p.lng)) {
      const key = `${Math.round(p.lat * precision) / precision},${Math.round(p.lng * precision) / precision}`;
      const existing = clusterMap.get(key);
      if (existing) {
        existing.photos.push(p);
      } else {
        const parts = (p.location || p.title).split("·").map((s) => s.trim());
        const lbl = (activeScope === "street" || activeScope === "sat") && parts[1] ? `${parts[0]}·${parts[1]}` : parts[0];
        clusterMap.set(key, {
          key,
          label: lbl,
          lat: p.lat,
          lng: p.lng,
          photos: [p],
        });
      }
    } else {
      unlocated.push(p);
    }
  }

  const clusters = Array.from(clusterMap.values());
  const resetBtn = document.querySelector<HTMLButtonElement>("[data-map-reset-filter]");
  const applyClusterFilter = (photosSubset: PhotoItem[], label: string) => {
    renderGalleryMasonry("all", photosSubset, label);
    if (resetBtn) resetBtn.hidden = false;
  };

  if (!mapController || !mapController.isSameContainer(svgWrap)) {
    if (mapController) mapController.destroy();
    mapController = new FootprintMapController(
      svgWrap,
      (c) => {
        applyClusterFilter(c.photos, c.label);
      },
      activeScope,
    );
  }
  mapController.setMode(activeScope);
  mapController.setData(clusters);
  const spinButton = document.querySelector<HTMLButtonElement>("[data-map-spin-toggle]");
  if (spinButton) {
    spinButton.hidden = activeScope !== "globe";
    spinButton.textContent = mapController.isSpinning() ? "暂停自转" : "恢复自转";
  }

  // 右侧城市列表 + 未标注入口
  const listItems: string[] = [];
  clusters.forEach((c) => {
    listItems.push(`
      <button type="button" class="gm-loc-btn" data-map-cluster="${c.key}">
        <span class="gm-loc-name">${c.label}</span>
        <span class="chip">${c.photos.length} 张</span>
      </button>
    `);
  });
  if (unlocated.length > 0) {
    listItems.push(`
      <button type="button" class="gm-loc-btn gm-loc-unlocated" data-map-unlocated>
        <span class="gm-loc-name">待补充地点/坐标</span>
        <span class="chip">${unlocated.length} 张</span>
      </button>
    `);
  }
  listWrap.innerHTML = listItems.join("");

  listWrap.querySelectorAll<HTMLElement>("[data-map-cluster]").forEach((el) => {
    el.addEventListener("click", () => {
      const key = el.dataset.mapCluster || "";
      const c = clusterMap.get(key);
      if (c) {
        mapController?.flyTo(c);
        applyClusterFilter(c.photos, c.label);
      }
    });
  });
  listWrap.querySelector<HTMLElement>("[data-map-unlocated]")?.addEventListener("click", () => {
    applyClusterFilter(unlocated, "待补充地点/坐标");
  });
}

function initGalleryPage() {
  const filters = document.querySelector<HTMLElement>("[data-gallery-filters]");
  if (filters) {
    filters.querySelectorAll<HTMLButtonElement>(".filter-tab").forEach((btn) => {
      btn.onclick = () => {
        filters.querySelectorAll(".filter-tab").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        renderGalleryMasonry(btn.dataset.filter || "all");
        const resetBtn = document.querySelector<HTMLButtonElement>("[data-map-reset-filter]");
        if (resetBtn) resetBtn.hidden = true;
      };
    });
  }

  // 足迹地图开关与视角切换
  const mapToggleBtn = document.querySelector<HTMLButtonElement>("[data-gallery-map-toggle]");
  const mapPanel = document.querySelector<HTMLElement>("[data-gallery-map-panel]");
  if (mapToggleBtn && mapPanel) {
    mapToggleBtn.onclick = () => {
      mapPanel.hidden = !mapPanel.hidden;
      mapToggleBtn.classList.toggle("primary", !mapPanel.hidden);
      mapToggleBtn.setAttribute("aria-expanded", String(!mapPanel.hidden));
      if (!mapPanel.hidden) renderGalleryMap();
    };
  }
  document.querySelectorAll<HTMLButtonElement>("[data-map-scope]").forEach((btn) => {
    btn.onclick = () => {
      document.querySelectorAll("[data-map-scope]").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      const s = btn.dataset.mapScope;
      currentMapScope = s === "china" ? "china" : s === "flat" ? "flat" : s === "street" ? "street" : s === "sat" ? "sat" : "globe";
      renderGalleryMap();
    };
  });
  const spinToggleBtn = document.querySelector<HTMLButtonElement>("[data-map-spin-toggle]");
  if (spinToggleBtn) {
    spinToggleBtn.onclick = () => {
      if (mapController) spinToggleBtn.textContent = mapController.toggleSpin() ? "暂停自转" : "恢复自转";
    };
  }
  document.querySelector<HTMLButtonElement>("[data-map-zoom-in]")?.addEventListener("click", () => {
    mapController?.adjustZoom(1.35);
  });
  document.querySelector<HTMLButtonElement>("[data-map-zoom-out]")?.addEventListener("click", () => {
    mapController?.adjustZoom(0.74);
  });
  const fsBtn = document.querySelector<HTMLButtonElement>("[data-map-fullscreen-toggle]");
  const mapCard = document.querySelector<HTMLElement>("[data-gallery-map-card]");
  if (fsBtn && mapCard) {
    fsBtn.onclick = () => {
      const full = mapCard.classList.toggle("gm-fullscreen");
      fsBtn.textContent = full ? "退出全屏 ✕" : "全屏大图 ⛶";
    };
  }
  const resetMapFilterBtn = document.querySelector<HTMLButtonElement>("[data-map-reset-filter]");
  if (resetMapFilterBtn) {
    resetMapFilterBtn.onclick = () => {
      resetMapFilterBtn.hidden = true;
      renderGalleryMasonry("all");
    };
  }

  const randomWpBtn = document.querySelector<HTMLButtonElement>("[data-gallery-random-wp]");
  if (randomWpBtn) {
    randomWpBtn.onclick = () => {
      if (!galleryPhotos.length) return;
      const picked = galleryPhotos[Math.floor(Math.random() * galleryPhotos.length)];
      localStorage.setItem("hub_wallpaper_id", picked.id);
      localStorage.setItem("hub_wallpaper_mode", "photo");
      applyWallpaperPhoto(picked);
      randomWpBtn.querySelector("span")!.textContent = `已将《${picked.title.split("·")[0].trim()}》设为首页背景 ✓`;
    };
  }

  const uploadBtn = document.querySelector<HTMLButtonElement>("[data-gallery-upload-btn]");
  const adminPanel = document.querySelector<HTMLElement>("[data-gallery-admin-panel]");
  const closeUploadBtn = document.querySelector<HTMLButtonElement>("[data-gallery-upload-close]");
  if (uploadBtn && adminPanel) {
    uploadBtn.onclick = () => {
      if (!isAdmin) {
        const modal = document.querySelector<HTMLElement>("[data-admin-modal]");
        if (modal) modal.hidden = false;
        return;
      }
      adminPanel.hidden = !adminPanel.hidden;
      if (!adminPanel.hidden) adminPanel.scrollIntoView({ behavior: "smooth" });
    };
  }
  if (closeUploadBtn && adminPanel) {
    closeUploadBtn.onclick = () => {
      adminPanel.hidden = true;
    };
  }

  // 原图与配对 RAW 选择文件名回显
  const fileInput = document.querySelector<HTMLInputElement>("[data-upload-file-input]");
  const fileLabel = document.querySelector<HTMLElement>("[data-upload-filename]");
  const rawInput = document.querySelector<HTMLInputElement>("[data-upload-raw-input]");
  const rawLabel = document.querySelector<HTMLElement>("[data-upload-raw-filename]");
  if (fileInput && fileLabel) {
    fileInput.onchange = () => {
      const f = fileInput.files?.[0];
      if (f) {
        fileLabel.textContent = `已选择主文件：${f.name} (${fmtSize(f.size)})`;
      }
    };
  }
  if (rawInput && rawLabel) {
    rawInput.onchange = () => {
      const f = rawInput.files?.[0];
      rawLabel.textContent = f
        ? `已配对附属文件：${f.name} (${fmtSize(f.size)})`
        : "支持同时配对附带一张 RAW 原片（.NEF / .CR2 / .CR3 / .ARW / .DNG 等）或完整 JPEG";
    };
  }

  const uploadMediaBinary = async (endpoint: string, file: File, meta: Record<string, unknown>) => {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        ...authHeaders(),
        "Content-Type": file.type || "application/octet-stream",
        "X-Photo-Meta": encodeURIComponent(JSON.stringify(meta)),
      },
      body: file,
    });
    return { res, data: await res.json() };
  };

  // 站长上传表单提交（原片/RAW 二进制流 + 可选配对第二文件）
  const uploadForm = document.querySelector<HTMLFormElement>("[data-gallery-upload-form]");
  const uploadFeedback = document.querySelector<HTMLElement>("[data-upload-feedback]");
  const submitBtn = document.querySelector<HTMLButtonElement>("[data-upload-submit-btn]");
  if (uploadForm) {
    uploadForm.onsubmit = async (ev) => {
      ev.preventDefault();
      if (!isAdmin) return;
      const f = fileInput?.files?.[0];
      const paired = rawInput?.files?.[0];
      if (!f) {
        if (uploadFeedback) uploadFeedback.textContent = "请先选择一张相机原图或 RAW 文件";
        return;
      }
      if (uploadFeedback) uploadFeedback.textContent = "正在上传原片并执行 EXIF 提取与 WebP 预览生成...";
      if (submitBtn) submitBtn.disabled = true;
      try {
        const fd = new FormData(uploadForm);
        const meta = {
          filename: f.name,
          title: String(fd.get("title") || ""),
          category: String(fd.get("category") || "风光"),
          location: String(fd.get("location") || ""),
          taken_at: String(fd.get("taken_at") || ""),
          story: String(fd.get("story") || ""),
          camera: String(fd.get("camera") || ""),
          lens: String(fd.get("lens") || ""),
          focal: String(fd.get("focal_length") || ""),
          aperture: String(fd.get("aperture") || ""),
          shutter: String(fd.get("shutter") || ""),
          iso: String(fd.get("iso") || ""),
          is_public: fd.get("is_public") !== null,
          is_wallpaper: fd.get("is_wallpaper") !== null,
          is_pinned: fd.get("is_pinned") !== null,
        };
        const { res, data } = await uploadMediaBinary("/api/gallery/upload", f, meta);
        if (!res.ok || !data.ok) {
          if (uploadFeedback) uploadFeedback.textContent = data.error || "上传失败";
          return;
        }
        if (paired && data.photo?.id) {
          if (uploadFeedback) uploadFeedback.textContent = `主文件已归档，正在继续上传配对文件 ${paired.name}...`;
          const pairRet = await uploadMediaBinary("/api/gallery/attach", paired, {
            id: data.photo.id,
            filename: paired.name,
          });
          if (!pairRet.res.ok || !pairRet.data.ok) {
            if (uploadFeedback) {
              uploadFeedback.textContent = `主文件已上传，但配对文件归档失败：${pairRet.data.error || "未知错误"}`;
            }
            await loadGalleryData();
            return;
          }
        }
        if (uploadFeedback) {
          uploadFeedback.textContent = paired ? "上传成功！主文件与配对原片均已完整归档。" : "上传成功！已生成压缩画幅并归档原片。";
        }
        uploadForm.reset();
        if (fileLabel) fileLabel.textContent = "拖拽或点击选择相机原图或 RAW（单文件上限 200MB）";
        if (rawLabel) rawLabel.textContent = "支持同时配对附带一张 RAW 原片（.NEF / .CR2 / .CR3 / .ARW / .DNG 等）或完整 JPEG";
        await loadGalleryData();
      } catch {
        if (uploadFeedback) uploadFeedback.textContent = "上传请求异常，请检查网络或文件大小";
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    };
  }

  // 灯箱事件绑定
  const lb = document.querySelector<HTMLElement>("[data-lightbox]");
  if (!lb) return;
  const closeLb = () => (lb.hidden = true);
  lb.querySelector<HTMLElement>("[data-lightbox-close]")?.addEventListener("click", closeLb);
  lb.querySelector<HTMLElement>("[data-lightbox-prev]")?.addEventListener("click", () =>
    openLightbox(currentLightboxIdx - 1),
  );
  lb.querySelector<HTMLElement>("[data-lightbox-next]")?.addEventListener("click", () =>
    openLightbox(currentLightboxIdx + 1),
  );
  lb.addEventListener("click", (ev) => {
    if (ev.target === lb) closeLb();
  });

  const setWpBtn = lb.querySelector<HTMLButtonElement>("[data-lb-set-wallpaper]");
  if (setWpBtn) {
    setWpBtn.onclick = () => {
      const p = filteredPhotos[currentLightboxIdx];
      if (!p) return;
      localStorage.setItem("hub_wallpaper_id", p.id);
      localStorage.setItem("hub_wallpaper_mode", "photo");
      applyWallpaperPhoto(p);
      const wpText = lb.querySelector<HTMLElement>("[data-lb-wp-text]");
      if (wpText) wpText.textContent = "已设为我的首页背景 ✓";
    };
  }

  // 站长灯箱操作：在线编辑地点/故事、锁定全站背景、切换公开、删除
  const editToggleBtn = lb.querySelector<HTMLButtonElement>("[data-lb-edit-toggle]");
  const editForm = lb.querySelector<HTMLFormElement>("[data-lb-edit-form]");
  const editFb = lb.querySelector<HTMLElement>("[data-lb-edit-feedback]");
  const presetSel = lb.querySelector<HTMLSelectElement>("[data-lb-city-preset]");
  if (editToggleBtn && editForm) {
    editToggleBtn.onclick = () => {
      editForm.hidden = !editForm.hidden;
    };
  }
  if (presetSel && editForm) {
    presetSel.onchange = () => {
      const val = presetSel.value;
      if (!val) return;
      const [lat, lng, cityName] = val.split(",");
      (editForm.elements.namedItem("lat") as HTMLInputElement).value = lat;
      (editForm.elements.namedItem("lng") as HTMLInputElement).value = lng;
      const locInput = editForm.elements.namedItem("location") as HTMLInputElement;
      if (!locInput.value.trim() || locInput.value.includes("未标注")) {
        locInput.value = cityName;
      }
    };
  }
  if (editForm) {
    editForm.onsubmit = async (ev) => {
      ev.preventDefault();
      const p = filteredPhotos[currentLightboxIdx];
      if (!p) return;
      if (editFb) editFb.textContent = "保存中...";
      const fd = new FormData(editForm);
      const payload = {
        id: p.id,
        title: String(fd.get("title") || "").trim(),
        category: String(fd.get("category") || "cloud"),
        location: String(fd.get("location") || "").trim(),
        lat: String(fd.get("lat") || "").trim(),
        lng: String(fd.get("lng") || "").trim(),
        story: String(fd.get("story") || "").trim(),
      };
      const res = await fetch("/api/gallery/update", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        if (editFb) editFb.textContent = "已保存 ✓";
        await loadGalleryData();
        const newIdx = filteredPhotos.findIndex((x) => x.id === p.id);
        openLightbox(newIdx >= 0 ? newIdx : currentLightboxIdx);
      } else {
        if (editFb) editFb.textContent = "保存失败";
      }
    };
  }

  const pinGlobalBtn = lb.querySelector<HTMLButtonElement>("[data-lb-pin-global]");
  if (pinGlobalBtn) {
    pinGlobalBtn.onclick = async () => {
      const p = filteredPhotos[currentLightboxIdx];
      if (!p) return;
      const res = await fetch("/api/gallery/update", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ id: p.id, is_pinned: 1, is_wallpaper: 1 }),
      });
      if (res.ok) {
        pinGlobalBtn.textContent = "已锁定为全站背景 ✓";
        await loadGalleryData();
      }
    };
  }

  const togglePubBtn = lb.querySelector<HTMLButtonElement>("[data-lb-toggle-public]");
  if (togglePubBtn) {
    togglePubBtn.onclick = async () => {
      const p = filteredPhotos[currentLightboxIdx];
      if (!p) return;
      const nextPub = p.is_public ? 0 : 1;
      const res = await fetch("/api/gallery/update", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ id: p.id, is_public: nextPub }),
      });
      if (res.ok) {
        await loadGalleryData();
        openLightbox(currentLightboxIdx);
      }
    };
  }

  const deleteBtn = lb.querySelector<HTMLButtonElement>("[data-lb-delete]");
  if (deleteBtn) {
    deleteBtn.onclick = async () => {
      const p = filteredPhotos[currentLightboxIdx];
      if (!p || !window.confirm(`确定要删除摄影作品《${p.title}》吗？`)) return;
      const res = await fetch("/api/gallery/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ id: p.id }),
      });
      if (res.ok) {
        closeLb();
        await loadGalleryData();
      }
    };
  }

  const attachInput = lb.querySelector<HTMLInputElement>("[data-lb-attach-input]");
  const attachBtn = lb.querySelector<HTMLButtonElement>("[data-lb-attach-btn]");
  const attachFb = lb.querySelector<HTMLElement>("[data-lb-attach-feedback]");
  if (attachBtn && attachInput) {
    attachBtn.onclick = async () => {
      const p = filteredPhotos[currentLightboxIdx];
      const f = attachInput.files?.[0];
      if (!p || !isAdmin) return;
      if (!f) {
        if (attachFb) attachFb.textContent = "请先选择需要补传的 JPEG 原图或 RAW 原片";
        return;
      }
      attachBtn.disabled = true;
      if (attachFb) attachFb.textContent = `正在上传 ${f.name} (${fmtSize(f.size)})...`;
      try {
        const { res, data } = await uploadMediaBinary("/api/gallery/attach", f, {
          id: p.id,
          filename: f.name,
        });
        if (res.ok && data.ok) {
          if (attachFb) attachFb.textContent = "归档成功 ✓";
          await loadGalleryData();
          const newIdx = filteredPhotos.findIndex((x) => x.id === p.id);
          openLightbox(newIdx >= 0 ? newIdx : currentLightboxIdx);
        } else {
          if (attachFb) attachFb.textContent = data.error || "归档失败";
        }
      } catch {
        if (attachFb) attachFb.textContent = "上传异常，请检查网络或文件大小";
      } finally {
        attachBtn.disabled = false;
      }
    };
  }
}

/* =========================================================================
   7. 导航菜单、卡片微倾与视差画卷
   ========================================================================= */
function initMenu() {
  const btn = document.querySelector<HTMLButtonElement>("[data-menu-btn]");
  const links = document.querySelector<HTMLElement>("[data-nav-links]");
  if (!btn || !links) return;
  btn.onclick = () => {
    const open = links.classList.toggle("open");
    btn.setAttribute("aria-expanded", open ? "true" : "false");
  };
  links.querySelectorAll("a").forEach((a) =>
    a.addEventListener("click", () => {
      links.classList.remove("open");
      btn.setAttribute("aria-expanded", "false");
    }),
  );
}

function initReveal() {
  const els = document.querySelectorAll<HTMLElement>("[data-reveal], .reveal");
  if (!els.length) return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    els.forEach((el) => el.classList.add("in"));
    return;
  }
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (e.isIntersecting) {
          e.target.classList.add("in");
          io.unobserve(e.target);
        }
      }
    },
    { threshold: 0.06, rootMargin: "0px 0px -4% 0px" },
  );
  els.forEach((el) => io.observe(el));
}

let cardPhysicsBound = false;
function initCardPhysics() {
  if (cardPhysicsBound) return;
  cardPhysicsBound = true;
  const selector = ".card, .dk-widget, .subpage-bar, .lib-shelf, .masonry-card";
  document.addEventListener(
    "pointermove",
    (ev) => {
      if (ev.pointerType === "touch") return;
      const target = (ev.target as HTMLElement | null)?.closest<HTMLElement>(selector);
      if (!target) return;
      const r = target.getBoundingClientRect();
      target.style.setProperty("--mx", `${ev.clientX - r.left}px`);
      target.style.setProperty("--my", `${ev.clientY - r.top}px`);
    },
    { passive: true },
  );
}

function initStageParallax() {
  if (stageCleanup) {
    stageCleanup();
    stageCleanup = undefined;
  }
  const finePointer = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!finePointer || reduced) return;

  let targetX = 0;
  let targetY = 0;
  let curX = 0;
  let curY = 0;
  let rafId = 0;

  const step = () => {
    curX += (targetX - curX) * 0.08;
    curY += (targetY - curY) * 0.08;
    document.documentElement.style.setProperty("--px", curX.toFixed(4));
    document.documentElement.style.setProperty("--py", curY.toFixed(4));
    if (Math.abs(targetX - curX) > 0.001 || Math.abs(targetY - curY) > 0.001) {
      rafId = window.requestAnimationFrame(step);
    } else {
      rafId = 0;
    }
  };

  const onMove = (ev: PointerEvent) => {
    targetX = (ev.clientX / window.innerWidth) * 2 - 1;
    targetY = (ev.clientY / window.innerHeight) * 2 - 1;
    if (!rafId) rafId = window.requestAnimationFrame(step);
  };

  window.addEventListener("pointermove", onMove, { passive: true });
  stageCleanup = () => {
    window.removeEventListener("pointermove", onMove);
    if (rafId) window.cancelAnimationFrame(rafId);
  };
}

/* =========================================================================
   作者档案全站同步 & 关于页站长在线编辑（文字 + 头像居中裁切 WebP 上传）
   ========================================================================= */
interface AuthorProfileData {
  name: string;
  english_name: string;
  role: string;
  cities: string;
  status: string;
  bio: string;
  avatar_url: string;
}

let cachedAuthorProfile: AuthorProfileData | null = null;

function applyAuthorProfileToDOM(p: AuthorProfileData) {
  if (p.avatar_url) {
    document.querySelectorAll<HTMLImageElement>("[data-author-avatar]").forEach((img) => {
      if (img.getAttribute("src") !== p.avatar_url) img.src = p.avatar_url;
    });
  }
  const setText = (sel: string, val: string) => {
    if (!val) return;
    document.querySelectorAll<HTMLElement>(sel).forEach((el) => {
      el.textContent = val;
    });
  };
  setText("[data-author-name]", p.name);
  setText("[data-author-en]", p.english_name);
  setText("[data-author-role]", p.role);
  setText("[data-author-cities]", p.cities);
  setText("[data-author-status]", p.status);
  setText("[data-author-bio]", p.bio);

  const form = document.querySelector<HTMLFormElement>("[data-about-edit-form]");
  if (form) {
    const setVal = (name: string, val: string) => {
      const inp = form.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement | null;
      if (inp && document.activeElement !== inp) inp.value = val;
    };
    setVal("name", p.name);
    setVal("english_name", p.english_name);
    setVal("role", p.role);
    setVal("cities", p.cities);
    setVal("status", p.status);
    setVal("bio", p.bio);
  }
}

async function loadAuthorProfile() {
  if (cachedAuthorProfile) applyAuthorProfileToDOM(cachedAuthorProfile);
  try {
    const res = await fetch("/api/profile", { cache: "no-store" });
    if (!res.ok) return;
    const data = await res.json();
    if (data.ok && data.profile) {
      cachedAuthorProfile = data.profile as AuthorProfileData;
      applyAuthorProfileToDOM(cachedAuthorProfile);
    }
  } catch {
    /* 保留静态默认资料 */
  }
}

async function cropSquareAvatarBlob(file: File): Promise<Blob> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const size = 512;
      const side = Math.min(img.naturalWidth || size, img.naturalHeight || size);
      const sx = Math.max(0, ((img.naturalWidth || side) - side) / 2);
      const sy = Math.max(0, ((img.naturalHeight || side) - side) / 2);
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        resolve(file);
        return;
      }
      ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
      canvas.toBlob(
        (blob) => {
          resolve(blob && blob.size > 0 ? blob : file);
        },
        "image/webp",
        0.9,
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(file);
    };
    img.src = url;
  });
}

function initAboutPage() {
  const editBtn = document.querySelector<HTMLButtonElement>("[data-about-edit-toggle]");
  const editForm = document.querySelector<HTMLFormElement>("[data-about-edit-form]");
  const editClose = document.querySelector<HTMLButtonElement>("[data-about-edit-close]");
  const editFb = document.querySelector<HTMLElement>("[data-about-edit-feedback]");
  const saveBtn = document.querySelector<HTMLButtonElement>("[data-about-save-btn]");
  const avatarInput = document.querySelector<HTMLInputElement>("[data-about-avatar-input]");
  const avatarFb = document.querySelector<HTMLElement>("[data-about-avatar-feedback]");

  if (editBtn && editForm) {
    editBtn.onclick = () => {
      editForm.hidden = !editForm.hidden;
      if (editFb) editFb.textContent = "";
    };
  }
  if (editClose && editForm) {
    editClose.onclick = () => {
      editForm.hidden = true;
    };
  }

  if (editForm) {
    editForm.onsubmit = async (ev) => {
      ev.preventDefault();
      if (!isAdmin) {
        if (editFb) editFb.textContent = "请先解锁右上角站长管理入口";
        return;
      }
      const fd = new FormData(editForm);
      const payload = {
        name: String(fd.get("name") || "").trim(),
        english_name: String(fd.get("english_name") || "").trim(),
        role: String(fd.get("role") || "").trim(),
        cities: String(fd.get("cities") || "").trim(),
        status: String(fd.get("status") || "").trim(),
        bio: String(fd.get("bio") || "").trim(),
      };
      if (saveBtn) saveBtn.disabled = true;
      if (editFb) editFb.textContent = "保存中...";
      try {
        const res = await fetch("/api/profile", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...authHeaders() },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (res.ok && data.ok && data.profile) {
          cachedAuthorProfile = data.profile as AuthorProfileData;
          applyAuthorProfileToDOM(cachedAuthorProfile);
          if (editFb) editFb.textContent = "已保存并同步全站 ✓";
        } else {
          if (editFb) editFb.textContent = data.error || "保存失败";
        }
      } catch {
        if (editFb) editFb.textContent = "网络异常，请重试";
      } finally {
        if (saveBtn) saveBtn.disabled = false;
      }
    };
  }

  if (avatarInput) {
    avatarInput.onchange = async () => {
      const file = avatarInput.files?.[0];
      avatarInput.value = "";
      if (!file) return;
      if (!isAdmin) {
        if (avatarFb) avatarFb.textContent = "请先登录站长模式";
        return;
      }
      if (avatarFb) avatarFb.textContent = "裁切上传中...";
      try {
        const blob = await cropSquareAvatarBlob(file);
        const res = await fetch("/api/profile/avatar", {
          method: "POST",
          headers: {
            ...authHeaders(),
            "Content-Type": blob.type || "image/webp",
          },
          body: blob,
        });
        const data = await res.json();
        if (res.ok && data.ok && data.profile) {
          cachedAuthorProfile = data.profile as AuthorProfileData;
          applyAuthorProfileToDOM(cachedAuthorProfile);
          if (avatarFb) avatarFb.textContent = "头像已更新 ✓";
        } else {
          if (avatarFb) avatarFb.textContent = data.error || "上传失败";
        }
      } catch {
        if (avatarFb) avatarFb.textContent = "头像上传失败";
      }
    };
  }

  // 一键复制邮箱
  document.querySelectorAll<HTMLButtonElement>("[data-copy-email]").forEach((btn) => {
    btn.onclick = async () => {
      const addr = btn.dataset.copyEmail || "";
      if (!addr) return;
      try {
        await navigator.clipboard.writeText(addr);
        const old = btn.textContent;
        btn.textContent = "已复制 ✓";
        window.setTimeout(() => {
          btn.textContent = old || "复制";
        }, 1600);
      } catch {
        btn.textContent = "复制失败";
      }
    };
  });

  // 实时拉取摄影作品 / 项目 / 藏书统计
  const statPhotos = document.querySelector<HTMLElement>("[data-about-stat-photos]");
  const statPlaces = document.querySelector<HTMLElement>("[data-about-stat-places]");
  const statBooks = document.querySelector<HTMLElement>("[data-about-stat-books]");
  if (statPhotos || statPlaces || statBooks) {
    if (statPhotos) {
      void fetch("/api/gallery/list", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d && Array.isArray(d.photos)) {
            statPhotos.textContent = `${d.photos.length} 幅`;
            if (statPlaces) {
              const places = new Set(d.photos.map((x: { location?: string }) => String(x.location || "").split(/[·・,，]/)[0].trim()).filter(Boolean));
              statPlaces.textContent = `${places.size} 处`;
            }
          }
        })
        .catch(() => {});
    }
    if (statBooks) {
      void fetch("/api/library/list", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d && Array.isArray(d.items)) statBooks.textContent = `${d.items.length} 册`;
        })
        .catch(() => {});
    }
  }
}

function mount() {
  if (clockTimer) window.clearInterval(clockTimer);
  if (statusTimer) window.clearInterval(statusTimer);
  if (statsTimer) window.clearInterval(statsTimer);

  tick();
  clockTimer = window.setInterval(tick, 1000);
  initStatus();
  initMenu();
  initReveal();
  initCardPhysics();
  initStageParallax();
  initWallpaperControls();
  initAdminModal();
  initGalleryPage();
  initAboutPage();

  void refreshWeather();
  void refreshStats();
  void syncAdminStatus();
  void loadGalleryData();
  void loadAuthorProfile();

  statusTimer = window.setInterval(initStatus, 30000);
  statsTimer = window.setInterval(refreshStats, 15000);
}

document.addEventListener("astro:page-load", mount);
// 首页桌面打开「摄影馆」窗口时，用实时作品数据刷新预览缩略图
document.addEventListener("hub:gallery-strip", () => updateHomeGalleryStrip());
document.addEventListener("astro:before-swap", () => {
  if (mapController) {
    mapController.destroy();
    mapController = null;
  }
  if (stageCleanup) {
    stageCleanup();
    stageCleanup = undefined;
  }
});
