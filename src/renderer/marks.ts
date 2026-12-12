import type { DetectedAgent } from '../shared/types';
import { agentLogo } from './agent-logos';
import { escapeAttr, escapeHtml } from './format';

export type AgentMarkSize = 'sm' | 'md' | 'lg';

/**
 * Brand mark for an agent: the bundled logo when we have one, otherwise the
 * agent's monogram in its own accent colour.
 */
export function agentMark(
  agent: Pick<DetectedAgent, 'id' | 'name' | 'glyph' | 'color'> | undefined,
  size: AgentMarkSize = 'md',
  extraClass = '',
): string {
  const color = agent?.color ?? '#c96442';
  const logo = agent ? agentLogo(agent.id) : undefined;
  const classes = ['agent-mark', `agent-mark-${size}`, extraClass]
    .filter(Boolean)
    .join(' ');

  if (logo) {
    return `<span class="${classes}" style="--accent:${escapeAttr(color)}"><img src="${escapeAttr(
      logo,
    )}" alt="" loading="lazy" draggable="false"></span>`;
  }

  return `<span class="${classes} agent-mark-glyph" style="--accent:${escapeAttr(
    color,
  )}">${escapeHtml(agent?.glyph ?? 'AI')}</span>`;
}
