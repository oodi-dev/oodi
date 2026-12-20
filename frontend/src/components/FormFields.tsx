import { useId } from 'react';
import { CheckboxInput, type CheckboxInputProps } from '@astryxdesign/core/CheckboxInput';
import { Field } from '@astryxdesign/core/Field';
import { InfoTip } from '@astryxdesign/core/InfoTip';
import { HStack } from '@astryxdesign/core/Layout';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';

/** A `SegmentedControl` under a visible label, as Astryx's inputs have. Options need short labels. */
export function SegmentedField<T extends string>({
  label,
  labelTooltip,
  options,
  value,
  onChange,
}: {
  label: string;
  labelTooltip?: string;
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <Field label={label} labelTooltip={labelTooltip} inputID={id} isGroupLabel>
      <SegmentedControl id={id} label={label} value={value} onChange={(next) => onChange(next as T)}>
        {options.map((option) => (
          <SegmentedControlItem
            key={option.value}
            value={option.value}
            label={option.label}
            // The control ignores the selected segment, but picking a default that's shown sets it, as in a `Selector`.
            onClick={option.value === value ? () => onChange(value) : undefined}
          />
        ))}
      </SegmentedControl>
    </Field>
  );
}

/** A `CheckboxInput` with the `labelTooltip` that it lacks. */
export function CheckboxField({ labelTooltip, ...props }: CheckboxInputProps & { labelTooltip: string }) {
  return (
    <HStack gap={1} vAlign="center">
      <CheckboxInput {...props} />
      <InfoTip label={`About ${props.label}`} content={labelTooltip} />
    </HStack>
  );
}
