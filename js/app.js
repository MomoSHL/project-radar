import { fetchDataFile, fetchLiveRepoMetrics, parseRepoString } from "./github-api.js";
import {
  CATEGORY_ORDER,
  EFFORT_ORDER,
  SEVERITY_ORDER,
  gradeForScore,
  isActiveStatus,
  recomputeViewModel,
} from "./scoring.js";

const STORAGE_KEYS = {
  theme: "project-radar.theme",
  config: "project-radar.config",
  token: "project-radar.token",
  overrides: "project-radar.overrides",
  notes: "project-radar.notes",
};

const CAT_LABELS = {
  security: "Sicherheitslücke",
  risk: "Risiko",
  todo: "To-do",
  recommendation: "Empfehlung",
};

const CAT_PLURALS = {
  security: "Sicherheitslücken",
  risk: "Risiken",
  todo: "To-dos",
  recommendation: "Empfohlene Änderungen",
};

const SEV_LABELS = {
  critical: "Kritisch",
  high: "Hoch",
  medium: "Mittel",
  low: "Niedrig",
};

const STATUS_LABELS = {
  open: "Offen",
  in_progress: "In Arbeit",
  resolved: "Behoben",
  accepted: "Akzeptiert",
};

const IMPACT_LABELS = {
  high: "Hoher Impact",
  medium: "Mittlerer Impact",
  low: "Niedriger Impact",
};

const state = {
  rawData: null,
  vm: null,
  sourceMode: null, // "github" | "demo" | "local"
  sourceMeta: null, // { owner, repo, branch, path, sha, fileName }
  token: "",
  liveByProjectId: {},
  statusOverrides: loadJson(STORAGE_KEYS.overrides, {}),
  notes: loadJson(STORAGE_KEYS.notes, {}),
  route: { view: "overview", projectId: null },
  projectSort: { key: "healthScore", dir: "asc" },
  projectFilter: { tab: "all", domain: "all", severity: "all", status: "all", density: "detailed", search: "" },
  prioritiesFilter: { mode: "packages", packageId: "all", domain: "all", project: "all", severity: "all", category: "all", status: "active", density: "compact", search: "" },
  globalFilter: { group: "all", project: "all", domain: "all", packageId: "all", category: "all", severity: "all", effort: "all", status: "active", source: "all", groupBy: "flat", density: "compact", search: "" },
  todoFilter: { project: "all", severity: "all", effort: "all", status: "active", groupBy: "project", search: "" },
  rememberToken: false,
  liveEnrichEnabled: false,
};

function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function saveJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors
  }
}

function escapeHtml(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeGitHubUrl(url) {
  try {
    const parsed = new URL(String(url));
    if (parsed.protocol === "https:" && parsed.hostname === "github.com") {
      return parsed.href;
    }
  } catch {
    // Invalid URL
  }
  return "";
}

function buildFileUrl(project, fileRef) {
  const base = safeGitHubUrl(project?.url);
  if (!base || !fileRef) return "";
  const m = String(fileRef).match(/^([^:]+?)(?::(\d+)(?:[-–](\d+))?)?$/);
  if (!m) return "";
  const relPath = m[1].trim().replace(/^\/+/, "");
  if (!relPath || relPath.endsWith("/") || relPath.includes("..")) return "";
  const encodedPath = relPath.split("/").map(encodeURIComponent).join("/");
  const branch = encodeURIComponent(project.defaultBranch || "main");
  let anchor = "";
  if (m[2]) {
    anchor = m[3] ? `#L${m[2]}-L${m[3]}` : `#L${m[2]}`;
  }
  return `${base}/blob/${branch}/${encodedPath}${anchor}`;
}

function toneForScore(score) {
  const { statusLevel } = gradeForScore(score);
  return statusLevel;
}

function scoreColorVar(score) {
  const tone = toneForScore(score);
  if (tone === "healthy") return "var(--ok)";
  if (tone === "good") return "var(--accent)";
  if (tone === "watch") return "var(--med)";
  if (tone === "risk") return "var(--high)";
  return "var(--crit)";
}

function formatDateDe(iso) {
  if (!iso) return "–";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return escapeHtml(iso);
  return d.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" });
}

function formatRelativeDays(iso) {
  if (!iso) return "unbekannt";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "–";
  const diffDays = Math.max(0, Math.floor((Date.now() - d.getTime()) / 86400000));
  if (diffDays === 0) return "heute";
  if (diffDays === 1) return "vor 1 Tag";
  return `vor ${diffDays} Tagen`;
}

function parseHashParams() {
  const raw = window.location.hash.replace(/^#/, "");
  if (!raw) return new URLSearchParams();
  return new URLSearchParams(raw);
}

function updateHashRoute(view, projectId = null) {
  const params = new URLSearchParams();
  if (state.sourceMeta?.owner && state.sourceMeta?.repo && state.sourceMode === "github") {
    params.set("repo", `${state.sourceMeta.owner}/${state.sourceMeta.repo}`);
    if (state.sourceMeta.branch && state.sourceMeta.branch !== "main") {
      params.set("branch", state.sourceMeta.branch);
    }
    if (state.sourceMeta.path && state.sourceMeta.path !== "tracker/data/radar-data.json") {
      params.set("path", state.sourceMeta.path);
    }
  }
  if (view === "project" && projectId) {
    params.set("project", projectId);
  } else if (view && view !== "overview") {
    params.set("view", view);
  }
  const next = params.toString();
  const target = next ? `#${next}` : window.location.pathname + window.location.search;
  if (window.location.hash !== (next ? `#${next}` : "")) {
    history.replaceState(null, "", target);
  }
}

function showToast(msg) {
  const wrap = document.getElementById("toast-container");
  if (!wrap) return;
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = msg;
  wrap.appendChild(el);
  setTimeout(() => el.remove(), 2800);
}

function applyTheme(theme) {
  const t = theme === "dark" ? "dark" : "light";
  document.documentElement.setAttribute("data-theme", t);
  try {
    localStorage.setItem(STORAGE_KEYS.theme, t);
  } catch {
    // ignore
  }
}

function initTheme() {
  const saved = (() => {
    try {
      return localStorage.getItem(STORAGE_KEYS.theme);
    } catch {
      return null;
    }
  })();
  if (saved) applyTheme(saved);
  else if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) {
    applyTheme("dark");
  }
}

function renderGaugeSvg(score, sizeClass = "") {
  const r = 34;
  const circ = 2 * Math.PI * r;
  const clamped = Math.max(0, Math.min(100, Number(score) || 0));
  const offset = circ * (1 - clamped / 100);
  const { grade } = gradeForScore(clamped);
  const color = scoreColorVar(clamped);
  return `
    <div class="gauge-wrap ${sizeClass}" aria-label="Score ${clamped} von 100, Note ${grade}">
      <svg viewBox="0 0 80 80" role="img">
        <circle class="gauge-track" cx="40" cy="40" r="${r}"></circle>
        <circle class="gauge-arc" cx="40" cy="40" r="${r}" stroke="${color}"
          stroke-dasharray="${circ.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}"></circle>
      </svg>
      <div class="gauge-center">
        <span class="gauge-num" style="color:${color}">${clamped}</span>
        <span class="gauge-grade">${grade}</span>
      </div>
    </div>
  `;
}

function ciBadgeHtml(github, hygiene) {
  if (!hygiene?.hasWorkflows && !github?.hasCi) {
    return `<span class="badge badge-neutral">Keine CI</span>`;
  }
  const c = github?.latestCiConclusion;
  if (c === "success") return `<span class="badge badge-ok">CI grün</span>`;
  if (c === "failure") return `<span class="badge badge-critical">CI rot</span>`;
  if (c === "in_progress" || c === "queued") return `<span class="badge badge-accent">CI läuft</span>`;
  return `<span class="badge badge-neutral">CI aktiv</span>`;
}

function dependabotBadgeHtml(github) {
  const st = github?.dependabotEnabled;
  if (st === "enabled") {
    const cnt = github.dependabotOpenCount ?? 0;
    return cnt > 0
      ? `<span class="badge badge-high">Dependabot: ${cnt}</span>`
      : `<span class="badge badge-ok">Dependabot an</span>`;
  }
  if (st === "disabled") return `<span class="badge badge-medium">Dependabot aus</span>`;
  return `<span class="badge badge-neutral">Dependabot ?</span>`;
}

function severityBadge(sev) {
  return `<span class="badge badge-${escapeHtml(sev)}">${escapeHtml(SEV_LABELS[sev] || sev)}</span>`;
}

function categoryBadge(cat) {
  return `<span class="badge badge-neutral">${escapeHtml(CAT_LABELS[cat] || cat)}</span>`;
}

function priorityBadge(priority) {
  const p = String(priority || "P3").toUpperCase();
  const cls = p === "P0" ? "badge-p0" : p === "P1" ? "badge-p1" : p === "P2" ? "badge-p2" : "badge-p3";
  return `<span class="badge ${cls}">${escapeHtml(p)}</span>`;
}

function domainBadge(domainId, vm, clickable = true) {
  const dom = vm?.domainMap?.get(domainId);
  const label = dom ? (dom.shortLabel || dom.label) : domainId;
  if (!label) return "";
  if (clickable) {
    return `<button type="button" class="badge badge-domain" data-domain-jump="${escapeHtml(domainId)}" title="Nach Kategorie filtern">${escapeHtml(label)}</button>`;
  }
  return `<span class="badge badge-domain">${escapeHtml(label)}</span>`;
}

function packageBadge(packageId, vm, clickable = true) {
  const wp = vm?.workPackageMap?.get(packageId);
  if (!wp) return "";
  const label = `${wp.id} · ${wp.priority}`;
  if (clickable) {
    return `<button type="button" class="badge badge-pkg" data-pkg-jump="${escapeHtml(wp.id)}" title="${escapeHtml(wp.label)}">${escapeHtml(label)}</button>`;
  }
  return `<span class="badge badge-pkg">${escapeHtml(label)}</span>`;
}

function matchesSearch(f, q, vm) {
  if (!q) return true;
  const pName = vm?.projectMap?.get(f.projectId)?.name || "";
  const dLabel = vm?.domainMap?.get(f._domain)?.label || "";
  const wLabel = vm?.workPackageMap?.get(f._packageId)?.label || "";
  return (
    f.title.toLowerCase().includes(q) ||
    f.summary.toLowerCase().includes(q) ||
    (f.remediation || "").toLowerCase().includes(q) ||
    f.id.toLowerCase().includes(q) ||
    pName.toLowerCase().includes(q) ||
    dLabel.toLowerCase().includes(q) ||
    wLabel.toLowerCase().includes(q) ||
    (f.files || []).some((x) => x.toLowerCase().includes(q)) ||
    (f.tags || []).some((x) => x.toLowerCase().includes(q))
  );
}

function renderDensityToggle(current, idPrefix) {
  return `
    <div class="density-toggle" role="group" aria-label="Darstellung">
      <button type="button" class="density-btn ${current === "compact" ? "active" : ""}" data-${idPrefix}-density="compact">Kompakt</button>
      <button type="button" class="density-btn ${current === "detailed" ? "active" : ""}" data-${idPrefix}-density="detailed">Ausführlich</button>
    </div>
  `;
}

function syncToggleAllButton(container) {
  const btn = container.querySelector("[data-toggle-all]");
  if (!btn) return;
  const items = [...container.querySelectorAll("details.pkg-accordion")];
  const allOpen = items.length > 0 && items.every((d) => d.open);
  btn.setAttribute("aria-expanded", String(allOpen));
}

function bindAccordionToggleAll(container) {
  const btn = container.querySelector("[data-toggle-all]");
  if (btn) {
    btn.addEventListener("click", () => {
      const expand = btn.getAttribute("aria-expanded") !== "true";
      container.querySelectorAll("details.pkg-accordion").forEach((d) => {
        d.open = expand;
      });
      syncToggleAllButton(container);
    });
  }
  container.querySelectorAll("details.pkg-accordion").forEach((d) => {
    d.addEventListener("toggle", () => syncToggleAllButton(container));
  });
  syncToggleAllButton(container);
}

function recomputeAndRender() {
  if (!state.rawData) return;
  state.vm = recomputeViewModel(state.rawData, state.statusOverrides, state.liveByProjectId);
  renderShell();
}

function openConnectGate() {
  document.getElementById("connect-view").hidden = false;
  document.getElementById("dashboard-shell").hidden = true;
}

function openDashboard() {
  document.getElementById("connect-view").hidden = true;
  document.getElementById("dashboard-shell").hidden = false;
  recomputeAndRender();
}

function navigate(view, projectId = null) {
  state.route = { view, projectId };
  if (view === "project") {
    state.projectFilter = { tab: "all", domain: "all", severity: "all", status: "all", density: "detailed", search: "" };
  }
  updateHashRoute(view, projectId);
  closeMobileSidebar();
  renderShell();
  const main = document.getElementById("main-content");
  if (main) main.scrollIntoView({ behavior: "instant", block: "start" });
}

function closeMobileSidebar() {
  document.getElementById("sidebar").classList.remove("open");
  document.getElementById("sidebar-backdrop").hidden = true;
}

function renderSidebar() {
  const vm = state.vm;
  if (!vm) return;

  document.getElementById("nav-count-projects").textContent = String(vm.portfolio.projectCount);
  document.getElementById("nav-count-critical").textContent = String(vm.portfolio.bySeverity.critical + vm.portfolio.bySeverity.high);
  const todoBadge = document.getElementById("nav-count-todos");
  if (todoBadge) todoBadge.textContent = String(vm.portfolio.byCategory.todo);
  document.getElementById("nav-count-findings").textContent = String(vm.portfolio.active);

  document.querySelectorAll(".nav-primary .nav-item").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === state.route.view);
  });

  const exCount = vm.meta?.excludedCount || 0;
  document.getElementById("sidebar-excluded-hint").textContent = exCount > 0 ? `${exCount} ausgeblendet` : "";

  const groupsWrap = document.getElementById("sidebar-project-groups");
  const groups = vm.meta?.groups || [];
  let html = "";
  for (const g of groups) {
    const projs = vm.projects
      .filter((p) => p.group === g.id)
      .sort((a, b) => a.scores.healthScore - b.scores.healthScore || a.name.localeCompare(b.name));
    if (!projs.length) continue;
    html += `<div class="sidebar-group"><div class="group-label">${escapeHtml(g.label)}</div>`;
    for (const p of projs) {
      const tone = toneForScore(p.scores.healthScore);
      const active = state.route.view === "project" && state.route.projectId === p.id ? "active" : "";
      html += `
        <button type="button" class="proj-nav-item ${active}" data-project-id="${escapeHtml(p.id)}">
          <span class="proj-nav-name">${escapeHtml(p.name)}</span>
          <span class="proj-score-dot tone-${tone}-bg">${p.scores.healthScore}</span>
        </button>
      `;
    }
    html += `</div>`;
  }
  groupsWrap.innerHTML = html;

  groupsWrap.querySelectorAll(".proj-nav-item").forEach((btn) => {
    btn.addEventListener("click", () => navigate("project", btn.dataset.projectId));
  });

  const sourceEl = document.getElementById("source-pill");
  if (state.sourceMode === "demo") {
    sourceEl.innerHTML = `<strong>Demo-Modus</strong><br />Fiktiver Beispieldatensatz`;
  } else if (state.sourceMode === "local") {
    sourceEl.innerHTML = `<strong>Lokale Datei</strong><br />${escapeHtml(state.sourceMeta?.fileName || "radar-data.json")}`;
  } else {
    const liveTxt = Object.keys(state.liveByProjectId).length > 0 ? " + Live-GitHub" : "";
    sourceEl.innerHTML = `<strong>GitHub Private</strong>${liveTxt}<br />Audit: ${escapeHtml(formatDateDe(vm.auditDate))}`;
  }

  document.getElementById("btn-refresh-live").hidden = !(state.sourceMode === "github" && state.token);
}

function renderBreadcrumb() {
  const el = document.getElementById("topbar-breadcrumb");
  const vm = state.vm;
  if (!vm) return;
  if (state.route.view === "overview") {
    el.innerHTML = `<strong>Gesamtübersicht</strong> <span>·</span> <span>${vm.portfolio.projectCount} Projekte</span>`;
  } else if (state.route.view === "priorities") {
    el.innerHTML = `<button type="button" data-bc-view="overview">Übersicht</button> <span>/</span> <strong>Maßnahmenplan</strong>`;
  } else if (state.route.view === "todos") {
    el.innerHTML = `<button type="button" data-bc-view="overview">Übersicht</button> <span>/</span> <strong>To-dos</strong>`;
  } else if (state.route.view === "findings") {
    el.innerHTML = `<button type="button" data-bc-view="overview">Übersicht</button> <span>/</span> <strong>Alle Befunde</strong>`;
  } else if (state.route.view === "project") {
    const proj = vm.projectMap.get(state.route.projectId);
    el.innerHTML = `<button type="button" data-bc-view="overview">Übersicht</button> <span>/</span> <strong>${escapeHtml(proj ? proj.name : "Projekt")}</strong>`;
  }
  el.querySelectorAll("[data-bc-view]").forEach((btn) => {
    btn.addEventListener("click", () => navigate(btn.dataset.bcView));
  });
}

function renderOverview() {
  const vm = state.vm;
  const p = vm.portfolio;
  const sortedProjects = [...vm.projects].sort((a, b) => {
    const { key, dir } = state.projectSort;
    const mult = dir === "asc" ? 1 : -1;
    let va, vb;
    if (key === "name") {
      return a.name.localeCompare(b.name) * mult;
    }
    if (key === "healthScore") { va = a.scores.healthScore; vb = b.scores.healthScore; }
    else if (key === "securityScore") { va = a.scores.securityScore; vb = b.scores.securityScore; }
    else if (key === "riskScore") { va = a.scores.riskScore; vb = b.scores.riskScore; }
    else if (key === "criticalHigh") { va = a.counts.criticalHigh; vb = b.counts.criticalHigh; }
    else if (key === "todos") { va = a.counts.byCategory.todo; vb = b.counts.byCategory.todo; }
    else if (key === "pushedAt") {
      va = new Date(a.github?.pushedAt || a.git?.lastCommitDate || 0).getTime();
      vb = new Date(b.github?.pushedAt || b.git?.lastCommitDate || 0).getTime();
    } else { va = a.scores.healthScore; vb = b.scores.healthScore; }
    return (va - vb) * mult || a.name.localeCompare(b.name);
  });

  const sortArrow = (k) => {
    if (state.projectSort.key !== k) return "";
    return state.projectSort.dir === "asc" ? " ▲" : " ▼";
  };

  const rowsHtml = sortedProjects
    .map((proj) => {
      const grp = vm.groupMap.get(proj.group)?.label || proj.group;
      const tone = toneForScore(proj.scores.healthScore);
      const barColor = scoreColorVar(proj.scores.healthScore);
      const lastIso = proj.github?.pushedAt || proj.git?.lastCommitDate;
      return `
        <tr class="clickable-row" data-open-project="${escapeHtml(proj.id)}">
          <td>
            <div class="proj-cell-title">
              <span>${escapeHtml(proj.name)}</span>
              ${proj.visibility === "public" ? `<span class="badge badge-public">Öffentlich</span>` : ""}
              ${proj.git?.submoduleBehind ? `<span class="badge badge-medium">Submodule veraltet</span>` : ""}
            </div>
            <div class="proj-cell-sub">${escapeHtml(grp)} · ${escapeHtml((proj.stack || []).slice(0, 3).join(", "))}</div>
          </td>
          <td>
            <div class="score-bar-cell">
              <span class="mono tabular tone-${tone}" style="font-weight:700;min-width:26px">${proj.scores.healthScore}</span>
              <div class="mini-bar"><span style="width:${proj.scores.healthScore}%;background:${barColor}"></span></div>
              <span class="badge tone-${tone}-bg">${proj.scores.grade}</span>
            </div>
          </td>
          <td class="mono tabular">${proj.counts.bySeverity.critical > 0 ? `<span class="badge badge-critical">${proj.counts.bySeverity.critical} krit.</span> ` : ""}${proj.counts.bySeverity.high > 0 ? `<span class="badge badge-high">${proj.counts.bySeverity.high} hoch</span>` : `<span class="muted">0</span>`}</td>
          <td class="mono tabular">${proj.counts.byCategory.security}</td>
          <td class="mono tabular">${proj.counts.byCategory.risk}</td>
          <td class="mono tabular">${proj.counts.byCategory.todo}</td>
          <td>${ciBadgeHtml(proj.github, proj.hygiene)} ${dependabotBadgeHtml(proj.github)}</td>
          <td class="small secondary tabular">${escapeHtml(formatRelativeDays(lastIso))}</td>
        </tr>
      `;
    })
    .join("");

  const groupsHtml = p.groups
    .map((g) => {
      const color = scoreColorVar(g.avgHealthScore);
      return `
        <div class="bar-row" data-filter-group="${escapeHtml(g.id)}" title="Befunde dieser Gruppe anzeigen">
          <div class="bar-row-head">
            <span><strong>${escapeHtml(g.label)}</strong> <span class="muted small">(${g.projectCount})</span></span>
            <span class="mono tabular small"><strong>${g.avgHealthScore}</strong>/100 · ${g.criticalHigh} krit./hoch</span>
          </div>
          <div class="bar-track"><div class="bar-fill" style="width:${g.avgHealthScore}%;background:${color}"></div></div>
        </div>
      `;
    })
    .join("");

  const themesHtml = p.crossCuttingThemes
    .map((t) => {
      const labelCount = t.total ? `${t.count}/${t.total}` : `${t.count}`;
      const cls = t.severity === "critical" ? "tone-critical" : t.severity === "high" ? "tone-risk" : "tone-watch";
      return `
        <div class="theme-row">
          <div>
            <strong>${escapeHtml(t.label)}</strong>
            <span class="desc">${escapeHtml(t.summary)}</span>
          </div>
          <span class="theme-count ${cls}">${labelCount}</span>
        </div>
      `;
    })
    .join("");

  const domainsHtml = p.domains
    .map((d) => {
      const pct = p.active > 0 ? Math.round((d.active * 100) / p.active) : 0;
      const color = d.critical > 0 ? "var(--crit)" : d.high > 0 ? "var(--high)" : "var(--accent)";
      return `
        <div class="bar-row" data-filter-domain="${escapeHtml(d.id)}" title="Befunde dieser Themen-Kategorie anzeigen">
          <div class="bar-row-head">
            <span><strong>${escapeHtml(d.label)}</strong></span>
            <span class="mono tabular small"><strong>${d.active}</strong> aktiv · ${d.critical > 0 ? `${d.critical} krit. · ` : ""}${d.high} hoch</span>
          </div>
          <div class="bar-track"><div class="bar-fill" style="width:${Math.max(4, pct)}%;background:${color}"></div></div>
        </div>
      `;
    })
    .join("");

  const roadmapHtml = p.workPackages
    .map((wp) => {
      const doneCls = wp.active === 0 ? "is-done" : "";
      return `
        <button type="button" class="pkg-mini-card prio-${escapeHtml(wp.priority)} ${doneCls}" data-open-pkg="${escapeHtml(wp.id)}">
          <div class="pkg-mini-top">
            <span style="display:inline-flex;align-items:center;gap:6px">
              ${priorityBadge(wp.priority)}
              <span class="mono micro muted">${escapeHtml(wp.id)}</span>
            </span>
            <span class="micro muted">${escapeHtml(wp.urgency)}</span>
          </div>
          <div class="pkg-mini-title">${escapeHtml(wp.label.replace(/^Paket \d+:\s*/, ""))}</div>
          <div class="pkg-progress-bar" aria-label="${wp.progressPct}% erledigt"><span style="width:${wp.progressPct}%"></span></div>
          <div class="pkg-mini-stats tabular">
            <span>${wp.critical > 0 ? `<strong class="tone-critical">${wp.critical} krit.</strong> · ` : ""}${wp.high > 0 ? `${wp.high} hoch · ` : ""}${wp.active} offen</span>
            <span class="mono">${wp.resolved}/${wp.total}</span>
          </div>
        </button>
      `;
    })
    .join("");

  const prioHtml = p.topPriorities.slice(0, 6)
    .map((f) => {
      const projName = vm.projectMap.get(f.projectId)?.name || f.projectId;
      return `
        <div class="priority-row" data-jump-project="${escapeHtml(f.projectId)}" data-jump-cat="${escapeHtml(f.category)}">
          ${severityBadge(f.severity)}
          <div>
            <div class="priority-title">${escapeHtml(f.title)}</div>
            <div class="priority-meta">
              <span>${escapeHtml(projName)}</span>
              <span>${escapeHtml(CAT_LABELS[f.category])}</span>
              <span>${escapeHtml(vm.workPackageMap.get(f._packageId)?.id || "")}</span>
              <span class="mono">${escapeHtml(f.id)}</span>
            </div>
          </div>
          <span class="badge badge-neutral">Aufwand ${escapeHtml(f.effort)}</span>
        </div>
      `;
    })
    .join("");

  const qwHtml = p.quickWins.slice(0, 6)
    .map((f) => {
      const projName = vm.projectMap.get(f.projectId)?.name || f.projectId;
      return `
        <div class="priority-row" data-jump-project="${escapeHtml(f.projectId)}" data-jump-cat="${escapeHtml(f.category)}">
          ${severityBadge(f.severity)}
          <div>
            <div class="priority-title">${escapeHtml(f.title)}</div>
            <div class="priority-meta">
              <span>${escapeHtml(projName)}</span>
              <span>${escapeHtml(CAT_LABELS[f.category])}</span>
            </div>
          </div>
          <span class="badge badge-ok">Quick Win</span>
        </div>
      `;
    })
    .join("");

  const excludedList = (vm.meta?.excludedProjects || []).map((e) => escapeHtml(e.name)).join(", ");
  const main = document.getElementById("main-content");
  main.innerHTML = `
    <div class="page-header">
      <div>
        <h1>Portfolio-Übersicht</h1>
        <p class="page-subtitle">
          Gemeinsamer Risiko-, Sicherheits- und To-do-Status aller ${p.projectCount} aktiven Projekte.
          Stand des Tiefen-Audits: ${escapeHtml(formatDateDe(vm.auditDate))}${state.sourceMode === "demo" ? " (fiktive Demo-Daten)" : ""}.
        </p>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button id="btn-ov-priorities" type="button" class="btn btn-primary btn-sm">Maßnahmenplan (${p.workPackages.length} Pakete)</button>
        <button id="btn-ov-todos" type="button" class="btn btn-ghost btn-sm">To-dos (${p.byCategory.todo})</button>
        <button id="btn-ov-findings" type="button" class="btn btn-ghost btn-sm">Alle ${p.active} Befunde</button>
      </div>
    </div>

    <section class="kpi-strip" aria-label="Portfolio-Kennzahlen">
      <div class="kpi-card kpi-card-hero">
        ${renderGaugeSvg(p.healthScore)}
        <div>
          <div class="kpi-label">Portfolio Health</div>
          <div class="kpi-value" style="font-size:22px">Note ${p.grade}</div>
          <div class="kpi-meta tabular">Sicherheit ${p.securityScore} · Stabilität ${p.riskScore} · Hygiene ${p.hygieneScore}</div>
        </div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Sicherheitslücken</div>
        <div class="kpi-value ${p.bySeverity.critical > 0 ? "tone-critical" : "tone-risk"}">${p.byCategory.security}</div>
        <div class="kpi-meta tabular">${p.bySeverity.critical} kritisch · ${p.bySeverity.high} hoch (gesamt)</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Risiken</div>
        <div class="kpi-value">${p.byCategory.risk}</div>
        <div class="kpi-meta tabular">${p.byCategory.recommendation} Empfehlungen offen</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Offene To-dos</div>
        <div class="kpi-value">${p.byCategory.todo}</div>
        <div class="kpi-meta tabular">${p.resolved} von ${p.total} Befunden behoben</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">CI &amp; Dependabot</div>
        <div class="kpi-value">${p.ciCoverage.green}/${p.ciCoverage.total}</div>
        <div class="kpi-meta tabular">${p.ciCoverage.failing} CI rot · ${p.dependabotCoverage.enabled}/${p.dependabotCoverage.total} Dependabot</div>
      </div>
    </section>

    <section class="sheet sheet-pad" aria-label="Teilpakete nach Dringlichkeit">
      <div style="display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:8px;margin-bottom:14px">
        <h2 style="font-size:15px">Teilpakete nach Dringlichkeit (P0 → P3)</h2>
        <span class="muted small">Klick öffnet das Teilpaket im Maßnahmenplan</span>
      </div>
      <div class="pkg-roadmap-grid">${roadmapHtml}</div>
    </section>

    <section class="sheet" aria-label="Projekt-Matrix">
      <div class="sheet-head">
        <h2>Alle Projekte im Vergleich</h2>
        <span class="muted small">Klick auf eine Zeile öffnet die Einzelansicht</span>
      </div>
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th><button type="button" class="sort-btn" data-sort="name">Projekt${sortArrow("name")}</button></th>
              <th><button type="button" class="sort-btn" data-sort="healthScore">Health${sortArrow("healthScore")}</button></th>
              <th><button type="button" class="sort-btn" data-sort="criticalHigh">Krit. / Hoch${sortArrow("criticalHigh")}</button></th>
              <th><button type="button" class="sort-btn" data-sort="securityScore">Sich.${sortArrow("securityScore")}</button></th>
              <th><button type="button" class="sort-btn" data-sort="riskScore">Risiken${sortArrow("riskScore")}</button></th>
              <th><button type="button" class="sort-btn" data-sort="todos">To-dos${sortArrow("todos")}</button></th>
              <th>Automatisierung</th>
              <th><button type="button" class="sort-btn" data-sort="pushedAt">Letzte Aktivität${sortArrow("pushedAt")}</button></th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
    </section>

    <section class="grid-2">
      <div class="sheet sheet-pad">
        <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:14px">
          <h2 style="font-size:15px">Befunde nach Themen-Kategorie</h2>
          <span class="muted small">Klick filtert Befunde</span>
        </div>
        <div class="bar-list">${domainsHtml}</div>
      </div>
      <div class="sheet sheet-pad">
        <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:14px">
          <h2 style="font-size:15px">Health nach Projektgruppe</h2>
          <span class="muted small">Klick filtert Befunde</span>
        </div>
        <div class="bar-list">${groupsHtml}</div>
      </div>
    </section>

    <section class="sheet sheet-pad">
      <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:14px">
        <h2 style="font-size:15px">Übergreifende Muster</h2>
        <span class="muted small">Portfolio-weite Hebel</span>
      </div>
      <div class="theme-list grid-2">${themesHtml}</div>
    </section>

    <section class="grid-2">
      <div class="sheet">
        <div class="sheet-head">
          <h2>Top-Prioritäten (Kritisch &amp; Hoch)</h2>
          <button id="btn-see-all-prio" type="button" class="btn btn-ghost btn-sm">Alle ansehen</button>
        </div>
        <div class="priority-list">${prioHtml || `<div class="empty-state">Keine offenen kritischen/hohen Sicherheits- oder Risikobefunde.</div>`}</div>
      </div>
      <div class="sheet">
        <div class="sheet-head">
          <h2>Quick Wins (Aufwand S · Hoher Impact)</h2>
          <button id="btn-see-all-qw" type="button" class="btn btn-ghost btn-sm">Alle ansehen</button>
        </div>
        <div class="priority-list">${qwHtml || `<div class="empty-state">Keine offenen Quick Wins vorhanden.</div>`}</div>
      </div>
    </section>

    ${vm.meta?.excludedCount ? `
      <div class="excluded-note">
        <span><strong>Bewusst ausgeblendet (${vm.meta.excludedCount}):</strong> ${excludedList || "–"}</span>
        <span class="muted small">Gruppen: ${escapeHtml((vm.meta.excludedGroups || []).join(", "))}</span>
      </div>
    ` : ""}
  `;

  main.querySelectorAll("[data-open-project]").forEach((tr) => {
    tr.addEventListener("click", () => navigate("project", tr.dataset.openProject));
  });
  main.querySelectorAll("[data-sort]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const k = btn.dataset.sort;
      if (state.projectSort.key === k) {
        state.projectSort.dir = state.projectSort.dir === "asc" ? "desc" : "asc";
      } else {
        state.projectSort.key = k;
        state.projectSort.dir = k === "name" || k === "healthScore" ? "asc" : "desc";
      }
      renderOverview();
    });
  });
  main.querySelectorAll("[data-filter-group]").forEach((row) => {
    row.addEventListener("click", () => {
      state.globalFilter.group = row.dataset.filterGroup;
      state.globalFilter.project = "all";
      navigate("findings");
    });
  });
  main.querySelectorAll("[data-filter-domain]").forEach((row) => {
    row.addEventListener("click", () => {
      state.globalFilter.domain = row.dataset.filterDomain;
      state.globalFilter.project = "all";
      state.globalFilter.group = "all";
      navigate("findings");
    });
  });
  main.querySelectorAll("[data-open-pkg]").forEach((card) => {
    card.addEventListener("click", () => {
      state.prioritiesFilter.mode = "packages";
      state.prioritiesFilter.packageId = card.dataset.openPkg;
      state.prioritiesFilter.domain = "all";
      navigate("priorities");
    });
  });
  main.querySelectorAll("[data-jump-project]").forEach((row) => {
    row.addEventListener("click", () => {
      navigate("project", row.dataset.jumpProject);
      if (row.dataset.jumpCat) {
        state.projectFilter.tab = row.dataset.jumpCat;
        renderProjectDetail();
      }
    });
  });
  document.getElementById("btn-ov-priorities")?.addEventListener("click", () => navigate("priorities"));
  document.getElementById("btn-ov-todos")?.addEventListener("click", () => navigate("todos"));
  document.getElementById("btn-ov-findings")?.addEventListener("click", () => navigate("findings"));
  document.getElementById("btn-see-all-prio")?.addEventListener("click", () => navigate("priorities"));
  document.getElementById("btn-see-all-qw")?.addEventListener("click", () => navigate("priorities"));
}

function renderFindingCard(f, project, showProjectLabel = false) {
  const vm = state.vm;
  const st = f._status || f.status;
  const noteVal = state.notes[f.id] || "";
  const filesHtml = (f.files || [])
    .map((fileRef) => {
      const href = buildFileUrl(project, fileRef);
      return href
        ? `<a class="file-chip" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(fileRef)}</a>`
        : `<span class="file-chip">${escapeHtml(fileRef)}</span>`;
    })
    .join("");

  const statusOptions = Object.entries(STATUS_LABELS)
    .map(([k, label]) => `<option value="${k}" ${st === k ? "selected" : ""}>${label}</option>`)
    .join("");

  return `
    <article class="finding-card is-${escapeHtml(st)}" data-finding-id="${escapeHtml(f.id)}">
      <div class="finding-head">
        <div>
          <div class="finding-badges">
            ${severityBadge(f.severity)}
            ${categoryBadge(f.category)}
            ${packageBadge(f._packageId, vm, true)}
            ${domainBadge(f._domain, vm, true)}
            ${showProjectLabel && project ? `<button type="button" class="badge badge-accent" style="border:none;cursor:pointer" data-proj-jump="${escapeHtml(project.id)}">${escapeHtml(project.name)}</button>` : ""}
            <span class="badge badge-neutral">Aufwand ${escapeHtml(f.effort)}</span>
            <span class="badge badge-neutral">${escapeHtml(IMPACT_LABELS[f.impact] || f.impact)}</span>
            <span class="badge badge-neutral">${f.source === "auto-scan" ? "Auto-Scan" : "Tiefen-Audit"}</span>
            <span class="finding-id">${escapeHtml(f.id)}</span>
          </div>
          <h3 class="finding-title">${escapeHtml(f.title)}</h3>
        </div>
        <select class="finding-status-select" aria-label="Status für ${escapeHtml(f.id)}" data-status-select="${escapeHtml(f.id)}">
          ${statusOptions}
        </select>
      </div>
      <p class="finding-summary">${escapeHtml(f.summary)}</p>
      <div class="finding-remediation">
        <strong>Empfohlene Lösung</strong>
        ${escapeHtml(f.remediation)}
      </div>
      ${filesHtml ? `<div class="finding-files">${filesHtml}</div>` : ""}
      <div class="finding-note-row">
        <input type="text" class="finding-note-input" placeholder="Persönliche Notiz zu ${escapeHtml(f.id)} (nur lokal im Browser gespeichert)…"
          value="${escapeHtml(noteVal)}" data-note-input="${escapeHtml(f.id)}" />
      </div>
    </article>
  `;
}

function renderCompactFindingRow(f, project, showProjectLabel = false) {
  const vm = state.vm;
  const st = f._status || f.status;
  const noteVal = state.notes[f.id] || "";
  const filesHtml = (f.files || [])
    .map((fileRef) => {
      const href = buildFileUrl(project, fileRef);
      return href
        ? `<a class="file-chip" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(fileRef)}</a>`
        : `<span class="file-chip">${escapeHtml(fileRef)}</span>`;
    })
    .join("");

  const statusOptions = Object.entries(STATUS_LABELS)
    .map(([k, label]) => `<option value="${k}" ${st === k ? "selected" : ""}>${label}</option>`)
    .join("");

  return `
    <details class="finding-compact is-${escapeHtml(st)}" data-finding-id="${escapeHtml(f.id)}">
      <summary>
        <div class="finding-compact-main">
          ${severityBadge(f.severity)}
          ${showProjectLabel && project ? `<span class="badge badge-accent">${escapeHtml(project.name)}</span>` : ""}
          <span class="finding-compact-title">${escapeHtml(f.title)}</span>
        </div>
        <div class="finding-compact-meta">
          ${domainBadge(f._domain, vm, false)}
          <span class="badge badge-neutral">${escapeHtml(CAT_LABELS[f.category] || f.category)}</span>
          <span class="badge badge-neutral mono">${escapeHtml(f.effort)}</span>
          <span class="finding-id">${escapeHtml(f.id)}</span>
          <select class="finding-status-select" aria-label="Status für ${escapeHtml(f.id)}" data-status-select="${escapeHtml(f.id)}" data-stop-summary="1">
            ${statusOptions}
          </select>
        </div>
      </summary>
      <div class="finding-compact-body">
        <div class="finding-badges" style="margin-bottom:0">
          ${packageBadge(f._packageId, vm, true)}
          ${domainBadge(f._domain, vm, true)}
          ${showProjectLabel && project ? `<button type="button" class="badge badge-accent" style="border:none;cursor:pointer" data-proj-jump="${escapeHtml(project.id)}">${escapeHtml(project.name)} öffnen →</button>` : ""}
          <span class="badge badge-neutral">${escapeHtml(IMPACT_LABELS[f.impact] || f.impact)}</span>
          <span class="badge badge-neutral">${f.source === "auto-scan" ? "Auto-Scan" : "Tiefen-Audit"}</span>
        </div>
        <p class="finding-summary">${escapeHtml(f.summary)}</p>
        <div class="finding-remediation">
          <strong>Empfohlene Lösung</strong>
          ${escapeHtml(f.remediation)}
        </div>
        ${filesHtml ? `<div class="finding-files">${filesHtml}</div>` : ""}
        <div class="finding-note-row">
          <input type="text" class="finding-note-input" placeholder="Persönliche Notiz zu ${escapeHtml(f.id)} (nur lokal im Browser gespeichert)…"
            value="${escapeHtml(noteVal)}" data-note-input="${escapeHtml(f.id)}" />
        </div>
      </div>
    </details>
  `;
}

function renderFindingItem(f, project, showProjectLabel, density) {
  return density === "compact"
    ? renderCompactFindingRow(f, project, showProjectLabel)
    : renderFindingCard(f, project, showProjectLabel);
}

function bindFindingInteractions(container) {
  container.querySelectorAll("[data-stop-summary]").forEach((el) => {
    el.addEventListener("click", (e) => e.stopPropagation());
    el.addEventListener("keydown", (e) => {
      if (e.key === " " || e.key === "Enter") e.stopPropagation();
    });
  });

  container.querySelectorAll("[data-status-select]").forEach((sel) => {
    sel.addEventListener("change", (e) => {
      e.stopPropagation();
      const id = sel.dataset.statusSelect;
      state.statusOverrides[id] = sel.value;
      saveJson(STORAGE_KEYS.overrides, state.statusOverrides);
      recomputeAndRender();
      showToast(`${id}: Status auf „${STATUS_LABELS[sel.value]}“ gesetzt`);
    });
  });

  container.querySelectorAll("[data-note-input]").forEach((inp) => {
    inp.addEventListener("change", () => {
      const id = inp.dataset.noteInput;
      const val = inp.value.trim();
      if (val) state.notes[id] = val;
      else delete state.notes[id];
      saveJson(STORAGE_KEYS.notes, state.notes);
      showToast(`Notiz zu ${id} lokal gespeichert`);
    });
  });

  container.querySelectorAll("[data-proj-jump]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      navigate("project", btn.dataset.projJump);
    });
  });

  container.querySelectorAll("[data-domain-jump]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      state.prioritiesFilter.mode = "domains";
      state.prioritiesFilter.domain = btn.dataset.domainJump;
      state.prioritiesFilter.packageId = "all";
      navigate("priorities");
    });
  });

  container.querySelectorAll("[data-pkg-jump]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      state.prioritiesFilter.mode = "packages";
      state.prioritiesFilter.packageId = btn.dataset.pkgJump;
      state.prioritiesFilter.domain = "all";
      navigate("priorities");
    });
  });
}

function renderProjectDetail() {
  const vm = state.vm;
  const proj = vm.projectMap.get(state.route.projectId);
  const main = document.getElementById("main-content");
  if (!proj) {
    main.innerHTML = `<div class="sheet sheet-pad empty-state">Projekt nicht gefunden.</div>`;
    return;
  }

  const idx = vm.projects.findIndex((p) => p.id === proj.id);
  const prevProj = idx > 0 ? vm.projects[idx - 1] : null;
  const nextProj = idx < vm.projects.length - 1 ? vm.projects[idx + 1] : null;
  const grpLabel = vm.groupMap.get(proj.group)?.label || proj.group;
  const safeRepoUrl = safeGitHubUrl(proj.url);

  const pf = state.projectFilter;
  const qProj = pf.search.trim().toLowerCase();
  const filteredFindings = proj._findings
    .filter((f) => pf.tab === "all" || f.category === pf.tab)
    .filter((f) => pf.domain === "all" || f._domain === pf.domain)
    .filter((f) => pf.severity === "all" || f.severity === pf.severity)
    .filter((f) => {
      if (pf.status === "all") return true;
      if (pf.status === "active") return isActiveStatus(f._status);
      return f._status === pf.status;
    })
    .filter((f) => matchesSearch(f, qProj, vm))
    .sort(
      (a, b) =>
        (CATEGORY_ORDER[a.category] ?? 9) - (CATEGORY_ORDER[b.category] ?? 9) ||
        (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9) ||
        a.id.localeCompare(b.id)
    );

  const projDomainOpts = vm.portfolio.domains
    .map((d) => `<option value="${escapeHtml(d.id)}" ${pf.domain === d.id ? "selected" : ""}>${escapeHtml(d.label)}</option>`)
    .join("");

  const tabCounts = {
    all: proj._findings.length,
    security: proj._findings.filter((f) => f.category === "security").length,
    risk: proj._findings.filter((f) => f.category === "risk").length,
    todo: proj._findings.filter((f) => f.category === "todo").length,
    recommendation: proj._findings.filter((f) => f.category === "recommendation").length,
  };

  const lastIso = proj.github?.pushedAt || proj.git?.lastCommitDate;
  const langsTxt = (proj.hygiene?.languages || []).map((l) => `${l.name} (${l.sharePct}%)`).join(" · ") || "–";

  main.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px">
      <button id="btn-back-overview" type="button" class="btn btn-ghost btn-sm">← Zur Gesamtübersicht</button>
      <div class="project-switcher">
        <button id="btn-prev-proj" type="button" class="btn btn-ghost btn-sm" ${prevProj ? "" : "disabled"}>← ${prevProj ? escapeHtml(prevProj.name) : "Anfang"}</button>
        <button id="btn-next-proj" type="button" class="btn btn-ghost btn-sm" ${nextProj ? "" : "disabled"}>${nextProj ? escapeHtml(nextProj.name) : "Ende"} →</button>
      </div>
    </div>

    <section class="sheet sheet-pad">
      <div class="detail-hero">
        <div>
          <div class="detail-title-row">
            <h1>${escapeHtml(proj.name)}</h1>
            <span class="badge ${proj.visibility === "public" ? "badge-public" : "badge-neutral"}">${proj.visibility === "public" ? "Öffentlich" : "Privat"}</span>
            <span class="badge badge-accent">${escapeHtml(grpLabel)}</span>
            ${safeRepoUrl ? `<a class="btn btn-ghost btn-sm" href="${escapeHtml(safeRepoUrl)}" target="_blank" rel="noopener noreferrer">Auf GitHub ↗</a>` : ""}
          </div>
          <p class="page-subtitle">${escapeHtml(proj.description)}</p>
          <div class="detail-badges">
            ${ciBadgeHtml(proj.github, proj.hygiene)}
            ${dependabotBadgeHtml(proj.github)}
            ${proj.git?.submoduleBehind ? `<span class="badge badge-medium">Submodule hinter HEAD (${escapeHtml(proj.git.submoduleSha || "?")})</span>` : ""}
            ${(proj.stack || []).map((s) => `<span class="badge badge-neutral">${escapeHtml(s)}</span>`).join("")}
          </div>
        </div>
        <div class="detail-gauges">
          <div class="detail-gauge-item">
            ${renderGaugeSvg(proj.scores.healthScore, "gauge-lg")}
            <span class="caption">Gesamt</span>
          </div>
          <div class="detail-gauge-item">
            ${renderGaugeSvg(proj.scores.securityScore)}
            <span class="caption">Sicherheit</span>
          </div>
          <div class="detail-gauge-item">
            ${renderGaugeSvg(proj.scores.riskScore)}
            <span class="caption">Stabilität</span>
          </div>
        </div>
      </div>

      <div class="fact-grid">
        <div class="fact-item">
          <strong>Letzter Commit</strong>
          <span>${escapeHtml(formatDateDe(lastIso))} <span class="muted">(${escapeHtml(formatRelativeDays(lastIso))})</span></span>
        </div>
        <div class="fact-item">
          <strong>Aktivität (30d / 90d)</strong>
          <span class="mono tabular">${proj.git?.commits30d ?? 0} / ${proj.git?.commits90d ?? 0} Commits</span>
        </div>
        <div class="fact-item">
          <strong>Sprachen &amp; Codeumfang</strong>
          <span>${escapeHtml(langsTxt)} · <span class="mono tabular">${proj.hygiene?.locEstimate ?? 0} LOC</span></span>
        </div>
        <div class="fact-item">
          <strong>Branch &amp; Hygiene</strong>
          <span><code class="mono">${escapeHtml(proj.defaultBranch)}</code> · Hygiene-Score <strong class="tabular">${proj.scores.hygieneScore}/100</strong></span>
        </div>
      </div>
    </section>

    <section class="grid-2">
      <div class="sheet sheet-pad">
        <h2 style="font-size:14px;margin-bottom:10px">Stärken &amp; positive Befunde</h2>
        <ul class="strength-list">
          ${(proj.strengths || []).map((s) => `<li>${escapeHtml(s)}</li>`).join("") || "<li>Noch keine Stärken dokumentiert.</li>"}
        </ul>
      </div>
      <div class="sheet sheet-pad">
        <h2 style="font-size:14px;margin-bottom:10px">Test- &amp; CI-Stand</h2>
        <p class="secondary small" style="margin-bottom:10px">${escapeHtml(proj.testSummary || "Keine Angaben")}</p>
        <div class="detail-badges">
          <span class="badge ${proj.hygiene?.hasReadme ? "badge-ok" : "badge-medium"}">README ${proj.hygiene?.hasReadme ? "✓" : "fehlt"}</span>
          <span class="badge ${proj.hygiene?.hasAgentsMd ? "badge-ok" : "badge-neutral"}">AGENTS.md ${proj.hygiene?.hasAgentsMd ? "✓" : "–"}</span>
          <span class="badge ${proj.hygiene?.hasGitignore ? "badge-ok" : "badge-medium"}">.gitignore ${proj.hygiene?.hasGitignore ? "✓" : "fehlt"}</span>
          <span class="badge ${proj.hygiene?.hasTests ? "badge-ok" : "badge-medium"}">Tests ${proj.hygiene?.hasTests ? `(${proj.hygiene.testFileCount})` : "fehlt"}</span>
          <span class="badge ${proj.hygiene?.hasLockfile ? "badge-ok" : "badge-neutral"}">Lockfile ${proj.hygiene?.hasLockfile ? "✓" : "–"}</span>
        </div>
      </div>
    </section>

    <section class="sheet">
      <div class="view-mode-bar">
        <div class="tabs" role="tablist" style="border-bottom:none;padding:0">
          <button type="button" class="tab-btn ${pf.tab === "all" ? "active" : ""}" data-tab="all">Alle <span class="tab-count">${tabCounts.all}</span></button>
          <button type="button" class="tab-btn ${pf.tab === "security" ? "active" : ""}" data-tab="security">Sicherheitslücken <span class="tab-count">${tabCounts.security}</span></button>
          <button type="button" class="tab-btn ${pf.tab === "risk" ? "active" : ""}" data-tab="risk">Risiken <span class="tab-count">${tabCounts.risk}</span></button>
          <button type="button" class="tab-btn ${pf.tab === "todo" ? "active" : ""}" data-tab="todo">To-dos <span class="tab-count">${tabCounts.todo}</span></button>
          <button type="button" class="tab-btn ${pf.tab === "recommendation" ? "active" : ""}" data-tab="recommendation">Empfehlungen <span class="tab-count">${tabCounts.recommendation}</span></button>
        </div>
        <div class="view-mode-actions">
          ${renderDensityToggle(pf.density, "proj")}
        </div>
      </div>

      <div class="filter-bar">
        <input id="proj-search" type="search" placeholder="Suche in Befunden, Dateien, Kategorien, Tags…" value="${escapeHtml(pf.search)}" />
        <select id="proj-domain-filter" aria-label="Themen-Kategorie filtern">
          <option value="all" ${pf.domain === "all" ? "selected" : ""}>Alle Themen-Kategorien</option>
          ${projDomainOpts}
        </select>
        <select id="proj-sev-filter" aria-label="Schweregrad filtern">
          <option value="all" ${pf.severity === "all" ? "selected" : ""}>Alle Schweregrade</option>
          <option value="critical" ${pf.severity === "critical" ? "selected" : ""}>Kritisch</option>
          <option value="high" ${pf.severity === "high" ? "selected" : ""}>Hoch</option>
          <option value="medium" ${pf.severity === "medium" ? "selected" : ""}>Mittel</option>
          <option value="low" ${pf.severity === "low" ? "selected" : ""}>Niedrig</option>
        </select>
        <select id="proj-status-filter" aria-label="Status filtern">
          <option value="all" ${pf.status === "all" ? "selected" : ""}>Alle Status</option>
          <option value="active" ${pf.status === "active" ? "selected" : ""}>Nur aktiv (offen / in Arbeit)</option>
          <option value="resolved" ${pf.status === "resolved" ? "selected" : ""}>Nur behoben</option>
          <option value="accepted" ${pf.status === "accepted" ? "selected" : ""}>Nur akzeptiert</option>
        </select>
      </div>

      <div class="finding-list" id="proj-findings-list">
        ${filteredFindings.map((f) => renderFindingItem(f, proj, false, pf.density)).join("") || `<div class="empty-state">Keine Befunde für diesen Filter.</div>`}
      </div>
    </section>
  `;

  document.getElementById("btn-back-overview")?.addEventListener("click", () => navigate("overview"));
  document.getElementById("btn-prev-proj")?.addEventListener("click", () => prevProj && navigate("project", prevProj.id));
  document.getElementById("btn-next-proj")?.addEventListener("click", () => nextProj && navigate("project", nextProj.id));

  main.querySelectorAll("[data-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.projectFilter.tab = btn.dataset.tab;
      renderProjectDetail();
    });
  });
  main.querySelectorAll("[data-proj-density]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.projectFilter.density = btn.dataset.projDensity;
      renderProjectDetail();
    });
  });
  document.getElementById("proj-domain-filter")?.addEventListener("change", (e) => {
    state.projectFilter.domain = e.target.value;
    renderProjectDetail();
  });
  document.getElementById("proj-sev-filter")?.addEventListener("change", (e) => {
    state.projectFilter.severity = e.target.value;
    renderProjectDetail();
  });
  document.getElementById("proj-status-filter")?.addEventListener("change", (e) => {
    state.projectFilter.status = e.target.value;
    renderProjectDetail();
  });
  document.getElementById("proj-search")?.addEventListener("input", (e) => {
    state.projectFilter.search = e.target.value;
    renderProjectDetail();
    const el = document.getElementById("proj-search");
    if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
  });

  bindFindingInteractions(main);
}

function renderFindingsView() {
  const vm = state.vm;
  const gf = state.globalFilter;
  const main = document.getElementById("main-content");
  const qGlobal = gf.search.trim().toLowerCase();

  const filtered = vm.findings
    .filter((f) => {
      if (gf.group === "all") return true;
      return vm.projectMap.get(f.projectId)?.group === gf.group;
    })
    .filter((f) => gf.project === "all" || f.projectId === gf.project)
    .filter((f) => gf.domain === "all" || f._domain === gf.domain)
    .filter((f) => gf.packageId === "all" || f._packageId === gf.packageId)
    .filter((f) => gf.category === "all" || f.category === gf.category)
    .filter((f) => gf.severity === "all" || f.severity === gf.severity)
    .filter((f) => gf.effort === "all" || f.effort === gf.effort)
    .filter((f) => gf.source === "all" || f.source === gf.source)
    .filter((f) => {
      if (gf.status === "all") return true;
      if (gf.status === "active") return isActiveStatus(f._status);
      return f._status === gf.status;
    })
    .filter((f) => matchesSearch(f, qGlobal, vm))
    .sort(
      (a, b) =>
        (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9) ||
        (CATEGORY_ORDER[a.category] ?? 9) - (CATEGORY_ORDER[b.category] ?? 9) ||
        (EFFORT_ORDER[a.effort] ?? 9) - (EFFORT_ORDER[b.effort] ?? 9) ||
        a.id.localeCompare(b.id)
    );

  const groupOpts = (vm.meta?.groups || [])
    .map((g) => `<option value="${escapeHtml(g.id)}" ${gf.group === g.id ? "selected" : ""}>${escapeHtml(g.label)}</option>`)
    .join("");
  const projOpts = [...vm.projects]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((p) => `<option value="${escapeHtml(p.id)}" ${gf.project === p.id ? "selected" : ""}>${escapeHtml(p.name)}</option>`)
    .join("");
  const domainOpts = vm.portfolio.domains
    .map((d) => `<option value="${escapeHtml(d.id)}" ${gf.domain === d.id ? "selected" : ""}>${escapeHtml(d.label)}</option>`)
    .join("");
  const pkgOpts = vm.portfolio.workPackages
    .map((wp) => `<option value="${escapeHtml(wp.id)}" ${gf.packageId === wp.id ? "selected" : ""}>${escapeHtml(wp.shortLabel)}</option>`)
    .join("");

  let contentHtml = "";
  if (filtered.length === 0) {
    contentHtml = `<section class="sheet"><div class="empty-state">Keine Befunde entsprechen der aktuellen Filterauswahl.</div></section>`;
  } else if (gf.groupBy === "flat") {
    contentHtml = `<section class="sheet"><div class="finding-list">${filtered.map((f) => renderFindingItem(f, vm.projectMap.get(f.projectId), true, gf.density)).join("")}</div></section>`;
  } else {
    const groupedMap = new Map();
    for (const f of filtered) {
      const key = gf.groupBy === "package" ? f._packageId : gf.groupBy === "domain" ? f._domain : f.projectId;
      if (!groupedMap.has(key)) groupedMap.set(key, []);
      groupedMap.get(key).push(f);
    }
    const keys = [...groupedMap.keys()].sort((a, b) => {
      if (gf.groupBy === "package") {
        return (vm.workPackageMap.get(a)?.order ?? 99) - (vm.workPackageMap.get(b)?.order ?? 99);
      }
      if (gf.groupBy === "domain") {
        return (vm.domainMap.get(a)?.order ?? 99) - (vm.domainMap.get(b)?.order ?? 99);
      }
      const nA = vm.projectMap.get(a)?.name || a;
      const nB = vm.projectMap.get(b)?.name || b;
      return nA.localeCompare(nB);
    });

    contentHtml = `<div class="accordion-stack">${keys.map((key, idx) => {
      const items = groupedMap.get(key);
      const critCnt = items.filter((x) => isActiveStatus(x._status) && x.severity === "critical").length;
      const highCnt = items.filter((x) => isActiveStatus(x._status) && x.severity === "high").length;
      let title = key;
      let prefixBadge = "";
      let prioCls = "";
      if (gf.groupBy === "package") {
        const wp = vm.workPackageMap.get(key);
        if (wp) { title = wp.label; prefixBadge = priorityBadge(wp.priority); prioCls = `prio-${wp.priority}`; }
      } else if (gf.groupBy === "domain") {
        const dom = vm.domainMap.get(key);
        if (dom) title = dom.label;
      } else {
        const pr = vm.projectMap.get(key);
        if (pr) title = pr.name;
      }
      const isOpen = idx === 0 || keys.length <= 2 || Boolean(qGlobal);
      return `
        <details class="pkg-accordion ${prioCls}" ${isOpen ? "open" : ""}>
          <summary>
            <div class="pkg-summary-main">
              ${prefixBadge}
              <span class="pkg-summary-title">${escapeHtml(title)}</span>
            </div>
            <div class="pkg-summary-meta">
              ${critCnt > 0 ? `<span class="badge badge-critical">${critCnt} krit.</span>` : ""}
              ${highCnt > 0 ? `<span class="badge badge-high">${highCnt} hoch</span>` : ""}
              <span class="badge badge-neutral">${items.length} Befunde</span>
            </div>
          </summary>
          <div class="finding-list">
            ${items.map((f) => renderFindingItem(f, vm.projectMap.get(f.projectId), gf.groupBy !== "project", gf.density)).join("")}
          </div>
        </details>
      `;
    }).join("")}</div>`;
  }

  main.innerHTML = `
    <div class="page-header">
      <div>
        <h1>Alle Befunde (${filtered.length})</h1>
        <p class="page-subtitle">Projektübergreifende Arbeitsliste — filterbar nach Themen-Kategorie, Teilpaket, Projekt und Schweregrad.</p>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
        ${gf.groupBy !== "flat" ? `<button type="button" class="btn btn-ghost btn-sm" data-toggle-all aria-expanded="false"><span class="label-expand">Alle aufklappen</span><span class="label-collapse">Alle zuklappen</span></button>` : ""}
        ${renderDensityToggle(gf.density, "gf")}
        <button id="btn-reset-global-filters" type="button" class="btn btn-ghost btn-sm">Filter zurücksetzen</button>
      </div>
    </div>

    <section class="sheet">
      <div class="filter-bar">
        <input id="gf-search" type="search" placeholder="Suche nach Projekt, Titel, Datei, Kategorie, Tag, ID…" value="${escapeHtml(gf.search)}" />
        <select id="gf-groupBy" aria-label="Gruppierung">
          <option value="flat" ${gf.groupBy === "flat" ? "selected" : ""}>Flache Liste</option>
          <option value="package" ${gf.groupBy === "package" ? "selected" : ""}>Nach Teilpaket</option>
          <option value="domain" ${gf.groupBy === "domain" ? "selected" : ""}>Nach Themen-Kategorie</option>
          <option value="project" ${gf.groupBy === "project" ? "selected" : ""}>Nach Projekt</option>
        </select>
        <select id="gf-packageId" aria-label="Teilpaket">
          <option value="all">Alle Teilpakete</option>
          ${pkgOpts}
        </select>
        <select id="gf-domain" aria-label="Themen-Kategorie">
          <option value="all">Alle Themen-Kategorien</option>
          ${domainOpts}
        </select>
        <select id="gf-group" aria-label="Gruppe">
          <option value="all">Alle Projektgruppen</option>
          ${groupOpts}
        </select>
        <select id="gf-project" aria-label="Projekt">
          <option value="all">Alle Projekte</option>
          ${projOpts}
        </select>
        <select id="gf-category" aria-label="Befundart">
          <option value="all" ${gf.category === "all" ? "selected" : ""}>Alle Befundarten</option>
          ${Object.entries(CAT_PLURALS).map(([k, v]) => `<option value="${k}" ${gf.category === k ? "selected" : ""}>${v}</option>`).join("")}
        </select>
        <select id="gf-severity" aria-label="Schweregrad">
          <option value="all" ${gf.severity === "all" ? "selected" : ""}>Alle Schweregrade</option>
          ${Object.entries(SEV_LABELS).map(([k, v]) => `<option value="${k}" ${gf.severity === k ? "selected" : ""}>${v}</option>`).join("")}
        </select>
        <select id="gf-effort" aria-label="Aufwand">
          <option value="all" ${gf.effort === "all" ? "selected" : ""}>Aufwand S/M/L</option>
          <option value="S" ${gf.effort === "S" ? "selected" : ""}>S (klein)</option>
          <option value="M" ${gf.effort === "M" ? "selected" : ""}>M (mittel)</option>
          <option value="L" ${gf.effort === "L" ? "selected" : ""}>L (groß)</option>
        </select>
        <select id="gf-status" aria-label="Status">
          <option value="active" ${gf.status === "active" ? "selected" : ""}>Aktiv (offen / in Arbeit)</option>
          <option value="all" ${gf.status === "all" ? "selected" : ""}>Alle Status</option>
          <option value="resolved" ${gf.status === "resolved" ? "selected" : ""}>Behoben</option>
          <option value="accepted" ${gf.status === "accepted" ? "selected" : ""}>Akzeptiert</option>
        </select>
        <select id="gf-source" aria-label="Quelle">
          <option value="all" ${gf.source === "all" ? "selected" : ""}>Alle Quellen</option>
          <option value="deep-audit" ${gf.source === "deep-audit" ? "selected" : ""}>Tiefen-Audit</option>
          <option value="auto-scan" ${gf.source === "auto-scan" ? "selected" : ""}>Auto-Scan</option>
        </select>
      </div>
    </section>

    ${contentHtml}
  `;

  document.getElementById("btn-reset-global-filters")?.addEventListener("click", () => {
    state.globalFilter = { group: "all", project: "all", domain: "all", packageId: "all", category: "all", severity: "all", effort: "all", status: "active", source: "all", groupBy: "flat", density: state.globalFilter.density, search: "" };
    renderFindingsView();
  });
  main.querySelectorAll("[data-gf-density]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.globalFilter.density = btn.dataset.gfDensity;
      renderFindingsView();
    });
  });
  ["groupBy", "packageId", "domain", "group", "project", "category", "severity", "effort", "status", "source"].forEach((k) => {
    document.getElementById(`gf-${k}`)?.addEventListener("change", (e) => {
      state.globalFilter[k] = e.target.value;
      renderFindingsView();
    });
  });
  document.getElementById("gf-search")?.addEventListener("input", (e) => {
    state.globalFilter.search = e.target.value;
    renderFindingsView();
    const el = document.getElementById("gf-search");
    if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
  });

  bindAccordionToggleAll(main);
  bindFindingInteractions(main);
}

function renderPrioritiesView() {
  const vm = state.vm;
  const p = vm.portfolio;
  const pf = state.prioritiesFilter;
  const main = document.getElementById("main-content");
  const q = pf.search.trim().toLowerCase();
  const hasNarrowFilter = Boolean(q) || pf.packageId !== "all" || pf.domain !== "all" || pf.project !== "all" || pf.severity !== "all" || pf.category !== "all" || pf.status !== "active";

  const baseMatches = (f) => {
    if (pf.packageId !== "all" && f._packageId !== pf.packageId) return false;
    if (pf.domain !== "all" && f._domain !== pf.domain) return false;
    if (pf.project !== "all" && f.projectId !== pf.project) return false;
    if (pf.severity !== "all" && f.severity !== pf.severity) return false;
    if (pf.category !== "all" && f.category !== pf.category) return false;
    if (pf.status === "active" && !isActiveStatus(f._status)) return false;
    if (pf.status !== "all" && pf.status !== "active" && f._status !== pf.status) return false;
    return matchesSearch(f, q, vm);
  };

  const roadmapHtml = p.workPackages
    .map((wp) => {
      const selected = pf.mode === "packages" && pf.packageId === wp.id;
      const doneCls = wp.active === 0 ? "is-done" : "";
      return `
        <button type="button" class="pkg-mini-card prio-${escapeHtml(wp.priority)} ${selected ? "is-selected" : ""} ${doneCls}" data-select-pkg="${escapeHtml(wp.id)}">
          <div class="pkg-mini-top">
            <span style="display:inline-flex;align-items:center;gap:6px">
              ${priorityBadge(wp.priority)}
              <span class="mono micro muted">${escapeHtml(wp.id)}</span>
            </span>
            <span class="micro muted">${escapeHtml(wp.urgency)}</span>
          </div>
          <div class="pkg-mini-title">${escapeHtml(wp.label.replace(/^Paket \d+:\s*/, ""))}</div>
          <div class="pkg-progress-bar" aria-label="${wp.progressPct}% erledigt"><span style="width:${wp.progressPct}%"></span></div>
          <div class="pkg-mini-stats tabular">
            <span>${wp.critical > 0 ? `<strong class="tone-critical">${wp.critical} krit.</strong> · ` : ""}${wp.high > 0 ? `${wp.high} hoch · ` : ""}${wp.active} offen</span>
            <span class="mono">${wp.resolved}/${wp.total}</span>
          </div>
        </button>
      `;
    })
    .join("");

  const domainPillsHtml = [
    `<button type="button" class="domain-pill ${pf.domain === "all" ? "active" : ""}" data-select-domain="all">Alle Kategorien <span class="pill-count">${p.active}</span></button>`,
    ...p.domains.map(
      (d) => `<button type="button" class="domain-pill ${pf.domain === d.id ? "active" : ""}" data-select-domain="${escapeHtml(d.id)}">${escapeHtml(d.shortLabel)} <span class="pill-count">${d.active}</span></button>`
    ),
  ].join("");

  const projOpts = [...vm.projects]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((pr) => `<option value="${escapeHtml(pr.id)}" ${pf.project === pr.id ? "selected" : ""}>${escapeHtml(pr.name)}</option>`)
    .join("");

  let bodyHtml = "";
  let totalVisible = 0;

  if (pf.mode === "packages") {
    const sections = [];
    let firstOpened = false;
    for (const wp of p.workPackages) {
      const items = wp.findings.filter(baseMatches);
      if (items.length === 0) continue;
      totalVisible += items.length;
      const shouldOpen = hasNarrowFilter || !firstOpened;
      if (shouldOpen) firstOpened = true;
      const critCnt = items.filter((x) => isActiveStatus(x._status) && x.severity === "critical").length;
      const highCnt = items.filter((x) => isActiveStatus(x._status) && x.severity === "high").length;
      const projChips = [...new Set(items.map((x) => x.projectId))]
        .sort((a, b) => (vm.projectMap.get(a)?.name || a).localeCompare(vm.projectMap.get(b)?.name || b))
        .map((pid) => {
          const pr = vm.projectMap.get(pid);
          return `<button type="button" class="badge badge-neutral" style="cursor:pointer" data-proj-jump="${escapeHtml(pid)}">${escapeHtml(pr ? pr.name : pid)}</button>`;
        })
        .join("");

      sections.push(`
        <details class="pkg-accordion prio-${escapeHtml(wp.priority)}" ${shouldOpen ? "open" : ""}>
          <summary>
            <div class="pkg-summary-main">
              ${priorityBadge(wp.priority)}
              <span class="mono micro muted">${escapeHtml(wp.id)}</span>
              <span class="pkg-summary-title">${escapeHtml(wp.label)}</span>
              <span class="badge badge-neutral">${escapeHtml(wp.urgency)}</span>
            </div>
            <div class="pkg-summary-meta">
              ${critCnt > 0 ? `<span class="badge badge-critical">${critCnt} krit.</span>` : ""}
              ${highCnt > 0 ? `<span class="badge badge-high">${highCnt} hoch</span>` : ""}
              <span class="badge badge-neutral">${items.length} Treffer</span>
              <span class="pkg-summary-progress">
                <span class="pkg-progress-bar"><span style="width:${wp.progressPct}%"></span></span>
                <span class="mono micro muted tabular">${wp.resolved}/${wp.total}</span>
              </span>
            </div>
          </summary>
          <div class="pkg-accordion-goal">
            <span><strong>Ziel:</strong> ${escapeHtml(wp.goal)}</span>
            <div class="pkg-project-chips">${projChips}</div>
          </div>
          <div class="finding-list">
            ${items.map((f) => renderFindingItem(f, vm.projectMap.get(f.projectId), true, pf.density)).join("")}
          </div>
        </details>
      `);
    }
    bodyHtml = sections.length
      ? `<div class="accordion-stack">${sections.join("")}</div>`
      : `<section class="sheet"><div class="empty-state">Keine Befunde entsprechen der aktuellen Filterauswahl.</div></section>`;
  } else if (pf.mode === "domains") {
    const sortedDomains = [...p.domains].sort((a, b) => b.criticalHigh - a.criticalHigh || b.active - a.active || a.order - b.order);
    const sections = [];
    let firstOpened = false;
    for (const dom of sortedDomains) {
      const items = dom.findings.filter(baseMatches);
      if (items.length === 0) continue;
      totalVisible += items.length;
      const shouldOpen = hasNarrowFilter || !firstOpened;
      if (shouldOpen) firstOpened = true;
      const critCnt = items.filter((x) => isActiveStatus(x._status) && x.severity === "critical").length;
      const highCnt = items.filter((x) => isActiveStatus(x._status) && x.severity === "high").length;
      const projChips = [...new Set(items.map((x) => x.projectId))]
        .sort((a, b) => (vm.projectMap.get(a)?.name || a).localeCompare(vm.projectMap.get(b)?.name || b))
        .map((pid) => {
          const pr = vm.projectMap.get(pid);
          return `<button type="button" class="badge badge-neutral" style="cursor:pointer" data-proj-jump="${escapeHtml(pid)}">${escapeHtml(pr ? pr.name : pid)}</button>`;
        })
        .join("");

      sections.push(`
        <details class="pkg-accordion ${critCnt > 0 ? "prio-P0" : highCnt > 0 ? "prio-P1" : "prio-P2"}" ${shouldOpen ? "open" : ""}>
          <summary>
            <div class="pkg-summary-main">
              <span class="pkg-summary-title">${escapeHtml(dom.label)}</span>
            </div>
            <div class="pkg-summary-meta">
              ${critCnt > 0 ? `<span class="badge badge-critical">${critCnt} krit.</span>` : ""}
              ${highCnt > 0 ? `<span class="badge badge-high">${highCnt} hoch</span>` : ""}
              <span class="badge badge-neutral">${items.length} Treffer</span>
            </div>
          </summary>
          <div class="pkg-accordion-goal">
            <span>${escapeHtml(dom.description)}</span>
            <div class="pkg-project-chips">${projChips}</div>
          </div>
          <div class="finding-list">
            ${items.map((f) => renderFindingItem(f, vm.projectMap.get(f.projectId), true, pf.density)).join("")}
          </div>
        </details>
      `);
    }
    bodyHtml = sections.length
      ? `<div class="accordion-stack">${sections.join("")}</div>`
      : `<section class="sheet"><div class="empty-state">Keine Befunde entsprechen der aktuellen Filterauswahl.</div></section>`;
  } else {
    const items = p.quickWins.filter(baseMatches);
    totalVisible = items.length;
    bodyHtml = `
      <section class="sheet">
        <div class="sheet-head">
          <h2>Quick Wins — kleiner Aufwand (S), hoher Impact</h2>
          <span class="badge badge-ok">${items.length} Hebel</span>
        </div>
        <div class="finding-list">
          ${items.map((f) => renderFindingItem(f, vm.projectMap.get(f.projectId), true, pf.density)).join("") || `<div class="empty-state">Keine passenden Quick Wins gefunden.</div>`}
        </div>
      </section>
    `;
  }

  main.innerHTML = `
    <div class="page-header">
      <div>
        <h1>Maßnahmenplan (${totalVisible})</h1>
        <p class="page-subtitle">Kritische &amp; offene Befunde aufgeteilt in ${p.workPackages.length} priorisierte Teilpakete (P0 → P3) und ${p.domains.length} Themen-Kategorien. Neue Auto-Scan-Befunde werden automatisch einsortiert.</p>
      </div>
      <button id="btn-reset-prio-filters" type="button" class="btn btn-ghost btn-sm">Filter zurücksetzen</button>
    </div>

    <section class="pkg-roadmap-grid" aria-label="Teilpakete-Überblick">
      ${roadmapHtml}
    </section>

    <div class="domain-pills" role="group" aria-label="Themen-Kategorien">
      ${domainPillsHtml}
    </div>

    <section class="sheet">
      <div class="view-mode-bar">
        <div class="tabs" role="tablist" style="border-bottom:none;padding:0">
          <button type="button" class="tab-btn ${pf.mode === "packages" ? "active" : ""}" data-prio-mode="packages">Teilpakete (Dringlichkeit) <span class="tab-count">${p.workPackages.length}</span></button>
          <button type="button" class="tab-btn ${pf.mode === "domains" ? "active" : ""}" data-prio-mode="domains">Themen-Kategorien <span class="tab-count">${p.domains.length}</span></button>
          <button type="button" class="tab-btn ${pf.mode === "quickwins" ? "active" : ""}" data-prio-mode="quickwins">Quick Wins (S) <span class="tab-count">${p.quickWins.length}</span></button>
        </div>
        <div class="view-mode-actions">
          ${pf.mode !== "quickwins" ? `<button type="button" class="btn btn-ghost btn-sm" data-toggle-all aria-expanded="false"><span class="label-expand">Alle aufklappen</span><span class="label-collapse">Alle zuklappen</span></button>` : ""}
          ${renderDensityToggle(pf.density, "prio")}
        </div>
      </div>
      <div class="filter-bar">
        <input id="pf-search" type="search" placeholder="Suche in Maßnahmen, Projekten, Dateien, Tags, IDs…" value="${escapeHtml(pf.search)}" />
        <select id="pf-project" aria-label="Projekt">
          <option value="all">Alle Projekte</option>
          ${projOpts}
        </select>
        <select id="pf-severity" aria-label="Schweregrad">
          <option value="all" ${pf.severity === "all" ? "selected" : ""}>Alle Schweregrade</option>
          ${Object.entries(SEV_LABELS).map(([k, v]) => `<option value="${k}" ${pf.severity === k ? "selected" : ""}>${v}</option>`).join("")}
        </select>
        <select id="pf-category" aria-label="Befundart">
          <option value="all" ${pf.category === "all" ? "selected" : ""}>Alle Befundarten</option>
          ${Object.entries(CAT_PLURALS).map(([k, v]) => `<option value="${k}" ${pf.category === k ? "selected" : ""}>${v}</option>`).join("")}
        </select>
        <select id="pf-status" aria-label="Status">
          <option value="active" ${pf.status === "active" ? "selected" : ""}>Aktiv (offen / in Arbeit)</option>
          <option value="all" ${pf.status === "all" ? "selected" : ""}>Alle Status</option>
          <option value="resolved" ${pf.status === "resolved" ? "selected" : ""}>Behoben</option>
          <option value="accepted" ${pf.status === "accepted" ? "selected" : ""}>Akzeptiert</option>
        </select>
      </div>
    </section>

    ${bodyHtml}
  `;

  main.querySelectorAll("[data-select-pkg]").forEach((card) => {
    card.addEventListener("click", () => {
      const pid = card.dataset.selectPkg;
      state.prioritiesFilter.mode = "packages";
      state.prioritiesFilter.packageId = state.prioritiesFilter.packageId === pid ? "all" : pid;
      renderPrioritiesView();
    });
  });
  main.querySelectorAll("[data-select-domain]").forEach((pill) => {
    pill.addEventListener("click", () => {
      state.prioritiesFilter.domain = pill.dataset.selectDomain;
      renderPrioritiesView();
    });
  });
  main.querySelectorAll("[data-prio-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.prioritiesFilter.mode = btn.dataset.prioMode;
      renderPrioritiesView();
    });
  });
  main.querySelectorAll("[data-prio-density]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.prioritiesFilter.density = btn.dataset.prioDensity;
      renderPrioritiesView();
    });
  });
  document.getElementById("btn-reset-prio-filters")?.addEventListener("click", () => {
    state.prioritiesFilter = { mode: state.prioritiesFilter.mode, packageId: "all", domain: "all", project: "all", severity: "all", category: "all", status: "active", density: state.prioritiesFilter.density, search: "" };
    renderPrioritiesView();
  });
  ["project", "severity", "category", "status"].forEach((k) => {
    document.getElementById(`pf-${k}`)?.addEventListener("change", (e) => {
      state.prioritiesFilter[k] = e.target.value;
      renderPrioritiesView();
    });
  });
  document.getElementById("pf-search")?.addEventListener("input", (e) => {
    state.prioritiesFilter.search = e.target.value;
    renderPrioritiesView();
    const el = document.getElementById("pf-search");
    if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
  });

  bindAccordionToggleAll(main);
  bindFindingInteractions(main);
}

function renderTodosView() {
  const vm = state.vm;
  const tf = state.todoFilter;
  const main = document.getElementById("main-content");

  const allTodos = vm.findings.filter((f) => f.category === "todo");
  const openCount = allTodos.filter((f) => f._status === "open").length;
  const inProgressCount = allTodos.filter((f) => f._status === "in_progress").length;
  const activeCount = openCount + inProgressCount;
  const resolvedCount = allTodos.filter((f) => f._status === "resolved").length;
  const quickWinCount = allTodos.filter((f) => isActiveStatus(f._status) && f.effort === "S").length;
  const activeProjectsCount = new Set(
    allTodos.filter((f) => isActiveStatus(f._status)).map((f) => f.projectId)
  ).size;

  const activeByProject = new Map();
  for (const f of allTodos) {
    if (isActiveStatus(f._status)) {
      activeByProject.set(f.projectId, (activeByProject.get(f.projectId) || 0) + 1);
    }
  }

  const todoProjectIds = new Set(allTodos.map((f) => f.projectId));
  const projOpts = [...todoProjectIds]
    .map((pid) => vm.projectMap.get(pid))
    .filter(Boolean)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(
      (p) =>
        `<option value="${escapeHtml(p.id)}" ${tf.project === p.id ? "selected" : ""}>${escapeHtml(p.name)} (${activeByProject.get(p.id) || 0} offen)</option>`
    )
    .join("");

  const filtered = allTodos
    .filter((f) => tf.project === "all" || f.projectId === tf.project)
    .filter((f) => tf.severity === "all" || f.severity === tf.severity)
    .filter((f) => tf.effort === "all" || f.effort === tf.effort)
    .filter((f) => {
      if (tf.status === "all") return true;
      if (tf.status === "active") return isActiveStatus(f._status);
      return f._status === tf.status;
    })
    .filter((f) => {
      if (!tf.search.trim()) return true;
      const q = tf.search.trim().toLowerCase();
      const pName = vm.projectMap.get(f.projectId)?.name || "";
      return (
        f.title.toLowerCase().includes(q) ||
        f.summary.toLowerCase().includes(q) ||
        (f.remediation || "").toLowerCase().includes(q) ||
        f.id.toLowerCase().includes(q) ||
        pName.toLowerCase().includes(q) ||
        (f.files || []).some((x) => x.toLowerCase().includes(q)) ||
        (f.tags || []).some((x) => x.toLowerCase().includes(q))
      );
    })
    .sort(
      (a, b) =>
        (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9) ||
        (EFFORT_ORDER[a.effort] ?? 9) - (EFFORT_ORDER[b.effort] ?? 9) ||
        a.id.localeCompare(b.id)
    );

  const emptyHtml = `
    <div class="empty-state">
      <div>Keine To-dos entsprechen der aktuellen Filterauswahl.</div>
      ${tf.status === "active" && allTodos.length > 0 ? `<button id="btn-show-all-todos" type="button" class="btn btn-ghost btn-sm" style="margin-top:10px">Alle ${allTodos.length} To-dos anzeigen</button>` : ""}
    </div>
  `;

  let flatContentHtml = "";
  let groupedSectionsHtml = "";

  if (tf.groupBy === "flat") {
    flatContentHtml = `<div class="finding-list">${filtered.map((f) => renderFindingCard(f, vm.projectMap.get(f.projectId), true)).join("") || emptyHtml}</div>`;
  } else if (filtered.length === 0) {
    groupedSectionsHtml = `<section class="sheet">${emptyHtml}</section>`;
  } else {
    const byProject = new Map();
    for (const f of filtered) {
      if (!byProject.has(f.projectId)) byProject.set(f.projectId, []);
      byProject.get(f.projectId).push(f);
    }
    const groups = [...byProject.entries()].sort(([pidA, itemsA], [pidB, itemsB]) => {
      const sevA = Math.min(...itemsA.map((f) => SEVERITY_ORDER[f.severity] ?? 9));
      const sevB = Math.min(...itemsB.map((f) => SEVERITY_ORDER[f.severity] ?? 9));
      const nameA = vm.projectMap.get(pidA)?.name || pidA;
      const nameB = vm.projectMap.get(pidB)?.name || pidB;
      return sevA - sevB || itemsB.length - itemsA.length || nameA.localeCompare(nameB);
    });

    groupedSectionsHtml = groups
      .map(([pid, items]) => {
        const proj = vm.projectMap.get(pid);
        const projName = proj ? proj.name : pid;
        const grpLabel = proj ? vm.groupMap.get(proj.group)?.label || proj.group : "";
        const tone = proj ? toneForScore(proj.scores.healthScore) : null;
        return `
          <section class="sheet">
            <div class="sheet-head">
              <div class="todo-group-title">
                ${proj ? `<button type="button" class="todo-group-link" data-open-project-todos="${escapeHtml(pid)}">${escapeHtml(projName)}</button>` : `<strong>${escapeHtml(projName)}</strong>`}
                ${grpLabel ? `<span class="muted small">${escapeHtml(grpLabel)}</span>` : ""}
                ${proj ? `<span class="proj-score-dot tone-${tone}-bg">${proj.scores.healthScore}</span>` : ""}
              </div>
              <div class="todo-group-actions">
                <span class="badge badge-neutral">${items.length} ${items.length === 1 ? "To-do" : "To-dos"}</span>
                ${proj ? `<button type="button" class="btn btn-ghost btn-sm" data-open-project-todos="${escapeHtml(pid)}">Im Projekt öffnen →</button>` : ""}
              </div>
            </div>
            <div class="finding-list">
              ${items.map((f) => renderFindingCard(f, proj, false)).join("")}
            </div>
          </section>
        `;
      })
      .join("");
  }

  main.innerHTML = `
    <div class="page-header">
      <div>
        <h1>To-dos (${filtered.length})</h1>
        <p class="page-subtitle">
          ${activeCount} aktive Aufgaben über ${activeProjectsCount} ${activeProjectsCount === 1 ? "Projekt" : "Projekte"} · ${resolvedCount} von ${allTodos.length} erledigt.
        </p>
      </div>
      <button id="btn-reset-todo-filters" type="button" class="btn btn-ghost btn-sm">Filter zurücksetzen</button>
    </div>

    <section class="grid-4" aria-label="To-do-Kennzahlen">
      <div class="sheet sheet-pad">
        <div class="kpi-label">Offen</div>
        <div class="kpi-value" style="margin:6px 0">${openCount}</div>
        <p class="small secondary">${activeProjectsCount} ${activeProjectsCount === 1 ? "Projekt" : "Projekte"} betroffen</p>
      </div>
      <div class="sheet sheet-pad">
        <div class="kpi-label">In Arbeit</div>
        <div class="kpi-value tone-good" style="margin:6px 0">${inProgressCount}</div>
        <p class="small secondary">${activeCount} aktiv gesamt</p>
      </div>
      <div class="sheet sheet-pad">
        <div class="kpi-label">Quick Wins (S)</div>
        <div class="kpi-value tone-healthy" style="margin:6px 0">${quickWinCount}</div>
        <p class="small secondary">Aktive To-dos mit kleinem Aufwand</p>
      </div>
      <div class="sheet sheet-pad">
        <div class="kpi-label">Erledigt</div>
        <div class="kpi-value tone-healthy" style="margin:6px 0">${resolvedCount}</div>
        <p class="small secondary">von ${allTodos.length} To-dos gesamt</p>
      </div>
    </section>

    <section class="sheet">
      <div class="filter-bar">
        <input id="tf-search" type="search" placeholder="Suche in To-dos nach Projekt, Titel, Datei, Tag, ID…" value="${escapeHtml(tf.search)}" />
        <select id="tf-status" aria-label="Status">
          <option value="active" ${tf.status === "active" ? "selected" : ""}>Aktiv (offen / in Arbeit)</option>
          <option value="open" ${tf.status === "open" ? "selected" : ""}>Nur offen</option>
          <option value="in_progress" ${tf.status === "in_progress" ? "selected" : ""}>In Arbeit</option>
          <option value="resolved" ${tf.status === "resolved" ? "selected" : ""}>Behoben</option>
          <option value="accepted" ${tf.status === "accepted" ? "selected" : ""}>Akzeptiert</option>
          <option value="all" ${tf.status === "all" ? "selected" : ""}>Alle Status</option>
        </select>
        <select id="tf-project" aria-label="Projekt">
          <option value="all" ${tf.project === "all" ? "selected" : ""}>Alle Projekte</option>
          ${projOpts}
        </select>
        <select id="tf-severity" aria-label="Schweregrad">
          <option value="all" ${tf.severity === "all" ? "selected" : ""}>Alle Schweregrade</option>
          ${Object.entries(SEV_LABELS).map(([k, v]) => `<option value="${k}" ${tf.severity === k ? "selected" : ""}>${v}</option>`).join("")}
        </select>
        <select id="tf-effort" aria-label="Aufwand">
          <option value="all" ${tf.effort === "all" ? "selected" : ""}>Aufwand S/M/L</option>
          <option value="S" ${tf.effort === "S" ? "selected" : ""}>S (klein)</option>
          <option value="M" ${tf.effort === "M" ? "selected" : ""}>M (mittel)</option>
          <option value="L" ${tf.effort === "L" ? "selected" : ""}>L (groß)</option>
        </select>
        <select id="tf-groupBy" aria-label="Ansicht">
          <option value="project" ${tf.groupBy === "project" ? "selected" : ""}>Nach Projekt gruppiert</option>
          <option value="flat" ${tf.groupBy === "flat" ? "selected" : ""}>Flache Liste (Priorität)</option>
        </select>
      </div>
      ${flatContentHtml}
    </section>

    ${groupedSectionsHtml}
  `;

  document.getElementById("btn-reset-todo-filters")?.addEventListener("click", () => {
    state.todoFilter = { project: "all", severity: "all", effort: "all", status: "active", groupBy: "project", search: "" };
    renderTodosView();
  });
  document.getElementById("btn-show-all-todos")?.addEventListener("click", () => {
    state.todoFilter.status = "all";
    renderTodosView();
  });
  ["status", "project", "severity", "effort", "groupBy"].forEach((k) => {
    document.getElementById(`tf-${k}`)?.addEventListener("change", (e) => {
      state.todoFilter[k] = e.target.value;
      renderTodosView();
    });
  });
  document.getElementById("tf-search")?.addEventListener("input", (e) => {
    state.todoFilter.search = e.target.value;
    renderTodosView();
    const el = document.getElementById("tf-search");
    if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
  });
  main.querySelectorAll("[data-open-project-todos]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const pid = btn.dataset.openProjectTodos;
      if (pid && vm.projectMap.has(pid)) {
        navigate("project", pid);
        state.projectFilter.tab = "todo";
        renderProjectDetail();
      }
    });
  });

  bindFindingInteractions(main);
}

function renderShell() {
  renderSidebar();
  renderBreadcrumb();
  if (state.route.view === "overview") renderOverview();
  else if (state.route.view === "project") renderProjectDetail();
  else if (state.route.view === "findings") renderFindingsView();
  else if (state.route.view === "priorities") renderPrioritiesView();
  else if (state.route.view === "todos") renderTodosView();
  else renderOverview();
}

function generateMarkdownReport() {
  const vm = state.vm;
  if (!vm) return "";
  const p = vm.portfolio;
  const lines = [
    `# Project Radar — Audit-Report`,
    ``,
    `- Stand Audit: ${vm.auditDate}`,
    `- Portfolio Health: **${p.healthScore}/100 (Note ${p.grade})** (Sicherheit ${p.securityScore}, Stabilität ${p.riskScore}, Hygiene ${p.hygieneScore})`,
    `- Aktive Befunde: **${p.active}** (${p.bySeverity.critical} kritisch, ${p.bySeverity.high} hoch, ${p.bySeverity.medium} mittel, ${p.bySeverity.low} niedrig)`,
    `- CI grün: ${p.ciCoverage.green}/${p.ciCoverage.total} · Dependabot an: ${p.dependabotCoverage.enabled}/${p.dependabotCoverage.total}`,
    ``,
    `## Projekt-Übersicht`,
    ``,
    `| Projekt | Health | Sicherheit | Risiken | To-dos | CI |`,
    `| :--- | :---: | :---: | :---: | :---: | :---: |`,
  ];
  for (const proj of vm.projects) {
    lines.push(
      `| ${proj.name} | ${proj.scores.healthScore} (${proj.scores.grade}) | ${proj.counts.byCategory.security} | ${proj.counts.byCategory.risk} | ${proj.counts.byCategory.todo} | ${proj.github?.latestCiConclusion || "none"} |`
    );
  }
  lines.push(``, `## Teilpakete (nach Dringlichkeit)`, ``);
  lines.push(`| Paket | Priorität | Dringlichkeit | Aktiv | Krit./Hoch | Fortschritt |`);
  lines.push(`| :--- | :---: | :--- | :---: | :---: | :---: |`);
  for (const wp of p.workPackages) {
    lines.push(
      `| ${wp.id}: ${wp.label} | ${wp.priority} | ${wp.urgency} | ${wp.active} | ${wp.critical}/${wp.high} | ${wp.resolved}/${wp.total} (${wp.progressPct}%) |`
    );
  }
  lines.push(``, `## Themen-Kategorien`, ``);
  lines.push(`| Kategorie | Aktiv | Kritisch | Hoch | Erledigt |`);
  lines.push(`| :--- | :---: | :---: | :---: | :---: |`);
  for (const d of p.domains) {
    lines.push(`| ${d.label} | ${d.active} | ${d.critical} | ${d.high} | ${d.resolved} |`);
  }
  lines.push(``, `## Top-Prioritäten`, ``);
  for (const f of p.topPriorities.slice(0, 20)) {
    const projName = vm.projectMap.get(f.projectId)?.name || f.projectId;
    lines.push(`- **[${f.severity.toUpperCase()} · ${f._packageId}] ${projName} (${f.id}) — ${f.title}**  \n  Fix: ${f.remediation}`);
  }
  return lines.join("\n") + "\n";
}

function downloadFile(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function enrichAllLiveMetrics() {
  if (state.sourceMode !== "github" || !state.token || !state.rawData?.projects) return;
  const owner = state.rawData.meta?.owner || state.sourceMeta?.owner;
  if (!owner) return;
  const btn = document.getElementById("btn-refresh-live");
  if (btn) { btn.disabled = true; btn.textContent = "Prüfe Live-Daten…"; }
  let okCount = 0;
  await Promise.allSettled(
    state.rawData.projects.map(async (proj) => {
      const m = await fetchLiveRepoMetrics({ token: state.token, owner, repo: proj.repo || proj.name });
      if (m.available) {
        state.liveByProjectId[proj.id] = m;
        okCount += 1;
      }
    })
  );
  if (btn) { btn.disabled = false; btn.textContent = "Live-Daten prüfen"; }
  recomputeAndRender();
  showToast(okCount > 0 ? `Live-GitHub-Daten für ${okCount} Repos aktualisiert.` : "Live-Anreicherung nicht verfügbar (Token-Scope ggf. nur Daten-Repo).");
}

async function connectWithGitHub({ repoStr, branch, path, token, rememberToken, liveEnrich }) {
  const errBox = document.getElementById("connect-error");
  errBox.hidden = true;
  const parsed = parseRepoString(repoStr);
  if (!parsed) {
    errBox.textContent = "Bitte Repository im Format owner/repo eingeben.";
    errBox.hidden = false;
    return;
  }
  if (!token.trim()) {
    errBox.textContent = "Bitte einen GitHub Fine-Grained Token (Read-Only) eingeben.";
    errBox.hidden = false;
    return;
  }

  const submitBtn = document.getElementById("btn-connect-submit");
  submitBtn.disabled = true;
  submitBtn.textContent = "Lade Audit-Daten…";

  try {
    const { data, sha } = await fetchDataFile({
      token: token.trim(),
      owner: parsed.owner,
      repo: parsed.repo,
      branch: branch.trim() || "main",
      path: path.trim() || "tracker/data/radar-data.json",
    });

    state.rawData = data;
    state.token = token.trim();
    state.rememberToken = rememberToken;
    state.liveEnrichEnabled = liveEnrich;
    state.sourceMode = "github";
    state.sourceMeta = { owner: parsed.owner, repo: parsed.repo, branch: branch.trim() || "main", path: path.trim() || "tracker/data/radar-data.json", sha };
    state.liveByProjectId = {};

    saveJson(STORAGE_KEYS.config, { repo: `${parsed.owner}/${parsed.repo}`, branch: state.sourceMeta.branch, path: state.sourceMeta.path, rememberToken, liveEnrich });
    if (rememberToken) {
      localStorage.setItem(STORAGE_KEYS.token, state.token);
      sessionStorage.removeItem(STORAGE_KEYS.token);
    } else {
      sessionStorage.setItem(STORAGE_KEYS.token, state.token);
      localStorage.removeItem(STORAGE_KEYS.token);
    }

    updateHashRoute(state.route.view, state.route.projectId);
    openDashboard();
    showToast(`${data.projects?.length || 0} Projekte aus GitHub geladen.`);
    if (liveEnrich) enrichAllLiveMetrics();
  } catch (exc) {
    errBox.textContent = `Fehler beim Laden: ${exc.message}`;
    errBox.hidden = false;
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = "Daten laden & Dashboard öffnen";
  }
}

async function loadDemoMode() {
  try {
    const res = await fetch("demo-data.json", { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    state.rawData = data;
    state.sourceMode = "demo";
    state.sourceMeta = { fileName: "demo-data.json" };
    state.liveByProjectId = {};
    state.route = { view: "overview", projectId: null };
    openDashboard();
    showToast("Demo-Modus aktiv (fiktive Daten).");
  } catch (exc) {
    const errBox = document.getElementById("connect-error");
    errBox.textContent = `Demo-Daten konnten nicht geladen werden: ${exc.message}`;
    errBox.hidden = false;
  }
}

function loadLocalJsonFile(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const data = JSON.parse(String(reader.result || ""));
      if (!Array.isArray(data.projects) || !Array.isArray(data.findings)) {
        throw new Error("Erwartet radar-data.json mit 'projects' und 'findings'.");
      }
      state.rawData = data;
      state.sourceMode = "local";
      state.sourceMeta = { fileName: file.name };
      state.liveByProjectId = {};
      state.route = { view: "overview", projectId: null };
      openDashboard();
      showToast(`${file.name} geladen (${data.projects.length} Projekte).`);
    } catch (exc) {
      const errBox = document.getElementById("connect-error");
      errBox.textContent = `Ungültige JSON-Datei: ${exc.message}`;
      errBox.hidden = false;
    }
  };
  reader.readAsText(file, "utf-8");
}

function openSourceDialog() {
  const dlg = document.getElementById("source-dialog");
  const body = document.getElementById("source-dialog-body");
  const overrideCount = Object.keys(state.statusOverrides).length;
  const noteCount = Object.keys(state.notes).length;
  const bookmarkUrl = state.sourceMode === "github"
    ? `${window.location.origin}${window.location.pathname}#repo=${state.sourceMeta.owner}/${state.sourceMeta.repo}&branch=${state.sourceMeta.branch}&path=${state.sourceMeta.path}`
    : window.location.href;

  body.innerHTML = `
    <div>
      <strong>Aktive Quelle:</strong>
      <span class="secondary">${state.sourceMode === "github" ? escapeHtml(`${state.sourceMeta.owner}/${state.sourceMeta.repo} (${state.sourceMeta.path})`) : escapeHtml(state.sourceMode === "demo" ? "Demo-Modus (demo-data.json)" : `Lokale Datei (${state.sourceMeta?.fileName})`)}</span>
    </div>
    <div>
      <strong>Lokale Änderungen im Browser:</strong>
      <span class="secondary">${overrideCount} Status-Änderungen · ${noteCount} Notizen</span>
    </div>
    ${state.sourceMode === "github" ? `
      <div>
        <strong>Lesezeichen-URL (ohne Token):</strong>
        <code style="display:block;margin-top:6px;word-break:break-all;padding:8px">${escapeHtml(bookmarkUrl)}</code>
      </div>
    ` : ""}
    <div style="display:flex;flex-wrap:wrap;gap:8px;padding-top:6px">
      <button id="dlg-copy-md" type="button" class="btn btn-primary btn-sm">Markdown-Report kopieren</button>
      <button id="dlg-clear-overrides" type="button" class="btn btn-ghost btn-sm">Lokale Status/Notizen löschen</button>
    </div>
  `;
  body.querySelector("#dlg-copy-md")?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(generateMarkdownReport());
      showToast("Markdown-Report in Zwischenablage kopiert.");
    } catch {
      downloadFile("project-radar-report.md", generateMarkdownReport(), "text/markdown;charset=utf-8");
    }
  });
  body.querySelector("#dlg-clear-overrides")?.addEventListener("click", () => {
    state.statusOverrides = {};
    state.notes = {};
    localStorage.removeItem(STORAGE_KEYS.overrides);
    localStorage.removeItem(STORAGE_KEYS.notes);
    dlg.close();
    recomputeAndRender();
    showToast("Lokale Status-Änderungen und Notizen zurückgesetzt.");
  });
  dlg.showModal();
}

function wireEvents() {
  const toggleTheme = () => {
    const cur = document.documentElement.getAttribute("data-theme");
    applyTheme(cur === "dark" ? "light" : "dark");
  };
  document.getElementById("connect-theme-toggle")?.addEventListener("click", toggleTheme);
  document.getElementById("dash-theme-toggle")?.addEventListener("click", toggleTheme);

  document.getElementById("connect-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    connectWithGitHub({
      repoStr: document.getElementById("input-repo").value,
      branch: document.getElementById("input-branch").value,
      path: document.getElementById("input-path").value,
      token: document.getElementById("input-token").value,
      rememberToken: document.getElementById("chk-remember-token").checked,
      liveEnrich: document.getElementById("chk-live-enrich").checked,
    });
  });

  document.getElementById("btn-demo-mode")?.addEventListener("click", loadDemoMode);
  document.getElementById("file-json-input")?.addEventListener("change", (e) => loadLocalJsonFile(e.target.files?.[0]));

  const dz = document.getElementById("connect-dropzone");
  if (dz) {
    dz.addEventListener("click", () => document.getElementById("file-json-input")?.click());
    dz.addEventListener("dragover", (e) => { e.preventDefault(); dz.classList.add("dragover"); });
    dz.addEventListener("dragleave", () => dz.classList.remove("dragover"));
    dz.addEventListener("drop", (e) => {
      e.preventDefault();
      dz.classList.remove("dragover");
      loadLocalJsonFile(e.dataTransfer?.files?.[0]);
    });
  }

  document.querySelectorAll(".nav-primary .nav-item").forEach((btn) => {
    btn.addEventListener("click", () => navigate(btn.dataset.view));
  });

  document.getElementById("btn-sidebar-open")?.addEventListener("click", () => {
    document.getElementById("sidebar").classList.add("open");
    document.getElementById("sidebar-backdrop").hidden = false;
  });
  document.getElementById("btn-sidebar-close")?.addEventListener("click", closeMobileSidebar);
  document.getElementById("sidebar-backdrop")?.addEventListener("click", closeMobileSidebar);

  document.getElementById("btn-refresh-live")?.addEventListener("click", enrichAllLiveMetrics);
  document.getElementById("btn-export-md")?.addEventListener("click", () => {
    downloadFile("project-radar-report.md", generateMarkdownReport(), "text/markdown;charset=utf-8");
    showToast("Markdown-Report heruntergeladen.");
  });
  document.getElementById("btn-export-json")?.addEventListener("click", () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      statusOverrides: state.statusOverrides,
      notes: state.notes,
    };
    downloadFile("project-radar-overrides.json", JSON.stringify(payload, null, 2) + "\n", "application/json;charset=utf-8");
    showToast("Status-Overrides als JSON exportiert.");
  });

  document.getElementById("btn-open-settings")?.addEventListener("click", openSourceDialog);
  document.getElementById("btn-close-dialog")?.addEventListener("click", () => document.getElementById("source-dialog").close());
  document.getElementById("btn-disconnect")?.addEventListener("click", () => {
    state.rawData = null;
    state.vm = null;
    state.token = "";
    state.liveByProjectId = {};
    sessionStorage.removeItem(STORAGE_KEYS.token);
    localStorage.removeItem(STORAGE_KEYS.token);
    document.getElementById("input-token").value = "";
    openConnectGate();
    showToast("Verbindung getrennt & Token aus Browser-Speicher entfernt.");
  });

  window.addEventListener("hashchange", () => {
    if (!state.rawData) return;
    const params = parseHashParams();
    const pid = params.get("project");
    const v = params.get("view");
    if (pid && state.vm?.projectMap.has(pid)) {
      state.route = { view: "project", projectId: pid };
      renderShell();
    } else if (v && ["overview", "findings", "priorities", "todos"].includes(v)) {
      state.route = { view: v, projectId: null };
      renderShell();
    }
  });
}

function bootstrap() {
  initTheme();
  wireEvents();

  const params = parseHashParams();
  const savedCfg = loadJson(STORAGE_KEYS.config, {});
  const repoPrefill = params.get("repo") || savedCfg.repo || "";
  const branchPrefill = params.get("branch") || savedCfg.branch || "main";
  const pathPrefill = params.get("path") || savedCfg.path || "tracker/data/radar-data.json";
  const savedToken = localStorage.getItem(STORAGE_KEYS.token) || sessionStorage.getItem(STORAGE_KEYS.token) || "";

  document.getElementById("input-repo").value = repoPrefill;
  document.getElementById("input-branch").value = branchPrefill;
  document.getElementById("input-path").value = pathPrefill;
  document.getElementById("chk-remember-token").checked = Boolean(localStorage.getItem(STORAGE_KEYS.token) || savedCfg.rememberToken);
  document.getElementById("chk-live-enrich").checked = Boolean(savedCfg.liveEnrich);

  if (params.get("project")) {
    state.route = { view: "project", projectId: params.get("project") };
  } else if (["findings", "priorities", "todos"].includes(params.get("view"))) {
    state.route = { view: params.get("view"), projectId: null };
  }

  if (savedToken && repoPrefill) {
    document.getElementById("input-token").value = savedToken;
    connectWithGitHub({
      repoStr: repoPrefill,
      branch: branchPrefill,
      path: pathPrefill,
      token: savedToken,
      rememberToken: Boolean(localStorage.getItem(STORAGE_KEYS.token)),
      liveEnrich: Boolean(savedCfg.liveEnrich),
    });
  } else {
    openConnectGate();
  }
}

bootstrap();
