"use strict";

const { after, before, test } = require("node:test");
const assert = require("node:assert/strict");
const { createApp } = require("../server");

let server;
let baseUrl;

before(async () => {
  ({ server } = createApp({ enablePeerServer: false }));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

async function request(path, method = "GET", body, token) {
  const headers = {};
  if (body) headers["content-type"] = "application/json";
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: response.status, data: await response.json() };
}

test("Christmas event page serves the holiday game wrapper", async () => {
  const response = await fetch(`${baseUrl}/christmas.html`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /text\/html/);
  const holidayHtml = await response.text();
  assert.match(holidayHtml, /Holiday Advent Garage/);
  assert.match(holidayHtml, /src="\/\?christmas=1"/);

  const gameResponse = await fetch(`${baseUrl}/?christmas=1`);
  assert.equal(gameResponse.status, 200);
  assert.match(await gameResponse.text(), /id="renderCanvas"/);
});

test("public rooms are listed with capacity and track metadata", async () => {
  const created = await request("/api/rooms", "POST", {
    visibility: "public",
    track: "rally",
    peerId: "host-peer",
    name: "Racer"
  });
  assert.equal(created.status, 201);
  assert.equal(created.data.room.visibility, "public");
  assert.equal(created.data.room.players, 1);
  assert.equal(created.data.room.maxPlayers, 6);

  const listed = await request("/api/rooms");
  assert.equal(listed.status, 200);
  assert.equal(listed.data.rooms.some(room => room.id === created.data.room.id), true);
  assert.equal(listed.data.rooms[0].track, "rally");
});

test("private rooms stay unlisted and only the host can start them", async () => {
  const created = await request("/api/rooms", "POST", {
    visibility: "private",
    track: "stadium",
    peerId: "private-host",
    name: "Host"
  });
  const code = created.data.room.code;
  assert.equal(created.status, 201);
  assert.equal((await request("/api/rooms")).data.rooms.some(room => room.id === code), false);

  const joined = await request(`/api/rooms/${code}/join`, "POST", { peerId: "guest-peer", name: "Guest" });
  assert.equal(joined.status, 201);
  assert.equal(joined.data.room.players, 2);
  const guestView = await request(`/api/rooms/${code}`);
  assert.equal(guestView.data.membersWithPeerIds, undefined);
  const hostView = await request(`/api/rooms/${code}`, "GET", null, created.data.token);
  assert.deepEqual(hostView.data.membersWithPeerIds.map(member => member.peerId), ["private-host", "guest-peer"]);

  const denied = await request(`/api/rooms/${code}/state`, "POST", { token: joined.data.token, status: "playing" });
  assert.equal(denied.status, 403);
  const started = await request(`/api/rooms/${code}/state`, "POST", { token: created.data.token, status: "playing" });
  assert.equal(started.status, 200);
  const lateJoin = await request(`/api/rooms/${code}/join`, "POST", { peerId: "late-peer" });
  assert.equal(lateJoin.status, 409);

  const removed = await request(`/api/rooms/${code}/leave`, "POST", { token: created.data.token });
  assert.equal(removed.status, 200);
  assert.equal((await request(`/api/rooms/${code}`)).status, 404);
});

test("rooms reject players beyond the six-driver limit", async () => {
  const created = await request("/api/rooms", "POST", {
    visibility: "public",
    track: "stadium",
    peerId: "capacity-host",
    name: "Host"
  });
  for (let index = 2; index <= 6; index++) {
    const joined = await request(`/api/rooms/${created.data.room.id}/join`, "POST", { peerId: `guest-${index}` });
    assert.equal(joined.status, 201);
  }
  const full = await request(`/api/rooms/${created.data.room.id}/join`, "POST", { peerId: "seventh-player" });
  assert.equal(full.status, 409);
  assert.equal(full.data.error, "This room is full.");
});
