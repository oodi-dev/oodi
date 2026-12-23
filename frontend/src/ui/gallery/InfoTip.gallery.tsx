import { InfoTip } from '../InfoTip';
import { Text } from '../Text';

export default function InfoTips() {
  return (
    <div className="flex items-center gap-1">
      <Text variant="label">Plan limits</Text>
      <InfoTip label="About plan limits">
        Agents share the limits of your plan. When one is used up, they wait until it resets.
      </InfoTip>
    </div>
  );
}
