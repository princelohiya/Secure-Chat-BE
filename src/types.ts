import type { WebSocket } from "ws";

export interface ManagedSocket extends WebSocket {
  isAlive: boolean;
  rateTimestamps: number[];
  clientIp: string;
}

export type ServerMessage =
  | { type: "assign"; label: string }
  | { type: "user_count"; count: number }
  | { type: "typing"; status: boolean; label: string }
  | { type: "chat"; label: string; message: string }
  | { type: "server"; message: string }
  | { type: "error"; message: string };

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
