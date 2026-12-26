/**
 * Client-side GitHub REST API helper for Project Radar.
 * Pure browser ES module — never logs or persists tokens outside user choice.
 */

const GITHUB_API_BASE = "https://api.github.com";

export function decodeBase64Utf8(base64) {
  const clean = String(base64 || "").replace(/\s+/g, "");
  const binStr = atob(clean);
  const bytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i += 1) {
    bytes[i] = binStr.charCodeAt(i);
  }
  return new TextDecoder("utf-8").decode(bytes);
}

export function encodeBase64Utf8(text) {
  const bytes = new TextEncoder().encode(String(text || ""));
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export function parseRepoString(raw) {
  const cleaned = String(raw || "").trim().replace(/^https?:\/\/github\.com\//i, "").replace(/\.git$/i, "").replace(/^\/+|\/+$/g, "");
  const parts = cleaned.split("/").filter(Boolean);
  if (parts.length !== 2) return null;
  const [owner, repo] = parts;
  if (!/^[A-Za-z0-9._-]+$/.test(owner) || !/^[A-Za-z0-9._-]+$/.test(repo)) return null;
  return { owner, repo };
}

function buildHeaders(token) {
  const headers = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function fetchJson(url, token) {
  const res = await fetch(url, {
    method: "GET",
    headers: buildHeaders(token),
    cache: "no-store",
  });
  if (!res.ok) {
    let detail = "";
    try {
      const body = await res.json();
      if (body && typeof body.message === "string") detail = body.message;
    } catch {
      // Ignore parse errors
    }
    const err = new Error(detail || `GitHub API HTTP ${res.status}`);
    err.status = res.status;
    err.detail = detail;
    throw err;
  }
  return res.json();
}

export async function fetchDataFile({ token, owner, repo, branch = "main", path = "tracker/data/radar-data.json" }) {
  const encodedPath = path.split("/").filter(Boolean).map(encodeURIComponent).join("/");
  const ref = encodeURIComponent(branch || "main");
  const url = `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}?ref=${ref}`;
  const meta = await fetchJson(url, token);

  let rawText = "";
  if (meta && typeof meta.content === "string" && meta.encoding === "base64") {
    rawText = decodeBase64Utf8(meta.content);
  } else if (meta && typeof meta.sha === "string") {
    // Fallback for files > 1 MB via Git Blob API.
    const blobUrl = `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/blobs/${encodeURIComponent(meta.sha)}`;
    const blob = await fetchJson(blobUrl, token);
    rawText = decodeBase64Utf8(blob.content || "");
  } else {
    throw new Error("Unerwartete Antwort beim Laden der JSON-Datei aus GitHub.");
  }

  let data;
  try {
    data = JSON.parse(rawText);
  } catch (exc) {
    throw new Error(`Ungültiges JSON in ${path}: ${exc.message}`);
  }
  return { data, sha: meta.sha || null, htmlUrl: meta.html_url || null };
}

export async function fetchLiveRepoMetrics({ token, owner, repo }) {
  const base = `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const [repoRes, runsRes, prsRes, depRes] = await Promise.allSettled([
    fetchJson(base, token),
    fetchJson(`${base}/actions/runs?per_page=1`, token),
    fetchJson(`${base}/pulls?state=open&per_page=100`, token),
    fetchJson(`${base}/dependabot/alerts?state=open&per_page=100`, token),
  ]);

  const result = {
    available: false,
    pushedAt: null,
    openIssuesCount: null,
    openPrCount: null,
    visibility: null,
    latestCiConclusion: null,
    latestCiName: null,
    latestCiAt: null,
    dependabotEnabled: null,
    dependabotOpenCount: null,
  };

  if (repoRes.status === "fulfilled" && repoRes.value) {
    const r = repoRes.value;
    result.available = true;
    result.pushedAt = r.pushed_at || null;
    result.openIssuesCount = typeof r.open_issues_count === "number" ? r.open_issues_count : null;
    result.visibility = r.private ? "private" : "public";
  }

  if (runsRes.status === "fulfilled" && runsRes.value && Array.isArray(runsRes.value.workflow_runs)) {
    const latest = runsRes.value.workflow_runs[0];
    if (latest) {
      result.latestCiConclusion = latest.conclusion || latest.status || "none";
      result.latestCiName = latest.name || null;
      result.latestCiAt = latest.created_at || null;
    }
  }

  if (prsRes.status === "fulfilled" && Array.isArray(prsRes.value)) {
    result.openPrCount = prsRes.value.length;
  }

  if (depRes.status === "fulfilled" && Array.isArray(depRes.value)) {
    result.dependabotEnabled = "enabled";
    result.dependabotOpenCount = depRes.value.length;
  } else if (depRes.status === "rejected") {
    const msg = String(depRes.reason?.detail || depRes.reason?.message || "").toLowerCase();
    if (msg.includes("dependabot alerts are disabled")) {
      result.dependabotEnabled = "disabled";
    }
  }

  return result;
}
