import { CircleAlert, MemoryStick } from 'lucide-react';
import { MemoryRouter } from 'react-router-dom';
import { AlertSign, Badge, BadgeLink, CornerCount, CornerSign } from '../Badge';
import { IconButton } from '../Button';
import { StateDot } from '../StateDot';
import { Text } from '../Text';

export default function Badges() {
  return (
    <MemoryRouter>
      <div className="flex flex-wrap items-center gap-3">
        <Badge>12</Badge>
        <Badge variant="warning">Needs you</Badge>
        <Badge variant="error">Failed</Badge>
        <Badge variant="blue">E44</Badge>
        <Badge variant="purple">Planner</Badge>
        <Badge icon={<StateDot shape="pending" />}>Draft</Badge>
      </div>
      <div className="flex max-w-xs items-center gap-2">
        <Text className="shrink-0">A narrow row</Text>
        <Badge variant="warning" className="shrink">
          Compaction ready to review since yesterday
        </Badge>
      </div>
      <div className="flex max-w-xs items-center gap-2">
        <Text lines={1}>A title gives way to its short badge</Text>
        <Badge variant="blue">Epic 44</Badge>
      </div>
      <div className="flex flex-wrap items-center gap-3 self-start rounded-md bg-accent-muted p-3 on-selected">
        <Text>On a selected row</Text>
        <Badge>12</Badge>
        <Badge variant="warning" icon={null}>
          3
        </Badge>
        <Badge variant="warning">Needs you</Badge>
        <Badge variant="error">Failed</Badge>
        <Badge variant="blue">E44</Badge>
        <Badge variant="purple">Planner</Badge>
        <Badge icon={<StateDot shape="pending" />}>Draft</Badge>
      </div>
      <div className="flex w-40 flex-col gap-1 px-2">
        {['Plain', 'Hanging'].map((label) => (
          <div key={label} className="flex items-center justify-between">
            <Text>{label}</Text>
            {label === 'Plain' ? (
              <Text variant="supporting" tabular>
                12
              </Text>
            ) : (
              <Badge variant="warning" hanging icon={null}>
                3
              </Badge>
            )}
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Text>Links</Text>
        <BadgeLink to="/epics/44" variant="blue">
          E44
        </BadgeLink>
        <BadgeLink to="/epics/44" variant="purple">
          T438
        </BadgeLink>
        <BadgeLink to="/epics/44" variant="warning" icon={null}>
          2 need you
        </BadgeLink>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Text>On an icon</Text>
        {(['warning', 'error'] as const).map((alert) => (
          <Text key={alert} color={alert} className="relative flex">
            <MemoryStick className="size-3.5" />
            <CornerSign alert={alert} />
          </Text>
        ))}
        {[0, 1, 12].map((count) => (
          <IconButton
            key={count}
            label={`Needs you, ${count}`}
            icon={
              <CornerCount count={count}>
                <CircleAlert />
              </CornerCount>
            }
          />
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Text>Beside its text</Text>
        {(['warning', 'error'] as const).map((alert) => (
          <Text key={alert} variant="supporting" color={alert} className="flex items-center gap-1">
            <AlertSign alert={alert} />
            Pressure: {alert}
          </Text>
        ))}
      </div>
    </MemoryRouter>
  );
}
