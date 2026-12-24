import { Bot, Eye, GitMerge, Rows3 } from 'lucide-react';
import { HueIcon } from '../HueIcon';
import { Text } from '../Text';

const ROLES = [
  { hue: 'blue', icon: <Bot />, name: 'Implementer' },
  { hue: 'orange', icon: <Eye />, name: 'Reviewer' },
  { hue: 'purple', icon: <Rows3 />, name: 'Planner' },
  { hue: 'teal', icon: <GitMerge />, name: 'Merging' },
] as const;

export default function HueIcons() {
  return (
    <>
      {(['md', 'sm'] as const).map((size) => (
        <div key={size} className="flex flex-wrap items-center gap-4">
          {ROLES.map(({ hue, icon, name }) => (
            <span key={hue} className="flex items-center gap-1.5">
              <HueIcon hue={hue} size={size}>
                {icon}
              </HueIcon>
              <Text variant={size === 'sm' ? 'supporting' : 'body'}>{name}</Text>
            </span>
          ))}
        </div>
      ))}
      <div className="flex gap-4 self-start rounded-md bg-accent-muted p-3 on-selected">
        {ROLES.map(({ hue, icon, name }) => (
          <HueIcon key={hue} hue={hue} label={name}>
            {icon}
          </HueIcon>
        ))}
      </div>
    </>
  );
}
