import type { ReactNode } from "react";

export const PRIVACY_POLICY_URL =
  "https://github.com/CodeManufactoryLLC/Code60/blob/main/PRIVACY.md";

/**
 * What connecting a service shares and how to withdraw, shown before the user connects it so that
 * connecting is informed consent (Microsoft Store Policies 10.5.2; PRIVACY.md section 3). Inline
 * rather than behind a toggletip: the user needs it to decide (UX-4.2.2).
 */
export function SharingNotice({ id, children }: { id?: string | undefined; children: ReactNode }) {
  return (
    <p id={id} className="sharing-notice">
      {children}{" "}
      <a href={PRIVACY_POLICY_URL} target="_blank" rel="noopener noreferrer">
        Privacy policy
      </a>
    </p>
  );
}
