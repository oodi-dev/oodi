import { Heading } from '../Text';

export default function Headings() {
  return (
    <>
      <div className="flex flex-col gap-3">
        {([1, 2, 3, 4, 5, 6] as const).map((size) => (
          <Heading key={size} level={3} size={size}>
            Size {size}
          </Heading>
        ))}
      </div>
      <Heading level={3} color="secondary">
        Secondary
      </Heading>
      <Heading level={3} mono>
        feature/login
      </Heading>
      <Heading level={3} lines={1} className="max-w-xs">
        A long heading is cut off after as many lines as it may have
      </Heading>
    </>
  );
}
