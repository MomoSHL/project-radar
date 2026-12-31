# Project Radar

Statische, rein clientseitige **GitHub Pages Web-App** zur zentralen Übersicht und Einzelanalyse von **Sicherheitslücken, Risiken, To-dos und empfohlenen Änderungen** über mehrere (auch private) GitHub-Repositories.

## Datenschutz-Architektur (Zero-Leak)

- Dieses Repository enthält **ausschließlich die UI-Shell** und einen rein fiktiven Demo-Datensatz (`demo-data.json`).
- Es werden **keine** echten Repository-Namen, Audit-Befunde, internen Dateipfade oder Tokens im öffentlichen Repository gespeichert.
- Deine realen Daten (`radar-data.json`) liegen in einem **privaten** Repository und werden ausschließlich **direkt in deinem Browser** über die GitHub REST API geladen.
- Die Konfiguration per URL-Hash (z. B. `#repo=owner/private-hub&branch=main&path=tracker/data/radar-data.json`) wird niemals an einen Server übertragen.

## Features

- **Gesamtübersicht:** Portfolio Health Score, Security-/Stabilitäts-/Hygiene-Scores, CI- & Dependabot-Abdeckung, interaktive Projekt-Matrix (sortierbar), Teilpaket-Roadmap (`P0`–`P3`), Themen-Kategorien, Gruppen-Auswertung, Top-Prioritäten & Quick Wins.
- **Maßnahmenplan (Teilpakete & Kategorien):** Einklappbare, nach Dringlichkeit sortierte Teilpakete (`WP-1`..`WP-6`) mit Fortschrittsbalken, umschaltbar auf 6 Themen-Kategorien oder Quick Wins, „Alle auf-/zuklappen“-Steuerung sowie kompakte und ausführliche Darstellung.
- **Einzelansicht pro Projekt:** Detaillierte Scores, Stärken, Git-/Submodule-/CI-Status, Kategorie-Tabs (*Sicherheitslücken*, *Risiken*, *To-dos*, *Empfohlene Änderungen*), Themen-Kategorie-Filter, Dateiverweise auf GitHub, interaktiver Status (`Offen` / `In Arbeit` / `Behoben` / `Akzeptiert`) mit Live-Neuberechnung der Scores sowie lokale Notizen.
- **Alle Befunde & To-dos:** Projektübergreifende Filter-/Suchansicht inkl. Themen-Kategorie, Teilpaket, Gruppierung und Kompaktansicht sowie Ein-Klick-Export als Markdown-Report oder Status-Overrides-JSON.
- **Live-GitHub-Abgleich (optional):** Ergänzt auf Wunsch frische `pushed_at`-Zeitstempel, offene Issues/PRs, letzten Actions-Lauf und Dependabot-Status direkt aus der GitHub API (fehlende Berechtigungen für einzelne Repos werden fehlertolerant ignoriert).
- **Lokaler JSON-Import & Demo-Modus:** Funktioniert auch vollständig offline per Drag-and-Drop einer lokalen `radar-data.json`.

## Einrichtung mit Fine-Grained Token (Read-Only — Variante A empfohlen)

1. Öffne in GitHub **Settings → Developer settings → Fine-grained personal access tokens → Generate new token**.
2. Wähle unter **Repository access** → *Only select repositories* **nur** dein privates Daten-Repository *(kein Token-Update nötig, sobald neue Projekte hinzukommen — dein Scanner aktualisiert die zentrale JSON-Datei)*.
3. Vergib unter **Permissions** ausschließlich *Contents*: **Read-only**. *(Nur falls du zusätzlich im Browser Live-Metriken über alle Repos abrufen willst: `All repositories` mit Read-only für Actions, Issues, Pull requests, Dependabot alerts und Checkbox „Optional: Live-GitHub-Daten im Browser nachladen“ aktivieren.)*
4. Öffne die GitHub-Pages-URL mit deiner Lesezeichen-Konfiguration:
   ```text
   https://<user>.github.io/project-radar/#repo=<owner>/<private-repo>&branch=main&path=tracker/data/radar-data.json
   ```
5. Token eingeben (wahlweise nur in `sessionStorage` für den aktuellen Tab oder dauerhaft in `localStorage` auf diesem Gerät).

## Lokale Vorschau

```bash
python3 -m http.server 8765
# http://localhost:8765/ öffnen und "Demo-Modus starten" klicken
```

## Lizenz

MIT
