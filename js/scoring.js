/**
 * Deterministic scoring and rollup logic matching tracker/scan-projects.py.
 * Runs live in the browser when users toggle finding statuses or merge live GitHub metrics.
 */

export const DEFAULT_SCORING = {
  weights: { security: 0.45, risk: 0.35, hygiene: 0.2 },
  penalties: {
    security: { critical: 28, high: 16, medium: 7, low: 3 },
    risk: { critical: 24, high: 14, medium: 6, low: 2 },
  },
};

export const SEVERITY_ORDER = { critical: 0, high: 1, medium: 2, low: 3 };
export const CATEGORY_ORDER = { security: 0, risk: 1, todo: 2, recommendation: 3 };
export const EFFORT_ORDER = { S: 0, M: 1, L: 2 };

export function gradeForScore(score) {
  if (score >= 85) return { grade: "A", statusLevel: "healthy" };
  if (score >= 70) return { grade: "B", statusLevel: "good" };
  if (score >= 55) return { grade: "C", statusLevel: "watch" };
  if (score >= 40) return { grade: "D", statusLevel: "risk" };
  return { grade: "F", statusLevel: "critical" };
}

export function clampScore(val) {
  return Math.max(0, Math.min(100, Math.round(val)));
}

export function effectiveFindingStatus(finding, statusOverrides) {
  const override = statusOverrides && statusOverrides[finding.id];
  if (override && ["open", "in_progress", "resolved", "accepted"].includes(override)) {
    return override;
  }
  return finding.status || "open";
}

export function isActiveStatus(status) {
  return status === "open" || status === "in_progress";
}

export function scoreProject(findings, hygiene, githubLive, scoringCfg = DEFAULT_SCORING) {
  const penSec = scoringCfg?.penalties?.security || DEFAULT_SCORING.penalties.security;
  const penRsk = scoringCfg?.penalties?.risk || DEFAULT_SCORING.penalties.risk;
  const weights = scoringCfg?.weights || DEFAULT_SCORING.weights;

  let secPenalty = 0;
  let rskPenalty = 0;
  for (const f of findings) {
    if (!isActiveStatus(f._status || f.status)) continue;
    if (f.category === "security") secPenalty += penSec[f.severity] || 0;
    if (f.category === "risk") rskPenalty += penRsk[f.severity] || 0;
  }

  const securityScore = clampScore(100 - secPenalty);
  const riskScore = clampScore(100 - rskPenalty);

  let hygieneScore = 0;
  if (hygiene?.hasReadme) hygieneScore += 15;
  if (hygiene?.hasAgentsMd) hygieneScore += 15;
  if (hygiene?.hasGitignore) hygieneScore += 15;
  if (hygiene?.hasTests) hygieneScore += 20;
  if (hygiene?.hasWorkflows) {
    const ciConc = githubLive?.latestCiConclusion;
    if (ciConc === "success") hygieneScore += 20;
    else if (ciConc === "failure") hygieneScore += 5;
    else hygieneScore += 12;
  }
  if (hygiene?.hasLockfile) hygieneScore += 5;
  if (githubLive?.dependabotEnabled === "enabled") hygieneScore += 10;
  hygieneScore = clampScore(hygieneScore);

  const healthScore = clampScore(
    securityScore * weights.security + riskScore * weights.risk + hygieneScore * weights.hygiene
  );
  const { grade, statusLevel } = gradeForScore(healthScore);
  return { securityScore, riskScore, hygieneScore, healthScore, grade, statusLevel };
}

export function countFindings(findings) {
  const byCategory = { security: 0, risk: 0, todo: 0, recommendation: 0 };
  const bySeverity = { critical: 0, high: 0, medium: 0, low: 0 };
  let active = 0;
  let resolved = 0;
  let inProgress = 0;

  for (const f of findings) {
    const st = f._status || f.status;
    if (st === "resolved") resolved += 1;
    if (st === "in_progress") inProgress += 1;
    if (isActiveStatus(st)) {
      active += 1;
      byCategory[f.category] = (byCategory[f.category] || 0) + 1;
      bySeverity[f.severity] = (bySeverity[f.severity] || 0) + 1;
    }
  }

  return {
    total: findings.length,
    active,
    resolved,
    inProgress,
    byCategory,
    bySeverity,
    criticalHigh: bySeverity.critical + bySeverity.high,
  };
}

export function recomputeViewModel(rawData, statusOverrides = {}, liveByProjectId = {}) {
  const scoringCfg = rawData?.meta?.scoring || DEFAULT_SCORING;
  const groupsCfg = rawData?.meta?.groups || [];
  const findings = (rawData?.findings || []).map((f) => ({
    ...f,
    _status: effectiveFindingStatus(f, statusOverrides),
  }));

  const findingsByProject = new Map();
  for (const f of findings) {
    if (!findingsByProject.has(f.projectId)) findingsByProject.set(f.projectId, []);
    findingsByProject.get(f.projectId).push(f);
  }

  const projects = (rawData?.projects || []).map((p) => {
    const pf = findingsByProject.get(p.id) || [];
    const live = liveByProjectId[p.id];
    const github = { ...(p.github || {}) };
    if (live && live.available) {
      if (live.pushedAt) github.pushedAt = live.pushedAt;
      if (typeof live.openIssuesCount === "number") github.openIssuesCount = live.openIssuesCount;
      if (typeof live.openPrCount === "number") github.openPrCount = live.openPrCount;
      if (live.visibility) github.visibility = live.visibility;
      if (live.latestCiConclusion) github.latestCiConclusion = live.latestCiConclusion;
      if (live.latestCiName) github.latestCiName = live.latestCiName;
      if (live.latestCiAt) github.latestCiAt = live.latestCiAt;
      if (live.dependabotEnabled) github.dependabotEnabled = live.dependabotEnabled;
      if (typeof live.dependabotOpenCount === "number") github.dependabotOpenCount = live.dependabotOpenCount;
      github.liveRefreshed = true;
    }
    const scores = scoreProject(pf, p.hygiene || {}, github, scoringCfg);
    const counts = countFindings(pf);
    return {
      ...p,
      visibility: github.visibility || p.visibility,
      github,
      scores,
      counts,
      _findings: pf,
    };
  });

  const n = projects.length || 1;
  const healthScore = clampScore(projects.reduce((s, p) => s + p.scores.healthScore, 0) / n);
  const securityScore = clampScore(projects.reduce((s, p) => s + p.scores.securityScore, 0) / n);
  const riskScore = clampScore(projects.reduce((s, p) => s + p.scores.riskScore, 0) / n);
  const hygieneScore = clampScore(projects.reduce((s, p) => s + p.scores.hygieneScore, 0) / n);
  const { grade, statusLevel } = gradeForScore(healthScore);

  const portfolioCounts = countFindings(findings);
  const ciConfigured = projects.filter((p) => p.hygiene?.hasWorkflows).length;
  const ciGreen = projects.filter((p) => p.github?.latestCiConclusion === "success").length;
  const ciFailing = projects.filter((p) => p.github?.latestCiConclusion === "failure").length;
  const depEnabled = projects.filter((p) => p.github?.dependabotEnabled === "enabled").length;
  const depDisabled = projects.filter((p) => p.github?.dependabotEnabled === "disabled").length;

  const groups = groupsCfg
    .map((g) => {
      const gp = projects.filter((p) => p.group === g.id);
      if (!gp.length) return null;
      return {
        ...g,
        projectCount: gp.length,
        avgHealthScore: clampScore(gp.reduce((s, p) => s + p.scores.healthScore, 0) / gp.length),
        securityOpen: gp.reduce((s, p) => s + p.counts.byCategory.security, 0),
        riskOpen: gp.reduce((s, p) => s + p.counts.byCategory.risk, 0),
        criticalHigh: gp.reduce((s, p) => s + p.counts.criticalHigh, 0),
      };
    })
    .filter(Boolean);

  const active = findings.filter((f) => isActiveStatus(f._status));
  const topPriorities = active
    .filter((f) => (f.category === "security" || f.category === "risk") && (f.severity === "critical" || f.severity === "high"))
    .sort(
      (a, b) =>
        (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9) ||
        (CATEGORY_ORDER[a.category] ?? 9) - (CATEGORY_ORDER[b.category] ?? 9) ||
        (EFFORT_ORDER[a.effort] ?? 9) - (EFFORT_ORDER[b.effort] ?? 9) ||
        a.id.localeCompare(b.id)
    )
    .slice(0, 10);

  const quickWins = active
    .filter((f) => f.effort === "S" && f.impact === "high")
    .sort(
      (a, b) =>
        (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9) ||
        (CATEGORY_ORDER[a.category] ?? 9) - (CATEGORY_ORDER[b.category] ?? 9) ||
        a.id.localeCompare(b.id)
    )
    .slice(0, 12);

  const crossCuttingThemes = [
    {
      id: "dependabot",
      label: "Dependabot-Alerts deaktiviert",
      count: depDisabled,
      total: projects.length,
      severity: "medium",
      summary: "Repositories ohne aktive Dependabot Security Alerts erkennen verwundbare Pakete nicht automatisch.",
    },
    {
      id: "ci-missing",
      label: "Fehlende oder rote CI-Pipeline",
      count: projects.length - ciConfigured + ciFailing,
      total: projects.length,
      severity: "high",
      summary: "Automatisierte Build-, Test- und Hygiene-Gates fehlen oder schlagen fehl.",
    },
    {
      id: "privilege-boundary",
      label: "SYSTEM-/Rollback-Härtung & ACLs",
      count: active.filter((f) => (f.tags || []).some((t) => ["privilege-escalation", "rollback", "acl", "symlink"].includes(t))).length,
      total: null,
      severity: "critical",
      summary: "Privilegierte Tasks, Rollback-Checksummen und Allowlists konsequent gegen Manipulation absichern.",
    },
    {
      id: "privacy-hygiene",
      label: "Datenschutz, PII & Redaction",
      count: active.filter((f) => (f.tags || []).some((t) => ["privacy", "pii", "redaction", "history"].includes(t))).length,
      total: null,
      severity: "high",
      summary: "Git-Historie, Metadaten und Redaction-Skripte frei von IPs, E-Mails und Benutzerpfaden halten.",
    },
  ];

  const groupMap = new Map(groupsCfg.map((g) => [g.id, g]));
  const projectMap = new Map(projects.map((p) => [p.id, p]));

  return {
    meta: rawData.meta,
    auditDate: rawData.auditDate,
    generatedAt: rawData.generatedAt,
    projects,
    projectMap,
    groupMap,
    findings,
    portfolio: {
      healthScore,
      securityScore,
      riskScore,
      hygieneScore,
      grade,
      statusLevel,
      projectCount: projects.length,
      ...portfolioCounts,
      ciCoverage: { configured: ciConfigured, green: ciGreen, failing: ciFailing, total: projects.length },
      dependabotCoverage: { enabled: depEnabled, disabled: depDisabled, total: projects.length },
      groups,
      topPriorities,
      quickWins,
      crossCuttingThemes,
    },
  };
}
