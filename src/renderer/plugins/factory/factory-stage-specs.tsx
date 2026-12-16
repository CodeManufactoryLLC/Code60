import { Layer, Search } from "@carbon/react";
import { useId, useState } from "react";
import { Modal } from "../../kit.js";
import { type LineGroup, lineSpecsMatching } from "./factory-line.js";

/**
 * Every spec of one stage in a dialog of a fixed height: a search by title above a list that
 * scrolls. A spec's title opens it on the Specs page and closes the dialog.
 */
export function FactoryStageSpecs({
  group,
  onOpenSpec,
  onClose,
}: {
  group: LineGroup;
  onOpenSpec(projectId: string, specId: string): void;
  onClose(): void;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const rows = lineSpecsMatching(group.rows, query);
  const total = group.rows.length;
  return (
    <Modal
      title={`${group.name} (${total})`}
      busy={false}
      passive
      size="sm"
      initialFocus="input"
      className="factory-stage-modal"
      closeLabel="Close"
      onClose={onClose}
    >
      <div className="factory-stage-search">
        <Layer>
          <Search
            id={`${id}-search`}
            size="lg"
            labelText={`Search ${group.name} specs by title`}
            placeholder="Search by title"
            closeButtonLabelText="Clear search"
            value={query}
            disabled={total === 0}
            onChange={(event) => setQuery(event.target.value)}
            onClear={() => setQuery("")}
          />
        </Layer>
      </div>
      <p className="sr-only" role="status" aria-live="polite">
        {query.trim() ? `${rows.length} of ${total} specs match.` : ""}
      </p>
      {rows.length === 0 ? (
        <p className="empty">{total === 0 ? `No specs in ${group.name}.` : "No specs match."}</p>
      ) : (
        <ul className="factory-stage-specs" aria-label={`${group.name} specs`}>
          {rows.map((row) => (
            <li key={`${row.projectId}:${row.specId}`}>
              <button
                type="button"
                className="factory-line-open"
                onClick={() => {
                  onClose();
                  onOpenSpec(row.projectId, row.specId);
                }}
              >
                {row.title}
              </button>
              <span className="factory-stage-project">{row.project}</span>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
