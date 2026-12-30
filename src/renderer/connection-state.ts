import { createContext, useContext } from "react";

export interface ConnectionState {
  connected: boolean;
  epoch: number;
  readOnly?: boolean;
}

const DEFAULT_CONNECTION_STATE: ConnectionState = { connected: true, epoch: 0 };

export const ConnectionStateContext = createContext<ConnectionState>(DEFAULT_CONNECTION_STATE);

export function useConnectionState(): ConnectionState {
  return useContext(ConnectionStateContext);
}
