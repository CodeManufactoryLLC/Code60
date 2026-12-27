import { useEffect, useState } from "react";
import type { CampaignAnswer, CampaignFile, CampaignQuestion } from "../../bridge/index.js";
import { Button } from "../carbon/button.js";
import { Textarea } from "../carbon/textarea.js";
import { ChatMarkdown } from "../chat-markdown.js";
import { errorMessage } from "../error-message.js";
import { ErrorNotice } from "../error-notice.js";
import { fileName } from "./campaign-model.js";

/** What the Work Owner asks, at the end of its chat, with the file it is about (REQ-4.1). */
export function CampaignQuestions({
  questions,
  ...card
}: { questions: readonly CampaignQuestion[] } & CardProps) {
  return (
    <div className="campaign-questions">
      {questions.map((question) => (
        <QuestionCard key={question.id} question={question} {...card} />
      ))}
    </div>
  );
}

interface CardProps {
  readFile(path: string): Promise<CampaignFile>;
  openLink(link: { url: string }): Promise<boolean>;
  onOpenFile(path: string): void;
  onAnswer(question: CampaignQuestion, answer: CampaignAnswer, note: string): Promise<void>;
}

/** One question, answered on its own card: a file is approved or not, any other is written. */
export function QuestionCard({
  question,
  readFile,
  openLink,
  onOpenFile,
  onAnswer,
}: { question: CampaignQuestion } & CardProps) {
  const { path, digest } = question;
  const [file, setFile] = useState<CampaignFile>();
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
  const answer = async (choice: CampaignAnswer) => {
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
    <section className="campaign-question" aria-label="Question from the Work Owner">
      <p className="campaign-question-text">{question.question}</p>
      {path && (
        <>
          <Button variant="quiet" className="small" onClick={() => onOpenFile(path)}>
            {fileName(path)}
          </Button>
          {changed ? (
            <ErrorNotice message="This file changed after it was shown. Open it to see it now. Approve covers the version that was shown." />
          ) : (
            file && (
              <div className="campaign-question-file">
                <ChatMarkdown text={file.text} openLink={openLink} />
              </div>
            )
          )}
        </>
      )}
      {!path && (
        <Textarea
          labelText="Your answer"
          hideLabel={false}
          rows={3}
          maxLength={4_000}
          value={note}
          disabled={busy}
          onChange={(event) => setNote(event.target.value)}
        />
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
      {/* Only this card answers the question; a message in the box below does not close it. */}
      {!path && (
        <div className="campaign-question-actions">
          <Button
            variant="primary"
            className="small"
            disabled={busy || !note.trim()}
            onClick={() => void answer("reply")}
          >
            Send answer
          </Button>
        </div>
      )}
      {path && (
        <div className="campaign-question-actions">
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
