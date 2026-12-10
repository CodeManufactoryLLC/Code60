import { Suspense } from "react";
import { createRoot } from "react-dom/client";
import "../../src/renderer/style.css";
import "../../src/renderer/carbon/application.scss";
import MonacoDiff from "../../src/renderer/monaco-diff.js";

// Synthetic review content: one deleted and one inserted line, so both gutter signs render.
createRoot(document.getElementById("root") as HTMLElement).render(
  <div className="review-panel">
    <Suspense>
      <MonacoDiff
        address="fixture:diff"
        path="example.ts"
        original={"const kept = 1;\nconst removed = 2;\n"}
        modified={"const kept = 1;\nconst added = 3;\n"}
      />
    </Suspense>
  </div>,
);
