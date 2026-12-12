/* Bundled brand marks for the built-in ACP agent catalog. */
import augment from '../assets/agents/augment.png';
import claudeAgentSdk from '../assets/agents/claude-agent-sdk.png';
import claudeCode from '../assets/agents/claude-code.png';
import codex from '../assets/agents/codex.png';
import cuga from '../assets/agents/cuga.png';
import cursor from '../assets/agents/cursor.png';
import droid from '../assets/agents/droid.png';
import gemini from '../assets/agents/gemini.png';
import goose from '../assets/agents/goose.png';
import grok from '../assets/agents/grok.png';
import junie from '../assets/agents/junie.png';
import kimi from '../assets/agents/kimi.png';
import kiro from '../assets/agents/kiro.png';
import mistralVibe from '../assets/agents/mistral-vibe.png';
import opencode from '../assets/agents/opencode.png';
import openhands from '../assets/agents/openhands.png';
import pi from '../assets/agents/pi.png';
import poolside from '../assets/agents/poolside.png';
import qoder from '../assets/agents/qoder.png';
import qwen from '../assets/agents/qwen.png';

export const AGENT_LOGOS: Record<string, string> = {
  augment: augment,
  'claude-agent-sdk': claudeAgentSdk,
  'claude-code': claudeCode,
  codex: codex,
  cuga: cuga,
  cursor: cursor,
  droid: droid,
  gemini: gemini,
  goose: goose,
  grok: grok,
  junie: junie,
  kimi: kimi,
  kiro: kiro,
  'mistral-vibe': mistralVibe,
  opencode: opencode,
  openhands: openhands,
  pi: pi,
  poolside: poolside,
  qoder: qoder,
  qwen: qwen,
};

export function agentLogo(agentId: string): string | undefined {
  return AGENT_LOGOS[agentId];
}
