import { z } from "zod";

z.config({ jitless: true });
export const webServerEnabledSchema = z.strictObject({ enabled: z.boolean() });
export const internetAccessSchema = z.union([
  z.strictObject({ enabled: z.literal(false) }),
  z.strictObject({
    enabled: z.literal(true),
    pairByEmail: z.literal(true).optional(),
    email: z
      .email()
      .max(254)
      .refine((email) => !/[,\s*]/.test(email)),
  }),
]);
export type InternetRequest = z.infer<typeof internetAccessSchema>;
export interface DesktopRequest {
  id: string;
  number: string;
}
export const desktopDecisionSchema = z.strictObject({ id: z.uuid(), allow: z.boolean() });
export type DesktopDecision = z.infer<typeof desktopDecisionSchema>;
export type InternetStatus =
  | { state: "disabled" | "starting" }
  | { state: "unavailable"; error: string }
  | {
      state: "listening";
      url: string;
      expiresAt: number;
      keyAvailable?: boolean;
      emailPairing?: "ready" | "used";
      approval?: DesktopRequest;
    };
export interface WebServerStatus {
  internet?: InternetStatus;
  enabled: boolean;
  state: "disabled" | "starting" | "listening" | "stopping" | "unavailable";
  url: string | null;
  error: string | null;
  canManage: boolean;
}
export interface WebServerCode {
  code: string;
  expiresAt: number;
}

/** Format of the backend's remembered LAN devices file, `lan-devices.json` (VER-4.1.1). */
export const LAN_DEVICES_FORMAT = 1;
export const LAN_DEVICE_LIMITS = {
  /** Remembered devices; pairing one more forgets the device unused the longest. */
  devices: 32,
  /** A device unused this long is forgotten. */
  idleMs: 30 * 24 * 60 * 60_000,
  labelLength: 80,
  fileBytes: 64 * 1024,
} as const;
const storedLanDeviceSchema = z.strictObject({
  id: z.uuid(),
  /** SHA-256 of the origin and the credential; the credential itself is never stored. */
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  origin: z.string().regex(/^http:\/\/[0-9.]{7,15}:[0-9]{1,5}$/),
  label: z.string().min(1).max(LAN_DEVICE_LIMITS.labelLength),
  pairedAt: z.number().int().nonnegative(),
  lastSeenAt: z.number().int().nonnegative(),
});
export type StoredLanDevice = z.infer<typeof storedLanDeviceSchema>;
export const lanDevicesFileSchema = z.strictObject({
  format: z.literal(LAN_DEVICES_FORMAT),
  devices: z.array(storedLanDeviceSchema).max(LAN_DEVICE_LIMITS.devices),
});
/** Server uses the same metadata and limits, with an independent installation binding. */
export const serverDevicesFileSchema = lanDevicesFileSchema.extend({
  binding: z.string().regex(/^[a-f0-9]{64}$/),
  devices: z
    .array(
      storedLanDeviceSchema.extend({
        origin: z.string().max(320).startsWith("https://"),
      }),
    )
    .max(LAN_DEVICE_LIMITS.devices),
});
export interface ServerDeviceList {
  devices: (LanDevice & { remembered: boolean })[];
  controller: string | null;
  error: string | null;
}
export type LanDevicesFile = z.infer<typeof lanDevicesFileSchema>;
/** A remembered device as the localhost Remote Access page shows it: no hash or credential. */
export interface LanDevice {
  id: string;
  label: string;
  origin: string;
  pairedAt: number;
  lastSeenAt: number;
  /** Tab sessions of this device that have not ended or expired; a closed tab keeps one. */
  sessions: number;
}
export interface LanDevices {
  devices: LanDevice[];
  /** Why remembered devices are unavailable, such as an unreadable file; null when they work. */
  error: string | null;
}
export const lanDeviceForgetSchema = z.union([
  z.strictObject({ id: z.uuid() }),
  z.strictObject({ all: z.literal(true) }),
]);
export type LanDeviceForget = z.infer<typeof lanDeviceForgetSchema>;
