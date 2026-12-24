import { Divider } from '../Divider';
import { Text } from '../Text';

export default function Dividers() {
  return (
    <div className="flex flex-col">
      <Text className="p-3">A page’s header</Text>
      <Divider />
      <div className="flex">
        <Text className="p-3">Its list</Text>
        <Divider vertical />
        <Text className="p-3">Its detail</Text>
      </div>
    </div>
  );
}
