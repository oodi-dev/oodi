import { RunningTotalChart } from '../RunningTotalChart';
import { Text } from '../Text';

const timestamps = [0, 3600, 7200, 10800, 14400];
export default function Charts() {
  return (
    <>
      <Text>Move the pointer or focus the chart and press Left and Right to read earlier totals.</Text>
      <RunningTotalChart
        title="Requests"
        timestamps={timestamps}
        format={String}
        lines={[
          { label: 'Total', stroke: 'total', values: [0, 6, 8, 13, 22] },
          { label: 'Model A', stroke: 'blue', values: [0, 4, 5, 10, 14] },
          { label: 'Other', stroke: 'dashed', values: [0, 2, 2, 2, 6] },
          { label: 'Unattributed', stroke: 'dotted', values: [0, 0, 1, 1, 2] },
        ]}
      />
      <RunningTotalChart title="Tool calls" timestamps={timestamps} format={String} lines={[]} />
    </>
  );
}
