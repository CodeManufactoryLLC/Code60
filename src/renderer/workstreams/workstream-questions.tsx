import { useEffect, useState } from "react";
import type { WorkstreamAnswer, WorkstreamFile, WorkstreamQuestion } from "../../bridge/index.js";
import { Button } from "../carbon/button.js";
import { Textarea } from "../carbon/textarea.js";
import { ChatMarkdown } from "../chat-markdown.js";
import { errorMessage } from "../error-message.js";
import { ErrorNotice } from "../error-notice.js";
import { fileName } from "./workstream-model.js";

/** What the Work Owner asks, at the end of its chat, with the file it is about (REQ-4.1). */
export function WorkstreamQuestions({
  questions,
  ...card
}: { questions: readonly WorkstreamQuestion[] } & CardProps) {
  return (
    <div className="workstream-questions">
      {questions.map((question) => (
        <QuestionCard key={question.id} question={question} {...card} />
      ))}
    </div>
  );
}

interface CardProps {
  readFile(path: string): Promise<WorkstreamFile>;
  openLink(link: { url: string }): Promise<boolean>;
  onOpenFile(path: string): void;
  onAnswer(question: WorkstreamQuestion, answer: WorkstreamAnswer, note: string): Promise<void>;
}

function QuestionCard({
  question,
  readFile,
  openLink,
  onOpenFile,
  onAnswer,
}: { question: WorkstreamQuestion } & CardProps) {
  const { path, digest } = question;
  const [file, setFile] = useState<WorkstreamFile>();
  const [asking, setAsking] = useState<"disagree" | "change">();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [read] = useState(() => readFile);
  useEffect(() => {
    if (!path) return;
    let current = true;
    read(path).then(
      (value) => current && setFile(value),
      (cause) => current && setError(errorMessage(cause)),
    );
    return () => {
      current = false;
    };
  }, [read, path]);
  const answer = async (choice: WorkstreamAnswer) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await onAnswer(question, choice, note.trim());
    } catch (cause) {
      setError(errorMessage(cause));
      setBusy(false);
    }
  };
  // The file can change after it was shown; an approval covers only the version that was shown.
  const changed = file !== undefined && digest !== undefined && file.digest !== digest;
  return (
    <section className="workstream-question" aria-label="Question from the Work Owner">
      <p className="workstream-question-text">{question.question}</p>
      {path && (
        <>
          <Button variant="quiet" className="small" onClick={() => onOpenFile(path)}>
            {fileName(path)}
          </Button>
          {changed ? (
            <ErrorNotice message="This file changed after it was shown. Open it to see it now. Approve covers the version that was shown." />
          ) : (
            file && (
              <div className="workstream-question-file">
                <ChatMarkdown text={file.text} openLink={openLink} />
              </div>
            )
          )}
        </>
      )}
      {asking && (
        <Textarea
          labelText={asking === "change" ? "What should change?" : "Why not?"}
          hideLabel={false}
          rows={3}
          maxLength={4_000}
          value={note}
          disabled={busy}
          onChange={(event) => setNote(event.target.value)}
        />
      )}
      {error && <ErrorNotice message={error} />}
      {/* A question without a file is answered in the message box below. */}
      {path && (
        <div className="workstream-question-actions">
          {asking ? (
            <>
              <Button
                variant="primary"
                className="small"
                disabled={busy || (asking === "change" && !note.trim())}
                onClick={() => void answer(asking)}
              >
                Send
              </Button>
              <Button
                variant="quiet"
                className="small"
                disabled={busy}
                onClick={() => setAsking(undefined)}
              >
                Back
              </Button>
            </>
          ) : (
            <>
              <Button
                variant="primary"
                className="small"
                disabled={busy}
                onClick={() => void answer("approve")}
              >
                Approve
              </Button>
              <Button
                variant="secondary"
                className="small"
                disabled={busy}
                onClick={() => setAsking("change")}
              >
                Request Changes
              </Button>
              <Button
                variant="quiet"
                className="small"
                disabled={busy}
                onClick={() => setAsking("disagree")}
              >
                Disagree
              </Button>
            </>
          )}
        </div>
      )}
    </section>
  );
}
