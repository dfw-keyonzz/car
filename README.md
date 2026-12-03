# Full Throttle

A browser-based Babylon.js street-racing game with free drive, stadium and rally races, a car store, and PeerJS multiplayer. Multiplayer rooms are hosted by the game server; the host simulates the race and shares car state with connected players. Public rooms appear in the lobby, while private rooms can only be joined with their invite code.

## Run locally

Use Node.js 20 or newer:

```sh
npm install
npm start
```

Open `http://localhost:3000`. Run `npm test` to test room creation, privacy, and capacity. The server serves the game, PeerJS signaling, and the room directory from the same origin. Rooms are held in memory and disappear when the server restarts or the host disconnects.

Open `http://localhost:3000/christmas.html` for the holiday theme and December advent calendar. Calendar credit rewards are saved per browser and only the current day's door (or an earlier unclaimed door) can be opened in December.

## Deploy for global play

Deploy this Node service on a publicly reachable host behind HTTPS. Configure the reverse proxy to forward normal HTTP requests and WebSocket upgrades for `/peerjs` to the Node process. Set `PEER_HOST` to the public DNS name, `PEER_PORT=443`, and `TRUST_PROXY=1` when TLS terminates at the proxy. Copy `.env.example` to `.env` and replace its example values, or set those variables in your hosting platform. Public room listings are local to one server process; use a single instance unless room storage and signaling are deliberately shared.

PeerJS uses direct WebRTC data channels when possible. For players behind restrictive NATs, configure a reachable coturn server with the TURN REST shared secret enabled:

```sh
TURN_URLS=turn:turn.example.com:3478?transport=udp,turn:turn.example.com:3478?transport=tcp
TURN_SECRET=your-coturn-static-auth-secret
```

The game server issues short-lived TURN credentials. The TURN host must use the same shared secret and have its relay UDP port range open. Without TURN, players whose networks prohibit direct WebRTC connections may be unable to join.

## Gameplay

Cars have distinct speed, acceleration, handling, drift, and grip stats. Hold **Shift** while steering above 32 km/h to charge a drift; release to trigger a short speed boost. Drift charge drives tire sparks, smoke, skid trails, and procedural tire audio. Earn credits by finishing races and buy unlocked cars in the garage; ownership and credits are saved in the browser. The player vehicle loads from `assets/sport-coupe.obj` and falls back to the built-in model if the OBJ cannot be loaded.

Controls: **W/A/S/D** to drive, **Shift + steering** to drift, **1–4** or **C** to change camera, and **Esc** to return to the garage. Touch controls include drift on touch screens. The local-only admin panel can grant credits, unlock cars, and toggle super speed; cheats do not affect online races. Live OpenStreetMap tiles need internet access; a generated city map remains available when tiles cannot load.
