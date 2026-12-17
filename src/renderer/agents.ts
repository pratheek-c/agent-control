import type { DetectedAgent } from '../shared/types';
import { agentMark } from './marks';
import { escapeAttr, escapeHtml, formatRelative, icons } from './format';
import { agentChats, agentProjects, installStateOf, state } from './state';

function matches(agent: DetectedAgent, filter: string): boolean {
  if (!filter) return true;
  const haystack =
    `${agent.name} ${agent.vendor} ${agent.description} ${agent.command} ${agent.args.join(' ')}`.toLowerCase();
  return filter
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((token) => haystack.includes(token));
}

/* ------------------------------------------------------------------ */
/* Installation helpers                                                */
/* ------------------------------------------------------------------ */

function managerLabel(agent: DetectedAgent): string {
  const installers = state.snapshot?.installers ?? [];
  const available = installers.filter((info) => info.available);
  const declared = agent.install?.manager;
  if (declared && declared !== 'url') {
    const info = available.find((candidate) => candidate.id === declared);
    if (info) return info.label;
  }
  const preferred = state.snapshot?.settings.packageManager ?? 'auto';
  if (preferred !== 'auto') {
    const info = available.find((candidate) => candidate.id === preferred);
    if (info) return info.label;
  }
  return available[0]?.label ?? 'package manager';
}

function installable(agent: DetectedAgent): boolean {
  if (agent.detected) return false;
  if (!agent.install?.package) return false;
  const installers = state.snapshot?.installers ?? [];
  if (installers.length === 0) return true;
  const available = installers
    .filter((info) => info.available)
    .map((i) => i.id);
  if (available.length === 0) return false;
  const declared = agent.install.manager;
  if (declared && declared !== 'url') return available.includes(declared);
  return true;
}

function installButton(agent: DetectedAgent, tiny = false): string {
  const install = installStateOf(agent.id);
  if (install?.status === 'running') {
    return `<button class="btn ${tiny ? 'tiny' : ''} install-running" data-action="cancel-install" data-agent="${escapeAttr(agent.id)}"><span class="spinner"></span>Installing…</button>`;
  }
  if (!installable(agent)) {
    return agent.install?.url
      ? `<a class="btn ${tiny ? 'tiny soft' : ''}" href="${escapeAttr(agent.install.url)}" target="_blank" rel="noreferrer">${icons.link} ${tiny ? 'Download' : 'Open download page'}</a>`
      : '';
  }
  return `<button class="btn ${tiny ? 'tiny soft' : 'accent'}" data-action="agent-install" data-agent="${escapeAttr(agent.id)}" title="Install with ${escapeAttr(managerLabel(agent))}">${icons.download} Install${tiny ? '' : ` with ${escapeHtml(managerLabel(agent))}`}</button>`;
}

function agentCard(agent: DetectedAgent): string {
  const projects = agentProjects(agent.id);
  const chats = agentChats(agent.id);
  const probe = agent.probe;
  const probeChip = probe
    ? probe.ok
      ? `<span class="chip chip-ok" title="ACP handshake succeeded">${icons.check} ACP ready</span>`
      : `<span class="chip chip-warn" title="${escapeAttr(probe.error ?? 'ACP probe failed')}">${icons.alert} Check ACP</span>`
    : '';

  const fav = (state.snapshot?.settings.favoriteAgents ?? []).includes(
    agent.id,
  );
  return `
    <article class="agent-card" data-action="open-agent" data-agent="${escapeAttr(agent.id)}" style="--accent:${escapeAttr(agent.color)};--accent-soft:${escapeAttr(agent.color)}1f">
      <div class="agent-card-top">
        ${agentMark(agent)}
        <button type="button" class="icon-btn tiny ${fav ? 'active' : ''}" data-action="toggle-favorite-agent" data-agent="${escapeAttr(agent.id)}" title="${fav ? 'Remove from favorites' : 'Add to favorites'}" aria-label="Toggle favorite">${icons.pin}</button>
        <span class="status-pill online"><i></i>Installed</span>
      </div>
      <h3>${escapeHtml(agent.name)}</h3>
      <div class="agent-vendor">${escapeHtml(agent.vendor)}</div>
      <p class="agent-desc">${escapeHtml(agent.description)}</p>
      <div class="agent-chips">
        ${agent.version ? `<span class="chip">v${escapeHtml(agent.version)}</span>` : ''}
        <span class="chip">${icons.code} ACP</span>
        ${probeChip}
        ${agent.source === 'custom' ? '<span class="chip chip-custom">Custom</span>' : ''}
      </div>
      <div class="agent-card-foot">
        <span>${projects.length} project${projects.length === 1 ? '' : 's'} · ${chats.length} chat${chats.length === 1 ? '' : 's'}</span>
        <span class="agent-open">Open ${icons.chevron}</span>
      </div>
    </article>`;
}

function unavailableRow(agent: DetectedAgent): string {
  const install = installStateOf(agent.id);
  const failed =
    install?.status === 'failed' || install?.status === 'cancelled';
  return `
    <div class="agent-row" data-action="agent-setup" data-agent="${escapeAttr(agent.id)}">
      ${agentMark(agent, 'sm')}
      <div class="agent-row-copy">
        <div class="agent-row-name">${escapeHtml(agent.name)} <span>${escapeHtml(agent.vendor)}</span></div>
        <div class="agent-row-command"><code>${escapeHtml([agent.command, ...agent.args].join(' '))}</code></div>
        ${
          failed && install?.error
            ? `<div class="agent-row-error">${escapeHtml(install.error)}</div>`
            : ''
        }
      </div>
      <span class="muted">${failed ? 'Install failed' : installable(agent) ? '' : 'Not installed'}</span>
      ${installButton(agent, true)}
      <button class="icon-btn tiny" data-action="agent-setup" data-agent="${escapeAttr(agent.id)}" title="Setup details">${icons.chevron}</button>
    </div>`;
}

function renderContent(): string {
  const snapshot = state.snapshot;
  if (!snapshot) {
    return `<div class="loading-block"><span class="spinner"></span>Looking for agents on your machine…</div>`;
  }

  const filter = state.agentFilter.trim();
  const favs = snapshot.settings.favoriteAgents;
  const modeOk = (agent: DetectedAgent) => {
    switch (state.agentFilterMode) {
      case 'installed':
        return agent.detected;
      case 'available':
        return !agent.detected;
      case 'custom':
        return agent.source === 'custom';
      case 'favorites':
        return favs.includes(agent.id);
      default:
        return true;
    }
  };
  const sortAgents = (list: DetectedAgent[]) =>
    [...list].sort((a, b) => {
      const favDiff = Number(favs.includes(b.id)) - Number(favs.includes(a.id));
      if (favDiff) return favDiff;
      if (state.agentSort === 'recent')
        return (b.lastCheckedAt ?? 0) - (a.lastCheckedAt ?? 0);
      if (state.agentSort === 'installed')
        return Number(b.detected) - Number(a.detected);
      return a.name.localeCompare(b.name);
    });
  const detected = sortAgents(
    snapshot.agents.filter(
      (agent) => agent.detected && matches(agent, filter) && modeOk(agent),
    ),
  );
  const unavailable = sortAgents(
    snapshot.agents.filter(
      (agent) => !agent.detected && matches(agent, filter) && modeOk(agent),
    ),
  );
  const onboarding =
    snapshot.projects.length === 0
      ? `<div class="empty-card onboarding-card">
    <div class="empty-icon">${icons.spark}</div>
    <h3>Get started in 3 steps</h3>
    <p>1) Pick a detected agent (or install one below). 2) Open it and choose a project folder. 3) Start a chat — try the connection test if anything looks off.</p>
    <div class="empty-actions"><button class="btn accent" data-action="rescan">${icons.refresh} Rescan agents</button><button class="btn" data-action="add-agent">${icons.plus} Add custom agent</button></div>
  </div>`
      : '';

  const detectedSection = detected.length
    ? `<div class="agent-grid">${detected.map(agentCard).join('')}</div>`
    : `<div class="empty-card">
        <div class="empty-icon">${icons.bot}</div>
        <h3>${filter ? 'No installed agents match' : 'No ACP agents detected yet'}</h3>
        <p>${
          filter
            ? 'Try a different search term.'
            : 'Install any ACP-compatible coding agent below with one click. OpenCode, Claude Code, Codex, Gemini CLI and more are supported.'
        }</p>
        <div class="empty-actions">
          <button class="btn accent" data-action="rescan">${icons.refresh} Rescan</button>
          <button class="btn" data-action="add-agent">${icons.plus} Add custom agent</button>
        </div>
      </div>`;

  const unavailableSection = unavailable.length
    ? `<section class="unavailable">
        <button class="unavailable-head" data-action="toggle-unavailable">
          <span>${icons.layers} Available ACP agents</span>
          <span class="muted">${unavailable.length} not installed</span>
          <span class="chevron ${state.showUnavailable ? 'open' : ''}">${icons.chevron}</span>
        </button>
        ${
          state.showUnavailable
            ? `<div class="unavailable-list">${unavailable.map(unavailableRow).join('')}</div>`
            : ''
        }
      </section>`
    : '';

  return (
    onboarding +
    detectedSection +
    (state.agentFilterMode === 'installed' ||
    state.agentFilterMode === 'favorites'
      ? ''
      : unavailableSection)
  );
}

function renderStats(): string {
  const snapshot = state.snapshot;
  if (!snapshot) return '';
  const detected = snapshot.agents.filter((agent) => agent.detected).length;
  const total = snapshot.agents.length;
  return `
    <div class="stat"><strong>${detected}</strong><span>agents detected</span></div>
    <div class="stat"><strong>${snapshot.projects.length}</strong><span>projects</span></div>
    <div class="stat"><strong>${snapshot.chats.length}</strong><span>chats</span></div>
    <div class="stat"><strong>${total}</strong><span>in catalog</span></div>`;
}

export function renderAgentsView(): void {
  const root = document.getElementById('view');
  if (!root) return;
  const scanning = state.snapshot?.scanning;

  root.innerHTML = `
    <section class="agents-view">
      <header class="page-head">
        <div class="page-eyebrow">${icons.spark} Agent Client Protocol</div>
        <h1>Agents</h1>
        <p>Agent Control finds ACP agents on this machine, installs the missing ones, and drives every session from one place.</p>
        <div class="hero-stats" id="agents-stats">${renderStats()}</div>
      </header>

      <div class="agent-filter-row" role="group" aria-label="Filter agents">
        ${(['all', 'installed', 'available', 'custom', 'favorites'] as const).map((m) => `<button class="chip ${state.agentFilterMode === m ? 'chip-ok' : ''}" data-action="set-agent-filter" data-mode="${m}">${m[0].toUpperCase() + m.slice(1)}</button>`).join('')}
        <label class="muted">Sort <select data-role="agent-sort" aria-label="Sort agents"><option value="name" ${state.agentSort === 'name' ? 'selected' : ''}>Name</option><option value="installed" ${state.agentSort === 'installed' ? 'selected' : ''}>Installed first</option><option value="recent" ${state.agentSort === 'recent' ? 'selected' : ''}>Recently checked</option></select></label>
      </div>
      <div class="toolbar">
        <label class="search-box">
          ${icons.search}
          <input id="agent-search" type="search" placeholder="Search agents, vendors, commands…" value="${escapeAttr(state.agentFilter)}" autocomplete="off" spellcheck="false">
        </label>
        <div class="toolbar-actions">
          <button class="btn ghost" data-action="add-agent">${icons.plus} Custom agent</button>
          <button class="btn accent" id="agents-rescan" data-action="rescan" ${scanning ? 'disabled' : ''}>
            ${icons.refresh} ${scanning ? 'Scanning…' : 'Rescan'}
          </button>
        </div>
      </div>

      <div id="agents-content">${renderContent()}</div>
      <p class="footnote">Agents run locally and speak JSON-RPC over stdio using ACP. Agent Control only downloads packages you ask it to install.</p>
    </section>`;
}

/** Refresh only the parts that change, so the search box keeps focus. */
export function refreshAgentsView(): void {
  const content = document.getElementById('agents-content');
  if (content) content.innerHTML = renderContent();
  const stats = document.getElementById('agents-stats');
  if (stats) stats.innerHTML = renderStats();
  const rescan = document.querySelector<HTMLButtonElement>('#agents-rescan');
  if (rescan) {
    const scanning = state.snapshot?.scanning;
    rescan.disabled = Boolean(scanning);
    rescan.innerHTML = `${icons.refresh} ${scanning ? 'Scanning…' : 'Rescan'}`;
  }
}

/* ------------------------------------------------------------------ */
/* Modals                                                              */
/* ------------------------------------------------------------------ */

function installPanelHtml(agent: DetectedAgent): string {
  const install = installStateOf(agent.id);
  const running = install?.status === 'running';
  const installers = state.snapshot?.installers ?? [];
  const anyAvailable = installers.some((info) => info.available);
  const hint =
    agent.install?.hint ??
    `Install ${agent.name} and make sure it is on your PATH.`;

  const statusLabel = (() => {
    switch (install?.status) {
      case 'running':
        return `<span class="install-status running"><span class="spinner"></span>Installing with ${escapeHtml(install.manager ?? 'package manager')}…</span>`;
      case 'succeeded':
        return `<span class="install-status ok">${icons.check} Installed — rescanning</span>`;
      case 'failed':
        return `<span class="install-status bad">${icons.alert} ${escapeHtml(install.error ?? 'Install failed')}</span>`;
      case 'cancelled':
        return `<span class="install-status bad">${icons.alert} Installation cancelled</span>`;
      default:
        return '';
    }
  })();

  const installAction = installable(agent)
    ? `<button class="btn accent" data-action="agent-install" data-agent="${escapeAttr(agent.id)}" ${running ? 'disabled' : ''}>${icons.download} Install with ${escapeHtml(managerLabel(agent))}</button>`
    : agent.detected
      ? `<span class="install-status ok">${icons.check} Already installed</span>`
      : agent.install?.url
        ? `<a class="btn accent" href="${escapeAttr(agent.install.url)}" target="_blank" rel="noreferrer">${icons.link} Open download page</a>`
        : '';

  return `
    <div class="field">
      <span class="field-label">Install automatically</span>
      <div class="install-box">
        <div class="install-row">
          ${installAction}
          ${running ? `<button class="btn ghost" data-action="cancel-install" data-agent="${escapeAttr(agent.id)}">Cancel</button>` : ''}
          ${statusLabel}
        </div>
        ${
          !anyAvailable
            ? `<p class="field-hint">No package manager was found. Install npm, Bun or pip, then try again.</p>`
            : `<p class="field-hint">Runs <code>${escapeHtml(hint)}</code> locally and streams the output here. Nothing is installed without this click.</p>`
        }
        ${
          install
            ? `<pre class="install-log" data-role="install-log">${escapeHtml(
                install.logs.slice(-200).join('\n') || 'Waiting for output…',
              )}</pre>`
            : ''
        }
      </div>
    </div>`;
}

export function agentSetupModalHtml(agent: DetectedAgent): string {
  const commandLine = [agent.command, ...agent.args].join(' ');
  const installHint =
    agent.install?.hint ??
    `Install ${agent.name} and make sure it is on your PATH.`;
  const homepage = agent.homepage
    ? `<a class="link" href="${escapeAttr(agent.homepage)}" target="_blank" rel="noreferrer">${icons.external} Documentation</a>`
    : '';

  return `
    <div class="modal-head">
      ${agentMark(agent)}
      <div>
        <h2>${escapeHtml(agent.name)}</h2>
        <div class="muted">${escapeHtml(agent.vendor)}${agent.version ? ` · v${escapeHtml(agent.version)}` : ''}</div>
      </div>
      <button class="icon-btn modal-close" data-close aria-label="Close">${icons.close}</button>
    </div>
    <p class="modal-sub">${escapeHtml(agent.description)}</p>
    ${installPanelHtml(agent)}
    ${agent.detected ? `<div class="field"><span class="field-label">Manage</span><div class="install-row"><button class="btn ghost" data-action="agent-version-check" data-agent="${escapeAttr(agent.id)}">Check for update</button><button class="btn ghost" data-action="agent-update" data-agent="${escapeAttr(agent.id)}">Update</button><button class="btn danger" data-action="agent-uninstall" data-agent="${escapeAttr(agent.id)}">Uninstall</button><span class="muted" data-role="version-result"></span></div><p class="field-hint">If this agent asks you to log in, run <code>${escapeHtml(agent.command)} auth login</code> (or <code>${escapeHtml(agent.command)} login</code>) in a terminal first.</p></div>` : ''}
    <div class="field"><span class="field-label">Launch overrides</span><form data-role="override-form" data-agent="${escapeAttr(agent.id)}"><label class="field"><span class="field-label">Arguments (replace, space-separated)</span><input name="args" value="${escapeAttr((state.snapshot?.settings.agentOverrides[agent.id]?.args ?? []).join(' '))}" placeholder="${escapeAttr(agent.args.join(' '))}" spellcheck="false"></label><label class="field"><span class="field-label">Environment (one KEY=value per line)</span><textarea name="env" rows="3" spellcheck="false">${escapeHtml(
      Object.entries(
        state.snapshot?.settings.agentOverrides[agent.id]?.env ?? {},
      )
        .map(([k, v]) => `${k}=${v}`)
        .join('\n'),
    )}</textarea></label><button type="submit" class="btn ghost">Save overrides</button> <span class="field-hint">Applies on next launch; blank args keep the default <code>${escapeHtml(agent.args.join(' '))}</code>.</span></form></div>
    <div class="field">
      <span class="field-label">ACP command</span>
      <div class="copy-line"><code>${escapeHtml(commandLine)}</code><button class="icon-btn" data-action="copy-text" data-text="${escapeAttr(commandLine)}" title="Copy">${icons.copy}</button></div>
    </div>
    <div class="field">
      <span class="field-label">Manual install</span>
      <div class="copy-line"><code>${escapeHtml(installHint)}</code><button class="icon-btn" data-action="copy-text" data-text="${escapeAttr(installHint)}" title="Copy">${icons.copy}</button></div>
    </div>
    <div class="modal-actions">
      ${homepage}
      <span class="spacer"></span>
      ${agent.detected ? `<button class="btn accent" data-action="open-agent" data-agent="${escapeAttr(agent.id)}">Open agent ${icons.chevron}</button>` : ''}
      ${
        agent.source === 'custom'
          ? `<button class="btn danger" data-action="remove-custom-agent" data-agent="${escapeAttr(agent.id)}">Remove</button>`
          : ''
      }
      <button class="btn" data-action="rescan">${icons.refresh} Rescan</button>
    </div>`;
}

export function probeModalHtml(agent: DetectedAgent): string {
  const probe = agent.probe;
  if (!probe) {
    return `
      <div class="modal-head">
        ${agentMark(agent)}
        <div><h2>${escapeHtml(agent.name)}</h2><div class="muted">Connection test</div></div>
        <button class="icon-btn modal-close" data-close>${icons.close}</button>
      </div>
      <div class="loading-block"><span class="spinner"></span>Starting agent and sending initialize…</div>`;
  }

  const capabilities = probe.capabilities ?? {};
  const capabilityChips = [
    capabilities.loadSession ? 'session/load' : null,
    capabilities.sessionCapabilities?.resume ? 'session/resume' : null,
    capabilities.sessionCapabilities?.list ? 'session/list' : null,
    capabilities.promptCapabilities?.image ? 'images' : null,
    capabilities.promptCapabilities?.embeddedContext
      ? 'embedded context'
      : null,
    capabilities.mcpCapabilities?.http ? 'MCP http' : null,
  ].filter(Boolean) as string[];

  return `
    <div class="modal-head">
      ${agentMark(agent)}
      <div><h2>${escapeHtml(agent.name)}</h2><div class="muted">ACP handshake</div></div>
      <button class="icon-btn modal-close" data-close>${icons.close}</button>
    </div>
    <div class="probe-result ${probe.ok ? 'ok' : 'bad'}">
      <div class="probe-status">${probe.ok ? icons.check + ' Connection succeeded' : icons.alert + ' Connection failed'}</div>
      ${
        probe.ok
          ? `<div class="probe-meta">${escapeHtml(probe.agentInfo?.title ?? probe.agentInfo?.name ?? agent.name)}${
              probe.agentInfo?.version
                ? ` · v${escapeHtml(probe.agentInfo.version)}`
                : ''
            } · protocol v${probe.protocolVersion ?? '?'} · ${probe.latencyMs ?? 0}ms</div>`
          : `<pre class="probe-error">${escapeHtml(probe.error ?? 'Unknown error')}</pre>`
      }
    </div>
    ${capabilityChips.length ? `<div class="cap-chips">${capabilityChips.map((chip) => `<span class="chip">${escapeHtml(chip)}</span>`).join('')}</div>` : ''}
    <div class="field"><span class="field-label">Executable</span><div class="copy-line"><code>${escapeHtml(agent.executablePath ?? '')}</code></div></div>
    <div class="modal-actions">
      <span class="muted">Checked ${formatRelative(probe.checkedAt)}</span>
      <span class="spacer"></span>
      <button class="btn" data-action="test-agent" data-agent="${escapeAttr(agent.id)}">${icons.zap} Test again</button>
      <button class="btn accent" data-action="open-agent" data-agent="${escapeAttr(agent.id)}">Open agent ${icons.chevron}</button>
    </div>`;
}
