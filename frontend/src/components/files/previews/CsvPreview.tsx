import { Table, TableHeader, TableHead, TableBody, TableRow, TableCell } from '@/ui/Table';
import { Text } from '@/ui/Text';
import { useMemo } from 'react';
import Papa from 'papaparse';
import { useFileStore } from '@/state/fileStore';
import { Placeholder } from '../Placeholder';

export function CsvPreview() {
  const fileContent = useFileStore((s) => s.fileContent);

  const data = useMemo(() => {
    if (!fileContent) return { headers: [], rows: [] };
    const result = Papa.parse<string[]>(fileContent.content, {
      header: false,
      skipEmptyLines: true,
    });
    const rows = result.data;
    if (rows.length === 0) return { headers: [], rows: [] };
    return { headers: rows[0], rows: rows.slice(1) };
  }, [fileContent]);

  if (!data.headers.length) {
    return <Placeholder>Empty CSV file</Placeholder>;
  }

  return (
    <div className="relative overflow-auto">
      <Table divided aria-label="CSV">
        <TableHeader>
          <TableRow>
            {data.headers.map((h, i) => (
              <TableHead key={i} column="fit">
                {h}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {data.rows.slice(0, 500).map((row, i) => (
            <TableRow key={i}>
              {row.map((cell, j) => (
                <TableCell key={j} column="fit">
                  {cell}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {data.rows.length > 500 && (
        <Text as="div" variant="supporting" className="p-2 text-center">
          Showing first 500 of {data.rows.length} rows
        </Text>
      )}
    </div>
  );
}
