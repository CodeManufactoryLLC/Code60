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
import {
  Button as AppButton,
  ErrorNotice,
  formatDateTime,
  Icon,
  type Rectangle,
} from "../../kit.js";
import { LINE_FILTERS, type LineFilter, type LineGroup, type LineRow } from "./factory-line.js";

export type LineRead =
  | { state: "loading" }
  | { state: "failed"; error: string }
  | { state: "ready"; groups: readonly LineGroup[] };

/**
 * One stage of the line: its name, then a row for each spec with its project and, when the line
 * offers them, the spec's Actions.
 */
export function FactoryLineStage({
  group,
  onOpenSpec,
  onActions,
}: {
  group: LineGroup;
  onOpenSpec(projectId: string, specId: string): void;
  onActions?: ((row: LineRow, bounds: Rectangle) => void) | undefined;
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
              {onActions && <TableHeader scope="col">Actions</TableHeader>}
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
                {onActions && (
                  <TableCell>
                    <AppButton
                      variant="quiet"
                      className="small"
                      aria-label={`Actions for ${row.title}`}
                      onClick={(event) =>
                        onActions(row, event.currentTarget.getBoundingClientRect())
                      }
                    >
                      Actions
                      <Icon name="chevron--down" />
                    </AppButton>
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
    </section>
  );
}

/**
 * The line: every project's specs grouped by stage in line order, with a stage filter and New
 * spec. A spec's title opens it on the Specs page; its Actions change it in its project.
 */
export function FactoryLine({
  read,
  filter,
  onFilter,
  onOpenSpec,
  onActions,
  onNew,
  newDisabled = false,
  omitted = 0,
}: {
  read: LineRead;
  filter: LineFilter;
  onFilter(filter: LineFilter): void;
  onOpenSpec(projectId: string, specId: string): void;
  onActions?: ((row: LineRow, bounds: Rectangle) => void) | undefined;
  /** New spec; absent, the line offers none. */
  onNew?: (() => void) | undefined;
  newDisabled?: boolean;
  /** Projects whose specs the read left out, past its limit. */
  omitted?: number;
}) {
  const chosen = LINE_FILTERS.find((entry) => entry.id === filter) ?? LINE_FILTERS[0];
  return (
    <div className="factory-line">
      <div className="factory-line-toolbar">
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
        {onNew && (
          <AppButton variant="primary" disabled={newDisabled} onClick={onNew}>
            New spec
          </AppButton>
        )}
      </div>
      {read.state === "loading" && <p className="empty">Reading every project's specs…</p>}
      {read.state === "failed" && <ErrorNotice message={read.error} />}
      {omitted > 0 && (
        <p className="factory-line-omitted">
          {omitted === 1 ? "1 project" : `${omitted} projects`} with older specs
          {omitted === 1 ? " is" : " are"} not listed. Choose a project on the Projects page to see
          its specs.
        </p>
      )}
      {read.state === "ready" && read.groups.length === 0 && (
        <p className="empty">
          {filter === "all" ? "No specs yet." : `No specs in ${chosen?.name ?? "this stage"}.`}
        </p>
      )}
      {read.state === "ready" &&
        read.groups.map((group) => (
          <FactoryLineStage
            key={group.stage}
            group={group}
            onOpenSpec={onOpenSpec}
            onActions={onActions}
          />
        ))}
    </div>
  );
}
