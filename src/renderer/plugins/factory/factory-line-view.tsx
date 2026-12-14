import {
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
  PageTitle,
  type Rectangle,
} from "../../kit.js";
import type { LineGroup, LineRow } from "./factory-line.js";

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
      {group.rows.length === 0 && <p className="empty">No specs.</p>}
      {group.rows.length > 0 && (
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
      )}
    </section>
  );
}

/**
 * The line: every stage in line order with its specs from every project, and New spec in the
 * page's header. A spec's title opens it on the Specs page; its Actions change it in its project.
 */
export function FactoryLine({
  read,
  onOpenSpec,
  onActions,
  onNew,
  newDisabled = false,
  omitted = 0,
}: {
  read: LineRead;
  onOpenSpec(projectId: string, specId: string): void;
  onActions?: ((row: LineRow, bounds: Rectangle) => void) | undefined;
  /** New spec; absent, the line offers none. */
  onNew?: (() => void) | undefined;
  newDisabled?: boolean;
  /** Projects whose specs the read left out, past its limit. */
  omitted?: number;
}) {
  return (
    <div className="factory-line">
      <PageTitle
        page="factory"
        primaryAction={
          onNew && { id: "factory-new-spec", label: "New spec", disabled: newDisabled, run: onNew }
        }
      />
      {read.state === "loading" && <p className="empty">Reading every project's specs…</p>}
      {read.state === "failed" && <ErrorNotice message={read.error} />}
      {omitted > 0 && (
        <p className="factory-line-omitted">
          {omitted === 1 ? "1 project" : `${omitted} projects`} with older specs
          {omitted === 1 ? " is" : " are"} not listed. Choose a project on the Projects page to see
          its specs.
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
