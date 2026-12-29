import { z } from "zod";
import {
  emptySessionState,
  modeControlSchema,
  type SessionCommand,
  type SessionState,
  sessionStateSchema,
  sessionValueSchema,
} from "../contracts/index.js";

const command = z.object({
  name: z
    .string()
    .max(64)
    .regex(/^[A-Za-z0-9][A-Za-z0-9:_.-]*$/),
  description: z.string().max(1024),
  input: z.object({ hint: z.string().max(256) }).nullish(),
});

function commands(value: unknown): SessionCommand[] {
  const result: SessionCommand[] = [];
  const seen = new Set<string>();
  if (!Array.isArray(value)) return result;
  for (const entry of value) {
    const parsed = command.safeParse(entry);
    if (!parsed.success || seen.has(parsed.data.name)) continue;
    const { name, description, input } = parsed.data;
    seen.add(name);
    result.push({ name, description, ...(input ? { hint: input.hint } : {}) });
    if (result.length === 256) break;
  }
  return result;
}

const label = z.string().min(1).max(1024);
const option = z.object({ value: sessionValueSchema, name: label });
const select = z.object({
  id: sessionValueSchema,
  name: label,
  category: sessionValueSchema.nullish(),
  type: z.literal("select"),
  currentValue: sessionValueSchema,
  options: z.union([
    z.array(option).max(512),
    z
      .array(
        z.object({ group: sessionValueSchema, name: label, options: z.array(option).max(512) }),
      )
      .max(32),
  ]),
});
const legacy = z.object({
  currentModeId: sessionValueSchema,
  availableModes: z
    .array(z.object({ id: sessionValueSchema, name: label }))
    .max(512)
    .refine((modes) => new Set(modes.map((mode) => mode.id)).size === modes.length),
});
const usage = sessionStateSchema.shape.usage.unwrap().omit({ reportedAt: true });
const info = z.object({
  title: z.string().max(1024).nullish(),
  updatedAt: z
    .string()
    .max(64)
    .refine((value) => !Number.isNaN(Date.parse(value)))
    .nullish(),
});

/** Only normalized, bounded protocol fields become display/control state. */
export class SessionStateTracker {
  state: SessionState = emptySessionState();
  private configPreferred = false;
  /** Time of the newest applied session info update, so replayed or late ones are dropped. */
  private lastInfoAt = Number.NEGATIVE_INFINITY;

  constructor(private readonly now = () => new Date().toISOString()) {}

  setup(response: { configOptions?: unknown; modes?: unknown }): void {
    // Supplied setup configuration takes precedence over early updates. Optional
    // absent v1 fields do not discard state already advertised by notification.
    if (response.configOptions != null) {
      this.configPreferred = true;
      this.state = { ...this.state, model: null, modes: null, settings: null };
      this.config(response.configOptions);
    } else if (!this.configPreferred) {
      const result = legacy.safeParse(response.modes);
      if (result.success)
        this.state = {
          ...this.state,
          modes: {
            source: "legacy",
            confirmed: true,
            reportedAt: this.now(),
            controls: [
              {
                id: "mode",
                name: "Mode",
                currentValue: result.data.currentModeId,
                options: result.data.availableModes.map((mode) => ({
                  value: mode.id,
                  name: mode.name,
                })),
              },
            ],
          },
        };
    }
  }

  update(update: { sessionUpdate: string; [key: string]: unknown }): void {
    if (update.sessionUpdate === "available_commands_update")
      this.state = { ...this.state, availableCommands: commands(update.availableCommands) };
    if (update.sessionUpdate === "config_option_update") this.config(update.configOptions);
    if (update.sessionUpdate === "usage_update") {
      const result = usage.safeParse(update);
      if (
        result.success &&
        (this.state.usage?.used !== result.data.used || this.state.usage?.size !== result.data.size)
      ) {
        this.state = { ...this.state, usage: { ...result.data, reportedAt: this.now() } };
      }
    }
    if (
      update.sessionUpdate === "current_mode_update" &&
      !this.configPreferred &&
      this.state.modes
    ) {
      const result = sessionValueSchema.safeParse(update.currentModeId);
      if (result.success) this.confirmLegacy(result.data);
    }
    if (update.sessionUpdate === "session_info_update") this.info(update);
  }

  private info(update: unknown): void {
    const result = info.safeParse(update);
    if (!result.success) return;
    // An update without a time is never treated as older.
    const at = result.data.updatedAt == null ? undefined : Date.parse(result.data.updatedAt);
    if (at !== undefined && at < this.lastInfoAt) return;
    if (at !== undefined) this.lastInfoAt = at;
    const previous = this.state.info;
    // A null or missing title is "no title from the agent": the current one stays.
    const title = result.data.title ?? previous?.title ?? null;
    const updatedAt = result.data.updatedAt ?? previous?.updatedAt ?? null;
    if (title === (previous?.title ?? null) && updatedAt === (previous?.updatedAt ?? null)) return;
    this.state = { ...this.state, info: { title, updatedAt, reportedAt: this.now() } };
  }

  confirmLegacy(value: string): void {
    const modes = this.state.modes;
    if (modes?.source !== "legacy") return;
    if (modes.confirmed && modes.controls[0]?.currentValue === value) return;
    this.state = {
      ...this.state,
      modes: {
        ...modes,
        confirmed: true,
        reportedAt: this.now(),
        controls: modes.controls.map((control) => ({ ...control, currentValue: value })),
      },
    };
  }

  unconfirmed(): void {
    if (this.state.modes)
      this.state = {
        ...this.state,
        modes: { ...this.state.modes, confirmed: false },
      };
    if (this.state.settings)
      this.state = {
        ...this.state,
        settings: { ...this.state.settings, confirmed: false },
      };
  }

  config(value: unknown): void {
    if (!Array.isArray(value) || value.length > 128 || JSON.stringify(value).length > 256 * 1024)
      return;
    this.configPreferred = true;
    const controls = value.flatMap((item) => {
      const parsed = select.safeParse(item);
      if (!parsed.success) return [];
      const { options, ...rest } = parsed.data;
      const normalized = modeControlSchema.safeParse({
        ...rest,
        options: options.flatMap((item) =>
          "options" in item
            ? item.options.map((option) => ({ ...option, group: item.name, groupId: item.group }))
            : [item],
        ),
      });
      return normalized.success
        ? [{ ...normalized.data, category: rest.category ?? undefined }]
        : [];
    });
    const unique = controls.filter(
      (control) => controls.filter((item) => item.id === control.id).length === 1,
    );
    const model = unique.find((control) => control.category === "model");
    const nextModel = model
      ? {
          id: model.currentValue,
          name:
            model.options.find((option) => option.value === model.currentValue)?.name ??
            model.currentValue,
        }
      : null;
    const modes = unique
      .filter((control) => control.category === "mode")
      .slice(0, 32)
      .map(({ category: _, ...control }) => control);
    const settings = unique
      .filter((control) => control.category !== "mode")
      .slice(0, 32)
      .map(({ category, ...control }) =>
        category === undefined ? control : { ...control, category },
      );
    const previous = this.state;
    const sameSettings =
      previous.settings?.confirmed &&
      JSON.stringify(previous.settings.controls) === JSON.stringify(settings);
    const sameModel =
      previous.model?.id === nextModel?.id && previous.model?.name === nextModel?.name;
    const sameModes =
      previous.modes?.source === "config" &&
      previous.modes.confirmed &&
      JSON.stringify(previous.modes.controls) === JSON.stringify(modes);
    this.state = {
      ...previous,
      model: sameModel
        ? previous.model
        : nextModel
          ? { ...nextModel, reportedAt: this.now() }
          : null,
      modes:
        modes.length === 0
          ? null
          : sameModes
            ? previous.modes
            : {
                source: "config",
                controls: modes,
                confirmed: true,
                reportedAt: this.now(),
              },
      settings:
        settings.length === 0
          ? null
          : sameSettings
            ? previous.settings
            : { controls: settings, confirmed: true, reportedAt: this.now() },
    };
  }
}
