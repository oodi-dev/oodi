import { AGENT_CLIS } from '../generated/protocol';

export const CHAT_AGENTS = AGENT_CLIS.filter((agent) => agent.chat);
export const TASK_AGENTS = AGENT_CLIS.filter((agent) => agent.tasks);

export const cliLabel = (cli: string) => AGENT_CLIS.find((c) => c.value === cli)?.label ?? cli;
