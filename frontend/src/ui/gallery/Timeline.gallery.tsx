import {
  TimelineAxis,
  TimelineLegend,
  TimelineTrack,
  useTimelineWidth,
  type TimelineItem,
  type TimelineMark,
} from '../Timeline';
import { Text } from '../Text';
import { States } from './States';

const labels = {
  blocked: 'Waiting on tasks or limits',
  setup: 'Setup',
  plan: 'Planning',
  research: 'Research',
  implement: 'Implementing',
  review: 'Reviewing',
  revise: 'Revise',
  fix: 'Fixing',
  ci: 'CI checks',
  merge: 'Merge queue',
  waiting: 'Waiting on you',
};
type Role = keyof typeof labels;
const time = (minute: number) => `${9 + Math.floor(minute / 60)}:${String(Math.floor(minute % 60)).padStart(2, '0')}`;
function bar(role: Role, start: number, end: number, extra?: Partial<TimelineItem>): TimelineItem {
  return {
    role,
    label: labels[role],
    start: start / 120,
    end: end / 120,
    description: `${time(start)} – ${time(end)}`,
    ...extra,
  };
}

const marks: TimelineMark[] = [0, 30, 60, 90, 120].map((minute) => ({
  label: time(minute),
  at: minute / 120,
  align: minute === 0 ? 'start' : minute === 120 ? 'end' : 'center',
}));
const rows = [
  {
    label: 'Delivery',
    items: [
      bar('blocked', 0, 14, { before: true }),
      bar('setup', 14, 19),
      bar('plan', 19, 34),
      bar('implement', 34, 77),
      bar('waiting', 51, 63),
      bar('review', 77, 89),
      bar('fix', 89, 99),
      bar('ci', 99, 112),
      bar('merge', 112, 120, { after: true }),
    ],
  },
  {
    label: 'Report',
    items: [
      bar('research', 4, 25, { faded: true, label: 'Research, restarted attempt' }),
      bar('research', 25, 55),
      bar('blocked', 40, 40.1, { label: 'Waiting on a usage limit' }),
      bar('review', 65, 89),
      bar('revise', 89, 110),
      bar('waiting', 110, 120),
    ],
    breaks: [{ at: 0.5, width: 0.05 }],
  },
  {
    label: 'Short steps',
    items: [
      bar('setup', 15, 15),
      bar('plan', 15, 15.01),
      bar('implement', 15.01, 44),
      bar('review', 44, 61),
      bar('review', 61, 78),
      bar('ci', 78, 78.1),
    ],
  },
];

export default function Timeline() {
  const [ref, width] = useTimelineWidth(600);
  return (
    <div className="grid min-w-0 gap-3">
      <TimelineLegend
        items={[
          ...(Object.keys(labels) as Role[]).map((role) => ({ role, label: labels[role] })),
          { role: 'implement', label: 'Restarted', faded: true },
        ]}
      />
      <TimelineAxis marks={marks} ref={ref} />
      {rows.map(({ label, items, breaks }) => (
        <div key={label}>
          <Text variant="supporting">{label}</Text>
          <TimelineTrack label={label} items={items} width={width} gridlines={marks} breaks={breaks} />
        </div>
      ))}
      <States states={['rest', 'hover', 'focus']}>
        {(state) => (
          <div className="w-36">
            <TimelineTrack label={state} items={[bar('implement', 0, 120)]} width={144} />
          </div>
        )}
      </States>
    </div>
  );
}
