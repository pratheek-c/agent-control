import type { AgentControlApi } from './shared/types';

declare global {
  interface Window {
    agentControl: AgentControlApi;
  }
}

export {};
