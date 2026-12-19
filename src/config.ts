import "dotenv/config";

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export const config = {
  port: parsePositiveInt(process.env.PORT, 8080),
  allowedOrigins: process.env.ALLOWED_ORIGINS
    ? process.env.ALLOWED_ORIGINS.split(",")
        .map((origin) => origin.trim())
        .filter(Boolean)
    : [],
  maxPayloadBytes: parsePositiveInt(process.env.MAX_PAYLOAD_BYTES, 64 * 1024),
  maxRooms: parsePositiveInt(process.env.MAX_ROOMS, 1_000),
  maxClientsPerRoom: parsePositiveInt(process.env.MAX_CLIENTS_PER_ROOM, 50),
  maxConnectionsPerIp: parsePositiveInt(process.env.MAX_CONNECTIONS_PER_IP, 20),
  maxRoomIdLength: parsePositiveInt(process.env.MAX_ROOM_ID_LENGTH, 64),
  heartbeatIntervalMs: parsePositiveInt(process.env.HEARTBEAT_INTERVAL_MS, 30_000),
  rateLimitMaxMessages: parsePositiveInt(process.env.RATE_LIMIT_MAX_MESSAGES, 30),
  rateLimitWindowMs: parsePositiveInt(process.env.RATE_LIMIT_WINDOW_MS, 10_000),
  maxBufferedBytes: parsePositiveInt(process.env.MAX_BUFFERED_BYTES, 512 * 1024),
  shutdownTimeoutMs: parsePositiveInt(process.env.SHUTDOWN_TIMEOUT_MS, 5_000),
  trustProxy: process.env.TRUST_PROXY === "true",
  hashRoomIdsInLogs: process.env.NODE_ENV === "production",
} as const;
