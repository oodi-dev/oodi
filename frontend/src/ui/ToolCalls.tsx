import { ChevronRight, Wrench } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { StatusIcon } from './StatusIcon';
import { Text } from './Text';

const STATUS = {
  pending: 'Pending',
  running: 'Running',
  done: 'Complete',
  error: 'Failed',
};

export interface ToolCall {
  key: string;
  name: string;
  target?: string;
  status: keyof typeof STATUS;
  error?: string;
  additions: number;
  deletions: number;
  paths: { path: string; line: number | null }[];
  detail: ReactNode;
}

function Summary({ call }: { call: ToolCall }) {
  return (
    <>
      <span title={call.error} className="inline-flex shrink-0">
        <StatusIcon status={call.status} />
        <span className="sr-only">{call.error ? `Error: ${call.error}` : STATUS[call.status]}</span>
      </span>
      <Text variant="supporting" mono weight="medium" className="min-w-10 truncate">
        {call.name}
      </Text>
      {call.target && <span className="min-w-0 truncate">{call.target}</span>}
    </>
  );
}

const trigger =
  'group/call flex min-h-control-sm min-w-0 cursor-pointer items-center gap-1.5 rounded-md text-start type-supporting text-secondary hover:veil-hover active:veil-pressed focus-ring-inset pointer-coarse:min-h-11';
const chevron = <ChevronRight aria-hidden className="size-3.5 shrink-0 group-aria-expanded/call:rotate-90" />;

type OpenPath = (path: string, line: number | null) => void;

function Call({ call, openPath }: { call: ToolCall; openPath?: OpenPath }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const paths = id + '-paths';
  const detail = id + '-detail';
  return (
    <div>
      <div data-tool-call className="flex flex-wrap items-center gap-x-2">
        <button
          type="button"
          id={id}
          aria-labelledby={call.paths.length ? `${id} ${paths}` : undefined}
          aria-expanded={open}
          aria-controls={open ? detail : undefined}
          onClick={() => setOpen(!open)}
          className={trigger + ' max-w-full grow'}
        >
          {chevron}
          <Summary call={call} />
          {call.additions > 0 && (
            <Text variant="inherit" color="green" tabular>
              +{call.additions}
            </Text>
          )}
          {call.deletions > 0 && (
            <Text variant="inherit" color="red" tabular>
              -{call.deletions}
            </Text>
          )}
        </button>
        {call.paths.length > 0 && (
          <span id={paths} className="flex min-w-0 flex-wrap gap-x-2">
            {call.paths.map(({ path, line }) => {
              const name = `${path.slice(path.lastIndexOf('/') + 1) || path}${line ? `:${line}` : ''}`;
              return openPath ? (
                <a
                  key={path}
                  href="#"
                  data-chat-path={path}
                  className="btm-mono flex min-w-0 items-center rounded-sm type-supporting wrap-anywhere text-accent hover:underline focus-ring pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                  onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    openPath(path, line);
                  }}
                >
                  {name}
                </a>
              ) : (
                <Text key={path} variant="supporting" mono className="wrap-anywhere" data-chat-path={path}>
                  {name}
                </Text>
              );
            })}
          </span>
        )}
      </div>
      {open && (
        <div id={detail} className="pb-2 ps-5">
          {call.detail}
        </div>
      )}
    </div>
  );
}

/** Without `openPath`, files are only named. Keep the first call mounted as its group grows, and open details intact while folded. */
export function ToolCalls({ calls, openPath }: { calls: ToolCall[]; openPath?: OpenPath }) {
  const [open, setOpen] = useState(true);
  const id = useId();
  const latest = calls[calls.length - 1];
  const group = calls.length > 1;
  return (
    <div className="relative min-w-0">
      {group && (
        <button
          type="button"
          className={trigger + ' w-full'}
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
        >
          {chevron}
          {!open && <Summary call={latest} />}
          <Wrench aria-hidden className="size-3.5 shrink-0" />
          {open ? `${calls.length} tool calls` : calls.length}
        </button>
      )}
      <div id={id} hidden={group && !open}>
        {calls.map((call) => (
          <Call key={call.key} call={call} openPath={openPath} />
        ))}
      </div>
    </div>
  );
}
