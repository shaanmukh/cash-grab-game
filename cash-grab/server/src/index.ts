import { Server, matchMaker } from "colyseus";
import { WebSocketTransport } from "@colyseus/ws-transport";
import express from "express";
import { createServer } from "http";
import { GameRoom } from "./rooms/GameRoom";

const app = express();
app.use(express.json());
app.use((_req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Headers", "Content-Type");
  next();
});

const httpServer = createServer(app);

const gameServer = new Server({
  transport: new WebSocketTransport({ server: httpServer }),
});

gameServer.define("game_room", GameRoom);

// Colyseus room IDs are long nanoids; the PRD wants a short human-shareable
// room code, so we resolve code -> roomId via this thin REST layer before
// the client calls colyseus.js's joinById().
app.post("/create-room", async (_req, res) => {
  const room = await matchMaker.createRoom("game_room", {});
  res.json({ roomId: room.roomId, code: (room.metadata as any)?.code });
});

app.get("/rooms/:code", async (req, res) => {
  const code = req.params.code.toUpperCase();
  const rooms = await matchMaker.query({ name: "game_room" });
  const match = rooms.find((r) => (r.metadata as any)?.code === code);
  if (!match) {
    res.status(404).json({ error: "Room not found" });
    return;
  }
  res.json({ roomId: match.roomId });
});

const PORT = Number(process.env.PORT) || 2567;
httpServer.listen(PORT, () => {
  console.log(`Cash Grab server running on port ${PORT}`);
});
