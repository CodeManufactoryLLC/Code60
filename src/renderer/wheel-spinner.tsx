/**
 * Code60's one small loading mark: the wheel of the loading artwork (`piston-loader.tsx`) without
 * its pistons and with longer teeth, 16px wide. `carbon/_wheel-spinner.scss` draws and turns it, here
 * and on the rows and tabs of working agents. It is decorative; the text beside it says what is under
 * way.
 */
export function WheelSpinner() {
  return <span className="wheel-spinner" aria-hidden="true" />;
}

/** The wheel and what is loading, on one line. */
export function LoadingLine({ description }: { description: string }) {
  return (
    <div className="loading-line" aria-live="assertive">
      <WheelSpinner />
      <span>{description}</span>
    </div>
  );
}
