"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const ws_1 = require("ws");
const http_1 = __importDefault(require("http"));
const url_1 = __importDefault(require("url"));
const app = (0, express_1.default)();
const httpServer = http_1.default.createServer(app);
// Use the http server instance
const wss = new ws_1.WebSocketServer({ server: httpServer });
const rooms = {};
httpServer.listen(8080, () => {
    console.log("Server is listening on port 8080");
});
wss.on("connection", function connection(ws, req) {
    // 1. Get Room ID from URL
    const parameters = url_1.default.parse(req.url || "", true);
    const roomId = parameters.query.room || "default";
    // 2. Initialize room if it doesn't exist
    if (!rooms[roomId]) {
        rooms[roomId] = [];
    }
    const activeRoom = rooms[roomId];
    // 3. Assign a Unique Label (Random 4-digit ID)
    const label = `User-${Math.floor(1000 + Math.random() * 9000)}`;
    activeRoom.push({ ws, label });
    console.log(`${label} joined Room: ${roomId}. Total: ${activeRoom.length}`);
    // Send the assigned label to the user
    ws.send(JSON.stringify({ type: "assign", label }));
    // Broadcast "User Count" update to everyone in the room
    broadcastToRoom(activeRoom, { type: "user_count", count: activeRoom.length });
    // 4. Handle Messages
    ws.on("message", function message(data) {
        let msg = null;
        try {
            msg = JSON.parse(data.toString());
        }
        catch (_a) {
            // If not JSON, it's likely an encrypted string
        }
        // Handle "Disconnect All" (Panic Button)
        if (msg && msg.type === "disconnect_all") {
            activeRoom.forEach(({ ws: clientWs }) => {
                if (clientWs.readyState === ws_1.WebSocket.OPEN) {
                    clientWs.send(JSON.stringify({
                        type: "server",
                        message: "Session ended by user.",
                    }));
                    clientWs.close();
                }
            });
            rooms[roomId] = []; // Clear room
            return;
        }
        // Handle Typing Status
        if (msg && msg.type === "typing") {
            activeRoom.forEach(({ ws: clientWs }) => {
                // Send typing status ONLY to others (not self)
                if (clientWs !== ws && clientWs.readyState === ws_1.WebSocket.OPEN) {
                    clientWs.send(JSON.stringify({ type: "typing", status: msg.status, label }));
                }
            });
            return;
        }
        // Handle Chat Relay (Broadcast to everyone including sender)
        activeRoom.forEach(({ ws: clientWs }) => {
            if (clientWs.readyState === ws_1.WebSocket.OPEN) {
                clientWs.send(JSON.stringify({
                    type: "chat",
                    label,
                    message: data.toString(), // Relays the Encrypted String
                }));
            }
        });
    });
    // 5. Cleanup on Close
    ws.on("close", () => {
        // Find the room array again (in case it was reset)
        const currentRoom = rooms[roomId];
        if (currentRoom) {
            const idx = currentRoom.findIndex((client) => client.ws === ws);
            if (idx !== -1) {
                currentRoom.splice(idx, 1);
                console.log(`${label} left Room: ${roomId}`);
                // Broadcast new user count if room is not empty
                if (currentRoom.length > 0) {
                    broadcastToRoom(currentRoom, {
                        type: "user_count",
                        count: currentRoom.length,
                    });
                }
                else {
                    delete rooms[roomId]; // Delete empty room to save memory
                }
            }
        }
    });
});
// Helper to send a message to everyone in a specific room
function broadcastToRoom(room, payload) {
    room.forEach(({ ws }) => {
        if (ws.readyState === ws_1.WebSocket.OPEN) {
            ws.send(JSON.stringify(payload));
        }
    });
}
