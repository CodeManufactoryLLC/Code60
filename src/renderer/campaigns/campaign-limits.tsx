import {
  CAMPAIGN_AUTONOMY,
  CAMPAIGN_LIMITS,
  type CampaignAutonomy,
  type CampaignLimits,
} from "../../bridge/index.js";
import { Select, TextInput } from "../carbon/fields.js";

const AUTONOMY: Record<CampaignAutonomy, string> = {
  report: "Report only",
  pull_request: "Up to a pull request",
  merge: "Merge",
};

/** The limits as they are typed: hours, empty for no limit. */
export interface LimitsDraft {
  autonomy: CampaignAutonomy;
  hours: string;
}
export const limitsDraft = ({ autonomy, dailyMinutes }: CampaignLimits): LimitsDraft => ({
  autonomy,
  hours: dailyMinutes === null ? "" : String(Math.round(dailyMinutes / 6) / 10),
});
/** Undefined while the hours are not a number that can be saved. */
export function limitsOf({ autonomy, hours }: LimitsDraft): CampaignLimits | undefined {
  if (!hours.trim()) return { autonomy, dailyMinutes: null };
  const minutes = Math.round(Number(hours) * 60);
  return minutes >= 1 && minutes <= CAMPAIGN_LIMITS.dailyMinutes
    ? { autonomy, dailyMinutes: minutes }
    : undefined;
}

export function LimitFields({
  value,
  disabled,
  help = false,
  onChange,
}: {
  value: LimitsDraft;
  disabled: boolean;
  help?: boolean;
  onChange(value: LimitsDraft): void;
}) {
  return (
    <>
      <Select
        labelText="Agents may go without asking"
        value={value.autonomy}
        disabled={disabled}
        {...(help
          ? {
              helperText:
                "This covers Code60's own tools. An agent with a shell could still use your GitHub sign-in. Branch protection on GitHub is the firm way to stop a merge.",
            }
          : {})}
        onChange={(event) =>
          onChange({ ...value, autonomy: event.target.value as CampaignAutonomy })
        }
      >
        {CAMPAIGN_AUTONOMY.map((entry) => (
          <option key={entry} value={entry}>
            {AUTONOMY[entry]}
          </option>
        ))}
      </Select>
      <TextInput
        labelText="Agent hours per day"
        type="number"
        min={0.1}
        step={0.1}
        placeholder="No limit"
        value={value.hours}
        disabled={disabled}
        invalid={!limitsOf(value)}
        invalidText={`Enter up to ${CAMPAIGN_LIMITS.dailyMinutes / 60} hours, or leave it empty.`}
        onChange={(event) => onChange({ ...value, hours: event.target.value })}
      />
    </>
  );
}
