/**
 * Deterministic scoring and rollup logic matching the backend scanner.
 * Runs live in the browser when users toggle finding statuses or merge live GitHub metrics.
 */

export const DEFAULT_SCORING = {
  weights: { security: 0.45, risk: 0.35, hygiene: 0.2 },
  penalties: {
    security: { critical: 28, high: 16, medium: 7, low: 3 },
    risk: { critical: 24, high: 14, medium: 6, low: 2 },
  },
};

export const DEFAULT_DOMAINS = [
  {
    id: "privilege-isolation",
    label: "Rechte, Systemgrenzen & Rollback",
    shortLabel: "Rechte & Rollback",
    description: "Privilegierte Prozesse, Dateirechte, Symlink-Schutz und Rollback-Integrität.",
  },
  {
    id: "network-auth",
    label: "Netzwerk, Auth & TLS",
    shortLabel: "Netzwerk & Auth",
    description: "Firewall-Exposition, DNS-Rebinding/CSRF, SSRF, Auth und TLS-Pinning.",
  },
  {
    id: "privacy-secrets",
    label: "Datenschutz, PII & Secrets",
    shortLabel: "Datenschutz & Secrets",
    description: "Schutz persönlicher Daten, Secrets, Git-Historie und Redaction-Grenzen.",
  },
  {
    id: "supply-chain-ci",
    label: "CI/CD, Tests & Supply-Chain",
    shortLabel: "CI & Supply-Chain",
    description: "Automatisierte Pipelines, Tests, Dependabot und Paket-/Update-Pinning.",
  },
  {
    id: "reliability-bugs",
    label: "Stabilität, Bugs & Korrektheit",
    shortLabel: "Stabilität & Bugs",
    description: "Regressionen, Concurrency-/State-Sicherheit und Korrektheit von Automatisierungen.",
  },
  {
    id: "ops-roadmap",
    label: "Hygiene, Doku & Roadmap",
    shortLabel: "Hygiene & Roadmap",
    description: "Aufräumarbeiten, Dokumentation, Verifikation und geplante Verbesserungen.",
  },
];

export const DEFAULT_WORK_PACKAGES = [
  {
    id: "WP-1",
    order: 1,
    priority: "P0",
    label: "Paket 1: Kritische Blocker & Systemgrenzen",
    shortLabel: "P0 · Kritische Blocker",
    urgency: "Sofort (Blocker)",
    goal: "Kritische Rechte- und Rollback-Lücken mit höchster Dringlichkeit zuerst schließen.",
  },
  {
    id: "WP-2",
    order: 2,
    priority: "P1",
    label: "Paket 2: Datenschutz, Secrets & Quick-Wins",
    shortLabel: "P1 · Datenschutz & Quick-Wins",
    urgency: "Akut (Quick-Wins)",
    goal: "PII-Risiken, Secret-Zugriffe und akute Fehler mit kleinem Aufwand abdichten.",
  },
  {
    id: "WP-3",
    order: 3,
    priority: "P1",
    label: "Paket 3: Netzwerk-, Auth- & TLS-Härtung",
    shortLabel: "P1 · Netzwerk, Auth & TLS",
    urgency: "Hoch (Angriffsfläche)",
    goal: "Exponierte Dienste, Authentifizierung und Transport-Sicherheit absichern.",
  },
  {
    id: "WP-4",
    order: 4,
    priority: "P2",
    label: "Paket 4: Härtung & Korrektheit",
    shortLabel: "P2 · Härtung & Korrektheit",
    urgency: "Vor produktivem Einsatz",
    goal: "Verbleibende Sicherheitsgrenzen und hohe Korrektheitsfehler vor produktiven Läufen beheben.",
  },
  {
    id: "WP-5",
    order: 5,
    priority: "P2",
    label: "Paket 5: CI/CD, Pinning & Dependabot",
    shortLabel: "P2 · CI, Pinning & Dependabot",
    urgency: "Dauerhafte Absicherung",
    goal: "Fehlende oder rote Pipelines reparieren, Abhängigkeiten pinnen und CVE-Warnungen aktivieren.",
  },
  {
    id: "WP-6",
    order: 6,
    priority: "P3",
    label: "Paket 6: Laufzeit-Stabilität, Wartung & Roadmap",
    shortLabel: "P3 · Stabilität & Roadmap",
    urgency: "Geplant / Backlog",
    goal: "Mittlere/niedrige Risiken stabilisieren, Schulden abbauen und geplante Features umsetzen.",
  },
];

const DOMAIN_TAG_RULES = [
  ["privilege-isolation", ["privilege-escalation", "system-task", "acl", "symlink", "path-traversal", "rollback", "sudo"]],
  ["network-auth", ["firewall", "network-exposure", "dns-rebinding", "csrf", "ssrf", "auth", "token-leak", "tls", "mitm", "pinning", "spoofing", "bonjour", "ssh", "aws-lambda", "dos", "rate-limiting", "tapjacking", "http", "csp"]],
  ["privacy-secrets", ["privacy", "pii", "secrets", "redaction", "history", "public-repo", "data-protection", "gitignore", "git-hooks", "secret-scanning", "llm-safety", "metadata", "logging", "storage", "backups", "least-privilege"]],
  ["supply-chain-ci", ["ci", "testing", "supply-chain", "dependencies", "dependabot", "integrity", "gradle", "automation", "upstream-drift", "size-gate"]],
  ["reliability-bugs", ["bug", "regression", "stability", "concurrency", "state-corruption", "watchdog", "excel", "data-integrity", "correctness", "accuracy", "schema-drift", "drift", "external-api", "waf", "fragility", "platform", "scraping", "docker", "performance", "oem", "memory", "race-condition", "wsl2"]],
];

export const SEVERITY_ORDER = { critical: 0, high: 1, medium: 2, low: 3 };
export const CATEGORY_ORDER = { security: 0, risk: 1, todo: 2, recommendation: 3 };
export const EFFORT_ORDER = { S: 0, M: 1, L: 2 };
export const PRIORITY_ORDER = { P0: 0, P1: 1, P2: 2, P3: 3 };

export function inferDomain(finding, validDomainIds = null) {
  if (finding?.domain && (!validDomainIds || validDomainIds.has(finding.domain))) {
    return finding.domain;
  }
  const autoRule = finding?.autoRule;
  let candidate = null;
  if (autoRule === "no-ci" || autoRule === "ci-failing" || autoRule === "dependabot-off") {
    candidate = "supply-chain-ci";
  } else if (autoRule === "code-todo") {
    candidate = "ops-roadmap";
  } else {
    const tags = new Set((finding?.tags || []).map((t) => String(t).toLowerCase()));
    for (const [domId, ruleTags] of DOMAIN_TAG_RULES) {
      if (ruleTags.some((t) => tags.has(t))) {
        candidate = domId;
        break;
      }
    }
    if (!candidate) {
      if (finding?.category === "todo") candidate = "ops-roadmap";
      else if (finding?.category === "security") candidate = "network-auth";
      else if (finding?.category === "risk") candidate = "reliability-bugs";
      else candidate = "ops-roadmap";
    }
  }
  if (!validDomainIds || validDomainIds.has(candidate)) return candidate;
  return [...validDomainIds][0] || "ops-roadmap";
}

export function inferPackageId(finding, domain, validPackageIds = null) {
  if (finding?.packageId && (!validPackageIds || validPackageIds.has(finding.packageId))) {
    return finding.packageId;
  }
  const sev = finding?.severity;
  const tags = new Set((finding?.tags || []).map((t) => String(t).toLowerCase()));
  let candidate = "WP-6";
  if (sev === "critical") candidate = "WP-1";
  else if (domain === "supply-chain-ci") candidate = "WP-5";
  else if (domain === "privacy-secrets" && (sev === "high" || sev === "medium")) candidate = "WP-2";
  else if (domain === "network-auth" && (sev === "high" || sev === "medium")) candidate = "WP-3";
  else if (domain === "privilege-isolation" && (sev === "high" || sev === "medium")) {
    candidate = tags.has("system-task") || tags.has("os-service") ? "WP-1" : "WP-4";
  } else if (domain === "reliability-bugs" && sev === "high") candidate = "WP-4";
  if (!validPackageIds || validPackageIds.has(candidate)) return candidate;
  return [...validPackageIds].slice(-1)[0] || "WP-6";
}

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

function sortFindingsByPriority(list) {
  return [...list].sort(
    (a, b) =>
      (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9) ||
      (CATEGORY_ORDER[a.category] ?? 9) - (CATEGORY_ORDER[b.category] ?? 9) ||
      (EFFORT_ORDER[a.effort] ?? 9) - (EFFORT_ORDER[b.effort] ?? 9) ||
      a.id.localeCompare(b.id)
  );
}

export function recomputeViewModel(rawData, statusOverrides = {}, liveByProjectId = {}) {
  const scoringCfg = rawData?.meta?.scoring || DEFAULT_SCORING;
  const groupsCfg = rawData?.meta?.groups || [];
  const domainsCfg = Array.isArray(rawData?.meta?.domains) && rawData.meta.domains.length > 0
    ? rawData.meta.domains
    : DEFAULT_DOMAINS;
  const workPackagesCfg = Array.isArray(rawData?.meta?.workPackages) && rawData.meta.workPackages.length > 0
    ? rawData.meta.workPackages
    : DEFAULT_WORK_PACKAGES;

  const validDomainIds = new Set(domainsCfg.map((d) => d.id));
  const validPackageIds = new Set(workPackagesCfg.map((p) => p.id));

  const findings = (rawData?.findings || []).map((f) => {
    const _domain = inferDomain(f, validDomainIds);
    const _packageId = inferPackageId(f, _domain, validPackageIds);
    return {
      ...f,
      _status: effectiveFindingStatus(f, statusOverrides),
      _domain,
      _packageId,
    };
  });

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

  const domains = domainsCfg.map((d, idx) => {
    const df = sortFindingsByPriority(findings.filter((f) => f._domain === d.id));
    const da = df.filter((f) => isActiveStatus(f._status));
    const resolved = df.filter((f) => f._status === "resolved").length;
    const critical = da.filter((f) => f.severity === "critical").length;
    const high = da.filter((f) => f.severity === "high").length;
    const byCategory = { security: 0, risk: 0, todo: 0, recommendation: 0 };
    for (const f of da) byCategory[f.category] = (byCategory[f.category] || 0) + 1;
    return {
      ...d,
      shortLabel: d.shortLabel || d.label,
      order: idx + 1,
      total: df.length,
      active: da.length,
      resolved,
      critical,
      high,
      criticalHigh: critical + high,
      byCategory,
      projectIds: [...new Set(da.map((f) => f.projectId))].sort(),
      findings: df,
    };
  });

  const workPackages = [...workPackagesCfg]
    .sort((a, b) => (a.order ?? 99) - (b.order ?? 99))
    .map((wp) => {
      const wf = sortFindingsByPriority(findings.filter((f) => f._packageId === wp.id));
      const wa = wf.filter((f) => isActiveStatus(f._status));
      const resolved = wf.filter((f) => f._status === "resolved").length;
      const inProgress = wf.filter((f) => f._status === "in_progress").length;
      const total = wf.length;
      const effortCounts = { S: 0, M: 0, L: 0 };
      for (const f of wa) {
        if (f.effort && f.effort in effortCounts) effortCounts[f.effort] += 1;
      }
      return {
        ...wp,
        shortLabel: wp.shortLabel || wp.label,
        total,
        active: wa.length,
        resolved,
        inProgress,
        progressPct: total > 0 ? Math.round((resolved * 100) / total) : 0,
        critical: wa.filter((f) => f.severity === "critical").length,
        high: wa.filter((f) => f.severity === "high").length,
        effortCounts,
        projectIds: [...new Set(wa.map((f) => f.projectId))].sort(),
        findings: wf,
      };
    });

  const active = findings.filter((f) => isActiveStatus(f._status));
  const topPriorities = sortFindingsByPriority(
    active.filter((f) => (f.category === "security" || f.category === "risk") && (f.severity === "critical" || f.severity === "high"))
  );

  const quickWins = active
    .filter((f) => f.effort === "S" && f.impact === "high")
    .sort(
      (a, b) =>
        (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9) ||
        (CATEGORY_ORDER[a.category] ?? 9) - (CATEGORY_ORDER[b.category] ?? 9) ||
        a.id.localeCompare(b.id)
    );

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
      label: "Rechte-, System- & Rollback-Härtung",
      count: active.filter((f) => (f.tags || []).some((t) => ["privilege-escalation", "rollback", "acl", "symlink"].includes(t))).length,
      total: null,
      severity: "critical",
      summary: "Privilegierte Prozesse, Rollback-Checksummen und Allowlists konsequent gegen Manipulation absichern.",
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
  const domainMap = new Map(domains.map((d) => [d.id, d]));
  const workPackageMap = new Map(workPackages.map((w) => [w.id, w]));

  return {
    meta: {
      ...(rawData.meta || {}),
      domains: domainsCfg,
      workPackages: workPackagesCfg,
    },
    auditDate: rawData.auditDate,
    generatedAt: rawData.generatedAt,
    projects,
    projectMap,
    groupMap,
    domainMap,
    workPackageMap,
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
      domains,
      workPackages,
      topPriorities,
      quickWins,
      crossCuttingThemes,
    },
  };
}
