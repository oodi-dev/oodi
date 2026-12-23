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
      <Text as="p">Text that is cut off shows in full.</Text>
      <Text as="p" lines={1} className="w-60">
        A task with a title that is much longer than its row
      </Text>
    </>
  );
}
