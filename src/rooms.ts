import crypto from "node:crypto";
import { WebSocket } from "ws";
import { config } from "./config";
import type { ManagedSocket, ServerMessage } from "./types";

const ROOM_ID_CHARS = /^[a-zA-Z0-9_-]+$/;

export type JoinResult =
  | { ok: true; label: string; count: number }
  | { ok: false; code: number; reason: string };

export interface LeaveResult {
  removed: boolean;
  remainingCount: number;
  label?: string;
}

export function validateRoomId(raw: string | null): string | null {
  if (raw === null) return "default";
  const trimmed = raw.trim();
  if (trimmed.length === 0) return "default";
  if (trimmed.length > config.maxRoomIdLength) return null;
  if (!ROOM_ID_CHARS.test(trimmed)) return null;
  return trimmed;
}

export function formatRoomForLog(roomId: string): string {
  if (!config.hashRoomIdsInLogs) return roomId;
  const digest = crypto.createHash("sha256").update(roomId).digest("hex").slice(0, 10);
  return `room#${digest}`;
}

export function sendJson(ws: WebSocket, payload: ServerMessage): void {
  if (ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify(payload), (err) => {
    if (err) {
      console.error("WebSocket send error:", err.message);
    }
  });
}

export class RoomManager {
  // Map avoids prototype pollution (__proto__, constructor, toString) and gives O(1) add/delete.
  private readonly rooms = new Map<string, Map<ManagedSocket, string>>();

  get totalRooms(): number {
    return this.rooms.size;
  }

  get totalClients(): number {
    let total = 0;
    for (const room of this.rooms.values()) {
      total += room.size;
    }
    return total;
  }

  join(roomId: string, ws: ManagedSocket): JoinResult {
    let room = this.rooms.get(roomId);
    if (!room) {
      if (this.rooms.size >= config.maxRooms) {
        return { ok: false, code: 1013, reason: "Server room limit reached." };
      }
      room = new Map<ManagedSocket, string>();
      this.rooms.set(roomId, room);
    }

    if (room.size >= config.maxClientsPerRoom) {
      return { ok: false, code: 1013, reason: "Room is full." };
    }

    const label = this.generateUniqueLabel(room);
    room.set(ws, label);
    return { ok: true, label, count: room.size };
  }

  leave(roomId: string, ws: ManagedSocket): LeaveResult {
    const room = this.rooms.get(roomId);
    if (!room) {
      return { removed: false, remainingCount: 0 };
    }

    const label = room.get(ws);
    if (label === undefined) {
      return { removed: false, remainingCount: room.size };
    }

    room.delete(ws);
    if (room.size === 0) {
      this.rooms.delete(roomId);
      return { removed: true, remainingCount: 0, label };
    }

    return { removed: true, remainingCount: room.size, label };
  }

  broadcast(roomId: string, payload: ServerMessage, exclude?: ManagedSocket): void {
    const room = this.rooms.get(roomId);
    if (!room) return;

    const serialized = JSON.stringify(payload);
    for (const clientWs of room.keys()) {
      if (clientWs === exclude) continue;
      if (clientWs.readyState !== WebSocket.OPEN) continue;

      if (clientWs.bufferedAmount > config.maxBufferedBytes) {
        clientWs.close(1013, "Client buffer overflow");
        continue;
      }

      clientWs.send(serialized, (err) => {
        if (err) {
          console.error("WebSocket send error:", err.message);
        }
      });
    }
  }

  closeRoom(roomId: string, message: string, code = 1000): void {
    const room = this.rooms.get(roomId);
    if (!room) return;

    // Delete before closing so close handlers do not emit stale user_count updates.
    const sockets = Array.from(room.keys());
    this.rooms.delete(roomId);

    const payload = JSON.stringify({ type: "server", message } satisfies ServerMessage);
    for (const clientWs of sockets) {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(payload, (err) => {
          if (err) {
            console.error("WebSocket send error:", err.message);
          }
        });
        clientWs.close(code, message);
      } else if (clientWs.readyState === WebSocket.CONNECTING) {
        clientWs.terminate();
      }
    }
  }

  closeAll(message: string, code = 1001): void {
    for (const roomId of Array.from(this.rooms.keys())) {
      this.closeRoom(roomId, message, code);
    }
  }

  private generateUniqueLabel(room: Map<ManagedSocket, string>): string {
    const activeLabels = new Set(room.values());
    for (let attempt = 0; attempt < 20; attempt++) {
      const candidate = `User-${crypto.randomInt(1000, 10000)}`;
      if (!activeLabels.has(candidate)) {
        return candidate;
      }
    }
    return `User-${crypto.randomBytes(4).toString("hex")}`;
  }
}
