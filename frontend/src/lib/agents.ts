import { AGENT_CLIS } from '../generated/protocol';

export const cliLabel = (cli: string) => AGENT_CLIS.find((c) => c.value === cli)?.label ?? cli;
