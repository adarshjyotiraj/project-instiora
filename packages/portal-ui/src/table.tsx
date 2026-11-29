import type { AcademicPage } from "@instiora/shared";
import { flexRender, getCoreRowModel, useReactTable, type ColumnDef } from "@tanstack/react-table";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button, EmptyState } from "./controls";

export function TablePage<T>({ data, columns, label, empty, onPage }: {
  data: AcademicPage<T>;
  columns: ColumnDef<T>[];
  label: string;
  empty: string;
  onPage: (page: number) => void;
}) {
  const table = useReactTable({ data: data.items, columns, getCoreRowModel: getCoreRowModel() });
  return (
    <div className="grid min-w-0 gap-3">
      {data.items.length ? (
        <div className="academic-table-scroll" tabIndex={0} role="region" aria-label={label}>
          <table className="academic-table">
            <caption className="sr-only">{label}</caption>
            <thead>
              {table.getHeaderGroups().map((group) => (
                <tr key={group.id}>
                  {group.headers.map((header) => (
                    <th key={header.id} scope="col">
                      {flexRender(header.column.columnDef.header, header.getContext())}
                    </th>
                  ))}
                </tr>
              ))}
            </thead>
            <tbody>
              {table.getRowModel().rows.map((row) => (
                <tr key={row.id}>
                  {row.getVisibleCells().map((cell) => (
                    <td key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <EmptyState>{empty}</EmptyState>}
      {(data.total > data.limit || data.page > 1) && (
        <nav aria-label={`${label} pagination`} className="academic-pagination">
          <p>Page {data.page} of {Math.max(1, Math.ceil(data.total / data.limit))}</p>
          <div className="flex gap-2">
            <Button variant="outline" disabled={data.page <= 1} onClick={() => onPage(data.page - 1)}>
              <ChevronLeft size={16} aria-hidden="true" />Previous
            </Button>
            <Button variant="outline" disabled={data.page * data.limit >= data.total} onClick={() => onPage(data.page + 1)}>
              Next<ChevronRight size={16} aria-hidden="true" />
            </Button>
          </div>
        </nav>
      )}
    </div>
  );
}
