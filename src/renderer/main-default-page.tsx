/**
 * What the Main Tab Area shows while no tab is open: the Code60 wordmark, in the splash's style,
 * with the application version beneath it. It is not a tab: it has no tab in the strip, cannot be
 * closed, and goes as soon as any tab opens.
 */
export function MainDefaultPage({ version }: { version: string | undefined }) {
  return (
    <section className="main-default-page" aria-label="No tab open">
      <div className="main-default-lockup">
        <p className="main-default-title">Code60</p>
        {version && <p className="main-default-version">{version}</p>}
      </div>
    </section>
  );
}
