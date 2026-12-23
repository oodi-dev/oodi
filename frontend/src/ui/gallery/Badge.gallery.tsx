import { Badge } from '../Badge';
import { StateDot } from '../StateDot';
import { Text } from '../Text';

export default function Badges() {
  return (
    <>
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
        <Badge variant="warning">Needs you</Badge>
        <Badge variant="blue">E44</Badge>
        <Badge variant="purple">Planner</Badge>
        <Badge icon={<StateDot shape="pending" />}>Draft</Badge>
      </div>
    </>
  );
}
