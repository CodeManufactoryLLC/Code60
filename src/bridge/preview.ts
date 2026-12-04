export interface PreviewPortEntry {
  port: number;
  /** Address that opens the preview; any browser on this computer can open it. */
  url: string;
}
export interface PreviewPorts {
  enabled: boolean;
  ports: PreviewPortEntry[];
}
