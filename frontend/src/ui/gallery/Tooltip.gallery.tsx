import { Badge } from '../Badge';
import { Button } from '../Button';
import { Text } from '../Text';
import { Tooltip } from '../Tooltip';

export default function Tooltips() {
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <Button tooltip="Runs in the background" shortcut="C-r">
          Run
        </Button>
        <Button disabled tooltip="Nothing changed yet">
          Save
        </Button>
        <Tooltip content="Three agents wait for an answer">
          <button type="button" className="focus-ring rounded-sm">
            <Badge>3</Badge>
          </button>
        </Tooltip>
      </div>
      <Tooltip content="fake: ready" onPress>
        <button type="button" className="focus-ring self-start rounded-sm">
          A press, or a tap, opens it too
        </button>
      </Tooltip>
      <Text as="p">Among small buttons, the pointer goes through it.</Text>
      <div className="flex w-40 flex-wrap gap-1">
        {[1, 2, 3, 4].map((pane) => (
          <Button
            key={pane}
            size="sm"
            tooltip={`Switch to pane ${pane}, with a name that covers the others`}
            tooltipProps={{ side: 'bottom', passThrough: true }}
          >
            Pane {pane}
          </Button>
        ))}
      </div>
      <Text as="p">Text that is cut off shows in full.</Text>
      <Text as="p" lines={1} className="w-60">
        A task with a title that is much longer than its row
      </Text>
    </>
  );
}
