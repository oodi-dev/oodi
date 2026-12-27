import { DiffHeader, DiffLine, DiffStat } from '../Diff';
import { ViewerRow } from '../Viewer';
import { Text } from '../Text';

const fills = { body: 'bg-body', surface: 'bg-surface', popover: 'bg-popover', muted: 'bg-muted' };

export default function Diffs() {
  return (
    <>
      <div className="btm-mono">
        {(['none', 'current', 'inactive'] as const).map((selection) => (
          <ViewerRow key={selection} selection={selection} className="flex items-center gap-2 p-2">
            <Text variant="inherit" className="flex-1">
              main.ts
            </Text>
            <DiffStat additions={4} deletions={2} selected={selection === 'current'} />
          </ViewerRow>
        ))}
        <div className="flex flex-wrap items-center gap-3 p-2">
          <DiffStat additions={1} deletions={0} />
          <DiffStat additions={0} deletions={9} />
          <DiffStat additions={1} deletions={1} />
          <DiffStat additions={0} deletions={0} showZeroes />
        </div>
        <ViewerRow selection="current" className="flex flex-wrap items-center gap-3 p-2">
          <DiffStat additions={12345} deletions={1} selected />
          <DiffStat additions={1} deletions={12345} selected />
        </ViewerRow>
      </div>
      {Object.entries(fills).map(([fill, background]) => (
        <div key={fill} className={background}>
          <Text as="div" className="p-2" variant="label">
            {fill}
          </Text>
          <div className="btm-mono p-2">
            <DiffHeader first>@@ -1,2 +1,2 @@</DiffHeader>
            <DiffLine origin=" " content="const dir = root();" />
            <DiffLine origin="-" content="read(dir);" />
            <DiffLine origin="+" content="await read(dir);" />
            <DiffHeader first={false}>@@ -10 +10 @@</DiffHeader>
            <DiffLine origin="+" content="" />
          </div>
        </div>
      ))}
    </>
  );
}
