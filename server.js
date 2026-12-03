"use strict";

require("dotenv").config();

const crypto = require("node:crypto");
const http = require("node:http");
const path = require("node:path");
const express = require("express");
const { ExpressPeerServer } = require("peer");

const MAX_PLAYERS = 6;
const MEMBER_TIMEOUT_MS = 30_000;
const ROOM_CODE_LENGTH = 8;
const ROOM_CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

function createRoomCode(rooms) {
  let code;
  do {
    const bytes = crypto.randomBytes(ROOM_CODE_LENGTH);
    code = [...bytes].map(byte => ROOM_CODE_ALPHABET[byte % ROOM_CODE_ALPHABET.length]).join("");
  } while (rooms.has(code));
  return code;
}

function createToken() {
  return crypto.randomBytes(24).toString("base64url");
}

function cleanName(value) {
  if (typeof value !== "string") return "Street Racer";
  const name = value.replace(/[\u0000-\u001f\u007f<>]/g, "").trim().slice(0, 24);
  return name || "Street Racer";
}

function isValidPeerId(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 128 && /^[\w.-]+$/.test(value);
}

function describeRoom(room, includePrivateCode = false) {
  return {
    id: room.id,
    ...(includePrivateCode || room.visibility === "public" ? { code: room.id } : {}),
    name: room.name,
    visibility: room.visibility,
    track: room.track,
    status: room.status,
    players: room.members.size,
    maxPlayers: MAX_PLAYERS,
    members: [...room.members.values()].map(({ name }) => name)
  };
}

function createApp({ enablePeerServer = true } = {}) {
  const app = express();
  const rooms = new Map();
  app.disable("x-powered-by");
  if (process.env.TRUST_PROXY === "1") app.set("trust proxy", 1);
  app.use(express.json({ limit: "16kb" }));

  function pruneRooms(now = Date.now()) {
    for (const [id, room] of rooms) {
      for (const [token, member] of room.members) {
        if (now - member.lastSeen > MEMBER_TIMEOUT_MS) room.members.delete(token);
      }
      if (!room.members.has(room.hostToken)) rooms.delete(id);
    }
  }

  function findRoom(req, res) {
    const room = rooms.get(String(req.params.code || "").toUpperCase());
    if (!room) {
      res.status(404).json({ error: "Room not found or expired." });
      return null;
    }
    return room;
  }

  function findMember(room, token) {
    return typeof token === "string" ? room.members.get(token) : null;
  }

  function buildIceServers() {
    const stunUrls = (process.env.STUN_URLS || "stun:stun.l.google.com:19302")
      .split(",").map(url => url.trim()).filter(Boolean);
    const iceServers = [{ urls: stunUrls }];
    const turnUrls = (process.env.TURN_URLS || "").split(",").map(url => url.trim()).filter(Boolean);
    const turnSecret = process.env.TURN_SECRET;
    if (turnUrls.length && turnSecret) {
      const expiry = Math.floor(Date.now() / 1000) + 3600;
      const username = `${expiry}:full-throttle`;
      const credential = crypto.createHmac("sha1", turnSecret).update(username).digest("base64");
      iceServers.push({ urls: turnUrls, username, credential });
    } else if (turnUrls.length || turnSecret) {
      console.error("TURN_URLS and TURN_SECRET must both be configured; TURN relay is disabled.");
    }
    return iceServers;
  }

  app.get("/api/health", (_req, res) => res.json({ ok: true }));
  app.get("/api/config", (req, res) => {
    const secure = req.secure;
    const configuredPort = Number(process.env.PEER_PORT);
    res.json({
      peer: {
        host: process.env.PEER_HOST || req.hostname,
        port: Number.isInteger(configuredPort) && configuredPort > 0 ? configuredPort : secure ? 443 : req.socket.localPort,
        path: "/peerjs",
        secure
      },
      iceServers: buildIceServers()
    });
  });

  app.get("/api/rooms", (req, res) => {
    pruneRooms();
    const publicRooms = [...rooms.values()]
      .filter(room => room.visibility === "public" && room.status === "waiting" && room.members.size < MAX_PLAYERS)
      .map(room => describeRoom(room));
    res.set("Cache-Control", "no-store").json({ rooms: publicRooms });
  });

  app.post("/api/rooms", (req, res) => {
    const { visibility, track, peerId } = req.body || {};
    if (!["public", "private"].includes(visibility)) return res.status(400).json({ error: "Choose a public or private room." });
    if (!["stadium", "rally"].includes(track)) return res.status(400).json({ error: "Choose a valid race track." });
    if (!isValidPeerId(peerId)) return res.status(400).json({ error: "A valid PeerJS ID is required." });
    pruneRooms();

    const id = createRoomCode(rooms);
    const hostToken = createToken();
    const now = Date.now();
    const room = {
      id,
      name: `${cleanName(req.body.name)}'s race`,
      visibility,
      track,
      status: "waiting",
      hostToken,
      members: new Map([[hostToken, { peerId, name: cleanName(req.body.name), lastSeen: now }]])
    };
    rooms.set(id, room);
    res.status(201).json({ room: describeRoom(room, true), token: hostToken, hostPeerId: peerId });
  });

  app.get("/api/rooms/:code", (req, res) => {
    pruneRooms();
    const room = findRoom(req, res);
    if (room) {
      const isHost = req.get("authorization") === `Bearer ${room.hostToken}`;
      res.set("Cache-Control", "no-store").json({
        room: describeRoom(room, true),
        hostPeerId: room.members.get(room.hostToken).peerId,
        ...(isHost ? { membersWithPeerIds: [...room.members.values()].map(({ peerId, name }) => ({ peerId, name })) } : {})
      });
    }
  });

  app.post("/api/rooms/:code/join", (req, res) => {
    pruneRooms();
    const room = findRoom(req, res);
    if (!room) return;
    if (room.status !== "waiting") return res.status(409).json({ error: "This race is already in progress." });
    if (room.members.size >= MAX_PLAYERS) return res.status(409).json({ error: "This room is full." });
    if (!isValidPeerId(req.body?.peerId)) return res.status(400).json({ error: "A valid PeerJS ID is required." });
    if ([...room.members.values()].some(member => member.peerId === req.body.peerId)) {
      return res.status(409).json({ error: "That PeerJS ID is already in this room." });
    }
    const token = createToken();
    room.members.set(token, {
      peerId: req.body.peerId,
      name: cleanName(req.body.name),
      lastSeen: Date.now()
    });
    res.status(201).json({
      room: describeRoom(room, true),
      token,
      hostPeerId: room.members.get(room.hostToken).peerId
    });
  });

  app.post("/api/rooms/:code/heartbeat", (req, res) => {
    const room = findRoom(req, res);
    if (!room) return;
    const member = findMember(room, req.body?.token);
    if (!member) return res.status(403).json({ error: "Room membership has expired." });
    member.lastSeen = Date.now();
    res.json({ ok: true });
  });

  app.post("/api/rooms/:code/state", (req, res) => {
    const room = findRoom(req, res);
    if (!room) return;
    if (req.body?.token !== room.hostToken) return res.status(403).json({ error: "Only the room host can change race status." });
    if (!["waiting", "playing"].includes(req.body?.status)) return res.status(400).json({ error: "Invalid room status." });
    room.status = req.body.status;
    res.json({ room: describeRoom(room, true) });
  });

  app.post("/api/rooms/:code/leave", (req, res) => {
    const room = findRoom(req, res);
    if (!room) return;
    const token = req.body?.token;
    if (!findMember(room, token)) return res.status(403).json({ error: "Room membership has expired." });
    if (token === room.hostToken) rooms.delete(room.id);
    else room.members.delete(token);
    res.json({ ok: true });
  });

  app.get("/", (_req, res) => res.sendFile(path.join(__dirname, "index.html")));
  app.get(["/christmas", "/christmas.html"], (_req, res) => res.sendFile(path.join(__dirname, "christmas.html")));
  app.use("/assets", express.static(path.join(__dirname, "assets"), { fallthrough: false, maxAge: "1d" }));

  app.use((err, _req, res, _next) => {
    console.error("Request failed:", err.message);
    if (res.headersSent) return;
    res.status(err.status || 500).json({ error: err.status ? err.message : "The server could not complete that request." });
  });

  const server = http.createServer(app);
  if (enablePeerServer) {
    app.use("/peerjs", ExpressPeerServer(server, {
      path: "/",
      proxied: true,
      allow_discovery: false,
      alive_timeout: 60_000
    }));
  }
  return { app, server, pruneRooms };
}

if (require.main === module) {
  const { server, pruneRooms } = createApp();
  const cleanup = setInterval(pruneRooms, 10_000);
  cleanup.unref();
  const port = Number(process.env.PORT) || 3000;
  server.listen(port, "0.0.0.0", () => console.log(`Full Throttle multiplayer listening on port ${port}`));
}

module.exports = { createApp };
