import {
  Dropdown,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
} from "@carbon/react";
import { useId } from "react";
import { ErrorNotice, formatDateTime } from "../../kit.js";
import { LINE_FILTERS, type LineFilter, type LineGroup } from "./factory-line.js";

export type LineRead =
  | { state: "loading" }
  | { state: "failed"; error: string }
  | { state: "ready"; groups: readonly LineGroup[] };

/** One stage of the line: its name, then a row for each spec with its project. */
export function FactoryLineStage({
  group,
  onOpenSpec,
}: {
  group: LineGroup;
  onOpenSpec(projectId: string, specId: string): void;
}) {
  const heading = useId();
  return (
    <section className="factory-line-stage" aria-labelledby={heading}>
      <h2 id={heading}>{group.name}</h2>
      <TableContainer>
        <Table size="md" aria-labelledby={heading}>
          <TableHead>
            <TableRow>
              <TableHeader>Spec</TableHeader>
              <TableHeader>Project</TableHeader>
              <TableHeader>Updated</TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {group.rows.map((row) => (
              <TableRow key={`${row.projectId}:${row.specId}`}>
                <TableCell>
                  <button
                    type="button"
                    className="factory-line-open"
                    onClick={() => onOpenSpec(row.projectId, row.specId)}
                  >
                    {row.title}
                  </button>
                </TableCell>
                <TableCell>{row.project}</TableCell>
                <TableCell>{formatDateTime(row.updatedAt)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
    </section>
  );
}

/**
 * The line: every project's specs grouped by stage in line order, with a stage filter. A spec's
 * title opens it on the Specs page.
 */
export function FactoryLine({
  read,
  filter,
  onFilter,
  onOpenSpec,
}: {
  read: LineRead;
  filter: LineFilter;
  onFilter(filter: LineFilter): void;
  onOpenSpec(projectId: string, specId: string): void;
}) {
  const chosen = LINE_FILTERS.find((entry) => entry.id === filter) ?? LINE_FILTERS[0];
  return (
    <div className="factory-line">
      <Dropdown
        id="factory-line-stage"
        titleText="Stage"
        label="Stage"
        size="md"
        items={[...LINE_FILTERS]}
        itemToString={(item) => item?.name ?? ""}
        selectedItem={chosen}
        onChange={({ selectedItem }) => selectedItem && onFilter(selectedItem.id)}
      />
      {read.state === "loading" && <p className="empty">Reading every project's specs…</p>}
      {read.state === "failed" && <ErrorNotice message={read.error} />}
      {read.state === "ready" && read.groups.length === 0 && (
        <p className="empty">
          {filter === "all" ? "No specs yet." : `No specs in ${chosen?.name ?? "this stage"}.`}
        </p>
      )}
      {read.state === "ready" &&
        read.groups.map((group) => (
          <FactoryLineStage key={group.stage} group={group} onOpenSpec={onOpenSpec} />
        ))}
    </div>
  );
}
