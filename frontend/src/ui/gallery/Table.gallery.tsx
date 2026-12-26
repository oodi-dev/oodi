import { ChevronDown, ChevronRight } from 'lucide-react';
import { Fragment, useState } from 'react';
import { IconButton } from '../Button';
import { ScrollArea } from '../ScrollArea';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../Table';
import { Heading, Text } from '../Text';

const PORTS = [
  {
    port: 5173,
    address: '127.0.0.1',
    state: 'LISTEN',
    process: 'node ./node_modules/.bin/vite --port 5173 --strictPort',
    conns: 4,
  },
  { port: 8004, address: '0.0.0.0', state: 'LISTEN', process: 'oodi', conns: 12 },
  {
    port: 8044,
    address: '2001:0db8:85a3:0000:0000:8a2e:0370:7334',
    state: 'LISTEN',
    process: 'target/debug/oodi serve',
    conns: 1,
  },
  ...Array.from({ length: 12 }, (_, i) => ({
    port: 9000 + i,
    address: '127.0.0.1',
    state: 'LISTEN',
    process: `worker-${i}`,
    conns: i,
  })),
];
type Port = (typeof PORTS)[number];

const COLUMNS = [
  { key: 'port', label: 'Port', column: 'fit' },
  { key: 'address', label: 'Address', column: 'truncate' },
  { key: 'state', label: 'State', column: 'fit' },
  { key: 'process', label: 'Process', column: 'truncate' },
  { key: 'conns', label: 'Connections', column: 'fit', align: 'end' },
] as const satisfies { key: keyof Port; [prop: string]: string }[];

function Ports() {
  const [sort, setSort] = useState<{ key: keyof Port; descending: boolean }>({ key: 'port', descending: false });
  const [selected, setSelected] = useState(8004);
  const [open, setOpen] = useState<number>();
  const rows = [...PORTS].sort((a, b) => {
    const order = a[sort.key] < b[sort.key] ? -1 : a[sort.key] > b[sort.key] ? 1 : 0;
    return sort.descending ? -order : order;
  });
  return (
    <ScrollArea label="Port list" axis="both" className="max-h-64 rounded-md border border-border bg-surface">
      <Table aria-label="Ports">
        <TableHeader sticky>
          <TableRow>
            {COLUMNS.map(({ key, label, ...look }) => (
              <TableHead
                key={key}
                {...look}
                sortLabel={key === 'state' ? 'Sort by connection state' : undefined}
                sorted={sort.key !== key ? undefined : sort.descending ? 'descending' : 'ascending'}
                onSort={() => setSort({ key, descending: sort.key === key && !sort.descending })}
              >
                {label}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <Fragment key={row.port}>
              <TableRow selected={row.port === selected} onClick={() => setSelected(row.port)}>
                <TableCell column="fit" header>
                  <span className="flex items-center gap-1">
                    <IconButton
                      size="sm"
                      label={`${row.port === open ? 'Hide' : 'Show'} connections for port ${row.port}`}
                      tooltip="Connections"
                      aria-expanded={row.port === open}
                      icon={row.port === open ? <ChevronDown /> : <ChevronRight />}
                      onClick={(event) => {
                        event.stopPropagation();
                        setOpen(row.port === open ? undefined : row.port);
                      }}
                    />
                    <Text mono>{row.port}</Text>
                  </span>
                </TableCell>
                <TableCell column="truncate">{row.address}</TableCell>
                <TableCell column="fit">{row.state}</TableCell>
                <TableCell column="truncate">
                  {row.process} (user {501})
                </TableCell>
                <TableCell column="fit" align="end">
                  {row.conns}
                </TableCell>
              </TableRow>
              {row.port === open && (
                <TableRow>
                  <TableCell colSpan={COLUMNS.length}>
                    <Table divided aria-label={`Connections for port ${row.port}`}>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Local address</TableHead>
                          <TableHead>Remote address</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {['127.0.0.1:52144', '127.0.0.1:52150'].map((remote) => (
                          <TableRow key={remote}>
                            <TableCell>127.0.0.1:{row.port}</TableCell>
                            <TableCell>{remote}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </TableCell>
                </TableRow>
              )}
            </Fragment>
          ))}
        </TableBody>
      </Table>
    </ScrollArea>
  );
}

const MODELS = [
  ['claude-opus-5-6', '1.24M', '62%', '$12.40'],
  ['gpt-6-codex', '640K', '32%', '–'],
  ['Unattributed', '120K', '6%', '–'],
];

export default function Tables() {
  return (
    <>
      <Heading level={3} id="models">
        In a page
      </Heading>
      <ScrollArea label="By model" axis="x">
        <Table divided aria-labelledby="models">
          <TableHeader>
            <TableRow>
              <TableHead>Model</TableHead>
              {['Tokens', 'Share', 'Reported cost'].map((label) => (
                <TableHead key={label} align="end" digits={7}>
                  {label}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {MODELS.map(([name, ...values]) => (
              <TableRow key={name}>
                <TableCell header>
                  <Text mono>{name}</Text>
                </TableCell>
                {values.map((value, index) => (
                  <TableCell key={index} align="end" digits={7}>
                    {value}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </ScrollArea>
      <Heading level={3}>In a scroll area, sorted, with columns that truncate</Heading>
      <Ports />
      <Heading level={3}>Rows</Heading>
      <Table aria-label="Row states">
        {(['rest', 'hover', 'pressed'] as const).map((state) => (
          <TableBody key={state} data-preview={state}>
            <TableRow onClick={() => {}}>
              <TableCell>{`Opens, ${state}`}</TableCell>
              <TableCell className="text-secondary">secondary</TableCell>
            </TableRow>
          </TableBody>
        ))}
        <TableBody>
          <TableRow selected>
            <TableCell>Selected</TableCell>
            <TableCell className="text-secondary">secondary</TableCell>
          </TableRow>
          <TableRow muted>
            <TableCell>Muted</TableCell>
            <TableCell>Out of scope</TableCell>
          </TableRow>
          <TableRow emphasized>
            <TableCell>Emphasized</TableCell>
            <TableCell>Session total</TableCell>
          </TableRow>
          <TableRow selected="inactive">
            <TableCell>Selected, with the keyboard elsewhere</TableCell>
            <TableCell className="text-secondary">secondary</TableCell>
          </TableRow>
        </TableBody>
      </Table>
    </>
  );
}
