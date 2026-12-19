import express from "express";
import http from "node:http";
import { WebSocketServer, type RawData } from "ws";
import { config } from "./config";
import { formatRoomForLog, RoomManager, sendJson, validateRoomId } from "./rooms";
import { isPlainObject, type ManagedSocket } from "./types";

const app = express();
app.disable("x-powered-by");

const roomManager = new RoomManager();
const connectionsByIp = new Map<string, number>();

app.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    uptime: process.uptime(),
    rooms: roomManager.totalRooms,
    clients: roomManager.totalClients,
  });
});

const httpServer = http.createServer(app);

const wss = new WebSocketServer({
  server: httpServer,
  maxPayload: config.maxPayloadBytes,
  perMessageDeflate: false,
  verifyClient: (info, callback) => {
    if (config.allowedOrigins.length === 0) {
      callback(true);
      return;
    }
    const origin = info.origin;
    if (origin && config.allowedOrigins.includes(origin)) {
      callback(true);
      return;
    }
    callback(false, 403, "Forbidden origin");
  },
});

if (process.env.NODE_ENV === "production" && config.allowedOrigins.length === 0) {
  console.warn(
    "Warning: ALLOWED_ORIGINS is not set in production; all WebSocket origins are accepted.",
  );
}

function getClientIp(req: http.IncomingMessage): string {
  if (config.trustProxy) {
    const forwarded = req.headers["x-forwarded-for"];
    const headerValue = Array.isArray(forwarded) ? forwarded[0] : forwarded;
    const firstIp = headerValue?.split(",")[0]?.trim();
    if (firstIp) return firstIp;
  }
  return req.socket.remoteAddress || "unknown";
}

function incrementIpCount(ip: string): number {
  const next = (connectionsByIp.get(ip) ?? 0) + 1;
  connectionsByIp.set(ip, next);
  return next;
}

function decrementIpCount(ip: string): void {
  const current = connectionsByIp.get(ip);
  if (current === undefined) return;
  if (current <= 1) {
    connectionsByIp.delete(ip);
  } else {
    connectionsByIp.set(ip, current - 1);
  }
}

function isRateLimited(ws: ManagedSocket, now: number): boolean {
  const cutoff = now - config.rateLimitWindowMs;
  while (ws.rateTimestamps.length > 0 && (ws.rateTimestamps[0] ?? 0) <= cutoff) {
    ws.rateTimestamps.shift();
  }
  if (ws.rateTimestamps.length >= config.rateLimitMaxMessages) {
    return true;
  }
  ws.rateTimestamps.push(now);
  return false;
}

function rawDataToString(data: RawData): string {
  if (typeof data === "string") return data;
  if (Buffer.isBuffer(data)) return data.toString("utf8");
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  return Buffer.from(data).toString("utf8");
}

// Ping/pong heartbeat to evict half-open connections
const heartbeatTimer = setInterval(() => {
  for (const client of wss.clients) {
    const ws = client as ManagedSocket;
    if (!ws.isAlive) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
}, config.heartbeatIntervalMs);

wss.on("error", (err) => {
  console.error("WebSocketServer error:", err.message);
});

wss.on("close", () => {
  clearInterval(heartbeatTimer);
});

wss.on("connection", (rawWs, req) => {
  const ws = rawWs as ManagedSocket;
  const clientIp = getClientIp(req);
  ws.isAlive = true;
  ws.rateTimestamps = [];
  ws.clientIp = clientIp;

  ws.on("error", (err) => {
    console.error(`WebSocket client error (${clientIp}):`, err.message);
  });

  ws.on("pong", () => {
    ws.isAlive = true;
  });

  // 1. Enforce per-IP connection limit
  const ipCount = incrementIpCount(clientIp);
  let releasedIp = false;
  const releaseIpOnce = () => {
    if (!releasedIp) {
      releasedIp = true;
      decrementIpCount(clientIp);
    }
  };

  if (ipCount > config.maxConnectionsPerIp) {
    releaseIpOnce();
    sendJson(ws, { type: "error", message: "Too many connections from this IP." });
    ws.close(1013, "Too many connections");
    return;
  }

  // 2. Parse and validate room ID using WHATWG URL API
  let rawRoom: string | null = null;
  try {
    const parsedUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    rawRoom = parsedUrl.searchParams.get("room");
  } catch {
    releaseIpOnce();
    sendJson(ws, { type: "error", message: "Invalid request URL." });
    ws.close(1008, "Invalid request URL");
    return;
  }

  const roomId = validateRoomId(rawRoom);
  if (!roomId) {
    releaseIpOnce();
    sendJson(ws, {
      type: "error",
      message: `Invalid room ID. Use 1-${config.maxRoomIdLength} alphanumeric, '_' or '-' characters.`,
    });
    ws.close(1008, "Invalid room ID");
    return;
  }

  // 3. Join room (enforces maxRooms, maxClientsPerRoom, unique labels)
  const joinResult = roomManager.join(roomId, ws);
  if (!joinResult.ok) {
    releaseIpOnce();
    sendJson(ws, { type: "error", message: joinResult.reason });
    ws.close(joinResult.code, joinResult.reason);
    return;
  }

  const { label, count } = joinResult;
  const logRoom = formatRoomForLog(roomId);
  console.log(`${label} joined Room: ${logRoom}. Total: ${count}`);

  // Send assigned label to this user and broadcast updated count to the room
  sendJson(ws, { type: "assign", label });
  roomManager.broadcast(roomId, { type: "user_count", count });

  // 4. Handle incoming messages
  ws.on("message", (data, isBinary) => {
    if (isBinary) {
      sendJson(ws, { type: "error", message: "Binary messages are not supported." });
      return;
    }

    if (isRateLimited(ws, Date.now())) {
      sendJson(ws, { type: "error", message: "Rate limit exceeded. Slow down." });
      return;
    }

    const rawMessage = rawDataToString(data);
    let msg: unknown = null;
    try {
      msg = JSON.parse(rawMessage);
    } catch {
      // Non-JSON payloads are expected for encrypted chat messages
    }

    if (isPlainObject(msg)) {
      // Handle "Disconnect All" (Panic Button)
      if (msg.type === "disconnect_all") {
        roomManager.closeRoom(roomId, "Session ended by user.", 1000);
        return;
      }

      // Handle Typing Status
      if (msg.type === "typing") {
        if (typeof msg.status !== "boolean") {
          sendJson(ws, { type: "error", message: "Invalid typing status." });
          return;
        }
        roomManager.broadcast(roomId, { type: "typing", status: msg.status, label }, ws);
        return;
      }
    }

    // Handle Chat Relay (broadcast to everyone in the room including sender)
    roomManager.broadcast(roomId, { type: "chat", label, message: rawMessage });
  });

  // 5. Cleanup on Close
  ws.on("close", () => {
    releaseIpOnce();
    const leaveResult = roomManager.leave(roomId, ws);
    if (!leaveResult.removed) return;

    console.log(`${leaveResult.label ?? label} left Room: ${logRoom}`);
    if (leaveResult.remainingCount > 0) {
      roomManager.broadcast(roomId, {
        type: "user_count",
        count: leaveResult.remainingCount,
      });
    }
  });
});

httpServer.on("error", (err) => {
  console.error("HTTP server error:", err.message);
  process.exitCode = 1;
});

httpServer.listen(config.port, () => {
  console.log(`Server is listening on port ${config.port}`);
});

// Graceful shutdown
let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}. Shutting down gracefully...`);

  clearInterval(heartbeatTimer);
  roomManager.closeAll("Server shutting down.", 1001);

  const forceExitTimer = setTimeout(() => {
    console.error("Forced shutdown after timeout.");
    process.exit(1);
  }, config.shutdownTimeoutMs);
  forceExitTimer.unref();

  wss.close(() => {
    httpServer.close((err) => {
      clearTimeout(forceExitTimer);
      if (err) {
        console.error("Error closing HTTP server:", err.message);
        process.exit(1);
      }
      process.exit(0);
    });
  });
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
