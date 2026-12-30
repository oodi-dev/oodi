import { Ellipsis } from 'lucide-react';
import { useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useLadderState } from '../../hooks/useLadderState';
import { formatSince } from '../../lib/agentGroups';
import { phoneOverview, sinceLabel } from '../../lib/phoneOverview';
import { MORE_PATH, PHONE_TABS, windowTitle } from '../../lib/phonePlaces';
import type { ClientMessage, ControlRequest } from '../../protocol/messages';
import { useStore } from '../../state/store';
import { Button, IconButton } from '../../ui/Button';
import { ListRow } from '../../ui/ListRow';
import { StateDot } from '../../ui/StateDot';
import { Text } from '../../ui/Text';
import { PhoneTabs, useSwitchRoot } from './PhoneBar';
import { NewSheet } from './PhoneNew';
import { PhonePage, PhoneSection } from './PhonePage';
import { TaskRow } from './TaskRow';
import { useOpenPane } from './useOpenPane';
import { useOverviewTime, useRecordLook, useStill, type Visit } from './useOverview';

interface Props {
  visit: Visit;
  send: (message: ClientMessage) => void;
  request: ControlRequest;
}

export function PhoneOverview({ visit, send, request }: Props) {
  const { openPane } = useOpenPane(send, request);
  const navigate = useNavigate();
  const { switchRoot } = useSwitchRoot();
  const { state, memberNames, now, look, loaded } = useStill({
    loaded: useStore((s) => s.tasksLoaded && s.epicsLoaded),
    state: useLadderState(),
    memberNames: useStore((s) => s.memberNames),
    look: visit,
    now: useOverviewTime(),
  });
  const { tasks, allSessions, epics, workspaces } = state;
  const overview = useMemo(
    () => phoneOverview(tasks, allSessions, epics, look, workspaces, memberNames),
    [tasks, allSessions, epics, look, workspaces, memberNames],
  );
  const { needs, agents, running, news } = overview;
  const root = useRef<HTMLDivElement>(null);
  useRecordLook(root, overview.finished, loaded, look);
  const since = sinceLabel(look.at, now);
  const title = needs.count
    ? `${needs.count} ${needs.count === 1 ? 'thing needs' : 'things need'} you`
    : 'Nothing needs you';
  const active = running.length
    ? `${running.length} ${running.length === 1 ? 'task' : 'tasks'} running`
    : 'Nothing is running';
  const summary = news.length ? `${active}, ${news.length} finished since ${since}` : active;
  return (
    <PhonePage
      place={{
        title: loaded ? title : 'Loading Now…',
        headingLabel: loaded ? `Now. ${title}` : undefined,
        children: loaded && <Text variant="supporting">{summary}</Text>,
        actions: (
          <>
            <NewSheet />
            <IconButton
              label="More"
              tooltip={false}
              icon={<Ellipsis />}
              className="min-h-11 min-w-11"
              onClick={() => navigate(MORE_PATH)}
            />
          </>
        ),
      }}
      bar={<PhoneTabs current="Now" needs={needs.count} />}
    >
      {loaded && (
        <div ref={root} className="flex flex-col gap-5">
          {needs.count > 0 && (
            <PhoneSection title="Needs you" count={needs.count}>
              {needs.tasks.map((task) => (
                <TaskRow key={task.id} task={task} now={now} asks={needs.requesting.has(task)} inEpic />
              ))}
              {agents.map(({ pane, session, window, index, owner, context, question }) => (
                <ListRow
                  key={pane.id}
                  align="start"
                  media={<StateDot shape="attention" />}
                  title={<span className="wrap-anywhere">{question}</span>}
                  description={
                    <span className="wrap-anywhere">
                      {[owner, context, windowTitle(session, window, index)].filter(Boolean).join(' · ')}
                    </span>
                  }
                  meta={
                    pane.agent_since != null && (
                      <Text variant="supporting" tabular>
                        {formatSince(pane.agent_since, now)}
                      </Text>
                    )
                  }
                  onClick={() => openPane(session.id, window.id, pane.id)}
                />
              ))}
            </PhoneSection>
          )}
          {running.length > 0 && (
            <PhoneSection title="Running" count={running.length}>
              {running.map((task) => (
                <TaskRow key={task.id} task={task} now={now} inEpic />
              ))}
            </PhoneSection>
          )}
          {news.length > 0 && (
            <PhoneSection title={`Finished since ${since}`}>
              {news.map((task) => (
                <TaskRow key={task.id} task={task} now={now} inEpic news />
              ))}
            </PhoneSection>
          )}
          {!needs.count && !running.length && (
            <Button className="min-h-11 self-center" onClick={() => switchRoot(PHONE_TABS.Work, { tab: true })}>
              Browse Work
            </Button>
          )}
        </div>
      )}
    </PhonePage>
  );
}
