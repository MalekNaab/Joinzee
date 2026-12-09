// Local end-to-end check of auth and ownership rules.
// Starts an in-memory MongoDB and the real server, then calls
// the API over HTTP. Never touches the live database or API.
//
//   npm run test:auth

const { spawn, spawnSync } = require("child_process");
const path = require("path");
const { MongoMemoryServer } = require("mongodb-memory-server");
const mongoose = require("mongoose");

const SERVER_ENTRY = path.join(__dirname, "..", "src", "server.js");
const PORT = 5099;
const BASE = `http://127.0.0.1:${PORT}`;

let passed = 0;
let failed = 0;

function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${detail ? ` -> ${detail}` : ""}`);
  }
}

async function api(method, route, { body, token } = {}) {
  const headers = { "Content-Type": "application/json" };

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const response = await fetch(`${BASE}${route}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  let data = null;

  try {
    data = await response.json();
  } catch {
    data = null;
  }

  return { status: response.status, data };
}

async function waitForServer() {
  for (let i = 0; i < 50; i += 1) {
    try {
      const response = await fetch(`${BASE}/api/health`);
      if (response.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("Server did not start");
}

async function main() {
  // 1. Production refuses to start without JWT_SECRET.
  const refused = spawnSync(process.execPath, [SERVER_ENTRY], {
    env: {
      ...process.env,
      NODE_ENV: "production",
      JWT_SECRET: "",
      MONGODB_URI: "mongodb://127.0.0.1:1/unused",
      PORT: String(PORT),
    },
    encoding: "utf8",
    timeout: 15000,
  });
  check(
    "production without JWT_SECRET exits with code 1",
    refused.status === 1 && /JWT_SECRET is not set/.test(refused.stderr),
    `status ${refused.status} stderr ${refused.stderr}`
  );

  const mongo = await MongoMemoryServer.create();
  const uri = mongo.getUri();

  // Legacy accounts with plain-text passwords, inserted with the raw
  // driver so no hook runs (this is what the live database holds).
  await mongoose.connect(uri, { dbName: "joinziie" });
  const db = mongoose.connection.db;
  await db.collection("users").insertOne({
    accountType: "parent",
    email: "legacy@test.com",
    password: "oldpass123",
    fullName: "Legacy Parent",
  });
  await db.collection("organisations").insertOne({
    accountType: "organisation",
    name: "Legacy Club",
    email: "legacy-org@test.com",
    password: "oldorgpass",
    verified: false,
    verificationStatus: "pending",
  });

  const server = spawn(process.execPath, [SERVER_ENTRY], {
    env: {
      ...process.env,
      NODE_ENV: "development",
      JWT_SECRET: "local-test-secret-local-test-secret-123456",
      MONGODB_URI: uri,
      PORT: String(PORT),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let serverLog = "";
  server.stdout.on("data", (chunk) => { serverLog += chunk; });
  server.stderr.on("data", (chunk) => { serverLog += chunk; });

  try {
    await waitForServer();

    console.log("\nRegister");
    const regUser = await api("POST", "/api/auth/register/user", {
      body: {
        accountType: "young_person",
        email: "  Jay@Test.com ",
        password: "secret-one",
        fullName: "Jay Test",
        _id: "64b000000000000000000001",
        createdAt: "2000-01-01",
        children: [{ name: "Kid", _id: "64b000000000000000000002", isAdmin: true }],
      },
    });
    check("register user returns 201", regUser.status === 201, JSON.stringify(regUser.data));
    check("register user returns a token", typeof regUser.data?.token === "string");
    check("register user hides password", regUser.data && !("password" in regUser.data));
    check("register user ignores client _id", regUser.data?._id !== "64b000000000000000000001");
    check("register user lowercases email", regUser.data?.email === "jay@test.com");
    const userA = regUser.data;

    const storedUser = await db.collection("users").findOne({ email: "jay@test.com" });
    check("stored user password is a bcrypt hash", /^\$2[aby]\$12\$/.test(storedUser?.password || ""), storedUser?.password);
    check("child subdocument kept only allowed fields", storedUser?.children?.[0] && !("isAdmin" in storedUser.children[0]));

    const regOrg = await api("POST", "/api/auth/register/organisation", {
      body: {
        name: "Club A",
        email: "a@club.com",
        password: "club-a-pass",
        verified: true,
        verificationStatus: "approved",
        accountType: "admin",
      },
    });
    check("register organisation returns 201 with token", regOrg.status === 201 && typeof regOrg.data?.token === "string", JSON.stringify(regOrg.data));
    check("register organisation cannot set verified", regOrg.data?.verified === false);
    check("register organisation cannot set verificationStatus", regOrg.data?.verificationStatus === "pending");
    check("register organisation cannot set accountType", regOrg.data?.accountType === "organisation");
    const orgA = regOrg.data;

    const regOrgB = await api("POST", "/api/auth/register/organisation", {
      body: { name: "Club B", email: "b@club.com", password: "club-b-pass" },
    });
    const orgB = regOrgB.data;

    const regUserB = await api("POST", "/api/auth/register/user", {
      body: { accountType: "parent", email: "sam@test.com", password: "secret-two", fullName: "Sam Test" },
    });
    const userB = regUserB.data;

    const dup = await api("POST", "/api/auth/register/user", {
      body: { accountType: "parent", email: "sam@test.com", password: "x", fullName: "Dup" },
    });
    check("duplicate email returns 409", dup.status === 409, `${dup.status}`);

    console.log("\nLogin (hashed)");
    const login = await api("POST", "/api/auth/login/user", {
      body: { email: "jay@test.com", password: "secret-one" },
    });
    check("login with hashed password returns 200 + token", login.status === 200 && typeof login.data?.token === "string", JSON.stringify(login.data));
    check("login response hides password", login.data && !("password" in login.data));
    check("login keeps account fields (fullName, _id)", login.data?.fullName === "Jay Test" && login.data?._id === userA._id);

    const wrong = await api("POST", "/api/auth/login/user", {
      body: { email: "jay@test.com", password: "nope" },
    });
    const unknown = await api("POST", "/api/auth/login/user", {
      body: { email: "nobody@test.com", password: "nope" },
    });
    check("wrong password returns 401", wrong.status === 401);
    check("unknown email returns 401", unknown.status === 401);
    check("wrong password and unknown email return identical bodies", JSON.stringify(wrong.data) === JSON.stringify(unknown.data), `${JSON.stringify(wrong.data)} vs ${JSON.stringify(unknown.data)}`);

    const injection = await api("POST", "/api/auth/login/user", {
      body: { email: { $ne: null }, password: { $ne: null } },
    });
    check("operator injection in login returns 401", injection.status === 401, `${injection.status}`);

    const orgLogin = await api("POST", "/api/auth/login/organisation", {
      body: { email: "a@club.com", password: "club-a-pass" },
    });
    check("organisation login returns 200 + token", orgLogin.status === 200 && typeof orgLogin.data?.token === "string");

    console.log("\nLogin (legacy plain text, migrated)");
    const legacyWrong = await api("POST", "/api/auth/login/user", {
      body: { email: "legacy@test.com", password: "oldpass12" },
    });
    check("legacy account with wrong password returns 401", legacyWrong.status === 401);
    const stillPlain = await db.collection("users").findOne({ email: "legacy@test.com" });
    check("legacy password untouched after failed login", stillPlain.password === "oldpass123");

    const legacy = await api("POST", "/api/auth/login/user", {
      body: { email: "legacy@test.com", password: "oldpass123" },
    });
    check("legacy plain-text login returns 200 + token", legacy.status === 200 && typeof legacy.data?.token === "string", JSON.stringify(legacy.data));
    check("legacy login response hides password", legacy.data && !("password" in legacy.data));
    const migrated = await db.collection("users").findOne({ email: "legacy@test.com" });
    check("legacy password is now a bcrypt hash", /^\$2[aby]\$/.test(migrated.password), migrated.password);
    const legacyAgain = await api("POST", "/api/auth/login/user", {
      body: { email: "legacy@test.com", password: "oldpass123" },
    });
    check("legacy account logs in again via bcrypt", legacyAgain.status === 200);

    const legacyOrg = await api("POST", "/api/auth/login/organisation", {
      body: { email: "legacy-org@test.com", password: "oldorgpass" },
    });
    const migratedOrg = await db.collection("organisations").findOne({ email: "legacy-org@test.com" });
    check("legacy organisation login returns 200 and is migrated", legacyOrg.status === 200 && /^\$2[aby]\$/.test(migratedOrg.password));

    console.log("\n401 without a token");
    const noToken = [
      ["POST", "/api/sessions", { title: "x" }],
      ["PUT", "/api/sessions/64b000000000000000000009", { title: "x" }],
      ["DELETE", "/api/sessions/64b000000000000000000009"],
      ["GET", `/api/bookings/user/${userA._id}`],
      ["GET", "/api/bookings/session/64b000000000000000000009"],
      ["POST", "/api/bookings", { sessionId: "64b000000000000000000009" }],
      ["PATCH", "/api/bookings/64b000000000000000000009/status", { status: "attended" }],
      ["DELETE", "/api/bookings/64b000000000000000000009"],
      ["GET", "/api/invitations"],
      ["GET", "/api/invitations/64b000000000000000000009"],
      ["POST", "/api/invitations", { email: "x@y.com" }],
      ["PATCH", "/api/invitations/64b000000000000000000009/accept", { email: "x@y.com" }],
      ["PATCH", "/api/invitations/64b000000000000000000009/decline", { email: "x@y.com" }],
      ["PATCH", "/api/invitations/64b000000000000000000009/cancel"],
      ["GET", `/api/member-details/${userA._id}`],
    ];
    for (const [method, route, body] of noToken) {
      const result = await api(method, route, { body });
      check(`${method} ${route} -> 401`, result.status === 401, `${result.status}`);
    }
    const badToken = await api("GET", "/api/invitations", { token: "not.a.jwt" });
    check("garbage token -> 401", badToken.status === 401);

    console.log("\nSessions and ownership");
    const userCreatesSession = await api("POST", "/api/sessions", {
      token: userA.token,
      body: { title: "Not allowed" },
    });
    check("user token cannot create a session (403)", userCreatesSession.status === 403);

    const spoofCreate = await api("POST", "/api/sessions", {
      token: orgA.token,
      body: { title: "Spoof", organisationId: orgB._id },
    });
    check("organisation cannot create a session for another organisation (403)", spoofCreate.status === 403);

    const created = await api("POST", "/api/sessions", {
      token: orgA.token,
      body: { title: "Open Mat", status: "published", capacity: 10, organisationId: orgA._id },
    });
    check("organisation creates its own session (201)", created.status === 201 && created.data?.organisationId === orgA._id, JSON.stringify(created.data));
    const sessionId = created.data?._id;

    const draft = await api("POST", "/api/sessions", {
      token: orgA.token,
      body: { title: "Secret draft" },
    });
    const draftId = draft.data?._id;

    const publicList = await api("GET", "/api/sessions");
    check("public session list works without a token", publicList.status === 200 && Array.isArray(publicList.data));
    check("public list hides drafts", !publicList.data.some((s) => s._id === draftId) && publicList.data.some((s) => s._id === sessionId));
    check("public list never includes organisation passwords", !JSON.stringify(publicList.data).includes("password"));
    const ownList = await api("GET", "/api/sessions", { token: orgA.token });
    check("owning organisation sees its own drafts", ownList.data.some((s) => s._id === draftId));
    const otherList = await api("GET", "/api/sessions", { token: orgB.token });
    check("other organisation does not see the draft", !otherList.data.some((s) => s._id === draftId));
    const draftPublic = await api("GET", `/api/sessions/${draftId}`);
    check("draft session by id is 404 for the public", draftPublic.status === 404);
    const draftOwner = await api("GET", `/api/sessions/${draftId}`, { token: orgA.token });
    check("draft session by id is 200 for its owner", draftOwner.status === 200);

    const otherUpdate = await api("PUT", `/api/sessions/${sessionId}`, {
      token: orgB.token,
      body: { title: "Hijacked" },
    });
    check("other organisation cannot update the session (403)", otherUpdate.status === 403, `${otherUpdate.status}`);
    const otherDelete = await api("DELETE", `/api/sessions/${sessionId}`, { token: orgB.token });
    check("other organisation cannot delete the session (403)", otherDelete.status === 403);

    const ownUpdate = await api("PUT", `/api/sessions/${sessionId}`, {
      token: orgA.token,
      body: { title: "Open Mat (updated)", organisationId: orgB._id },
    });
    check("owner updates session (200)", ownUpdate.status === 200 && ownUpdate.data?.title === "Open Mat (updated)");
    check("update cannot move the session to another organisation", ownUpdate.data?.organisationId === orgA._id);

    console.log("\nBookings and ownership");
    const spoofBooking = await api("POST", "/api/bookings", {
      token: userA.token,
      body: { sessionId, userId: userB._id },
    });
    check("user cannot book for another user (403)", spoofBooking.status === 403);
    const booking = await api("POST", "/api/bookings", {
      token: userA.token,
      body: { sessionId, userId: userA._id },
    });
    check("user books for themselves (201)", booking.status === 201, JSON.stringify(booking.data));
    const bookingId = booking.data?._id;

    const ownBookings = await api("GET", `/api/bookings/user/${userA._id}`, { token: userA.token });
    check("user lists own bookings (200)", ownBookings.status === 200 && ownBookings.data.length === 1);
    const otherBookings = await api("GET", `/api/bookings/user/${userA._id}`, { token: userB.token });
    check("user cannot list another user's bookings (403)", otherBookings.status === 403);

    const attendeesOwner = await api("GET", `/api/bookings/session/${sessionId}`, { token: orgA.token });
    check("owning organisation sees attendees (200)", attendeesOwner.status === 200 && attendeesOwner.data.length === 1);
    const attendeesOther = await api("GET", `/api/bookings/session/${sessionId}`, { token: orgB.token });
    check("other organisation cannot see attendees (403)", attendeesOther.status === 403);

    const count = await api("GET", `/api/bookings/session/${sessionId}/count`);
    check("booking count stays public (200)", count.status === 200 && count.data?.booked === 1);

    const otherMark = await api("PATCH", `/api/bookings/${bookingId}/status`, {
      token: orgB.token,
      body: { status: "attended" },
    });
    check("other organisation cannot mark attendance (403)", otherMark.status === 403);
    const userMark = await api("PATCH", `/api/bookings/${bookingId}/status`, {
      token: userA.token,
      body: { status: "attended" },
    });
    check("user cannot mark own booking attended (403)", userMark.status === 403);
    const ownerMark = await api("PATCH", `/api/bookings/${bookingId}/status`, {
      token: orgA.token,
      body: { status: "attended" },
    });
    check("owning organisation marks attendance (200)", ownerMark.status === 200 && ownerMark.data?.status === "attended");

    const memberOwner = await api("GET", `/api/member-details/${userA._id}`, { token: orgA.token });
    check("owning organisation sees member details for its sessions", memberOwner.status === 200 && memberOwner.data?.stats?.totalBookings === 1);
    const memberOther = await api("GET", `/api/member-details/${userA._id}`, { token: orgB.token });
    check("other organisation sees no bookings for that member", memberOther.status === 200 && memberOther.data?.stats?.totalBookings === 0);
    const memberOtherUser = await api("GET", `/api/member-details/${userA._id}`, { token: userB.token });
    check("another user cannot see member details (403)", memberOtherUser.status === 403);

    const otherDeleteBooking = await api("DELETE", `/api/bookings/${bookingId}`, { token: userB.token });
    check("another user cannot delete the booking (403)", otherDeleteBooking.status === 403);

    console.log("\nInvitations and ownership");
    const invite = await api("POST", "/api/invitations", {
      token: orgA.token,
      body: { email: "jay@test.com", role: "participant" },
    });
    check("organisation creates invitation (201)", invite.status === 201 && invite.data?.invitation?.organisationId === orgA._id, JSON.stringify(invite.data));
    const invitationId = invite.data?.invitation?._id;

    const spoofInvite = await api("POST", "/api/invitations", {
      token: orgB.token,
      body: { email: "sam@test.com", organisationId: orgA._id },
    });
    check("organisation cannot invite on behalf of another (403)", spoofInvite.status === 403);

    const orgBList = await api("GET", "/api/invitations", { token: orgB.token });
    check("other organisation's list does not include it", orgBList.status === 200 && !orgBList.data.some((i) => i._id === invitationId));
    const orgBListSpoof = await api("GET", `/api/invitations?organisationId=${orgA._id}`, { token: orgB.token });
    check("other organisation cannot query by our organisationId (403)", orgBListSpoof.status === 403);
    const orgBOne = await api("GET", `/api/invitations/${invitationId}`, { token: orgB.token });
    check("other organisation cannot read the invitation (403)", orgBOne.status === 403);
    const orgBCancel = await api("PATCH", `/api/invitations/${invitationId}/cancel`, { token: orgB.token });
    check("other organisation cannot cancel the invitation (403)", orgBCancel.status === 403);

    const userBList = await api("GET", "/api/invitations?email=jay@test.com", { token: userB.token });
    check("user cannot list someone else's invitations (403)", userBList.status === 403);
    const userAList = await api("GET", "/api/invitations?email=jay@test.com&status=pending", { token: userA.token });
    check("invited user lists own invitations", userAList.status === 200 && userAList.data.some((i) => i._id === invitationId));

    const userBAccept = await api("PATCH", `/api/invitations/${invitationId}/accept`, {
      token: userB.token,
      body: { email: "jay@test.com", userId: userA._id },
    });
    check("another user cannot accept it even by sending the email (403)", userBAccept.status === 403);
    const orgAccept = await api("PATCH", `/api/invitations/${invitationId}/accept`, { token: orgA.token });
    check("organisation token cannot accept (403)", orgAccept.status === 403);
    const userAAccept = await api("PATCH", `/api/invitations/${invitationId}/accept`, {
      token: userA.token,
      body: { email: "jay@test.com", userId: userA._id },
    });
    check("invited user accepts (200)", userAAccept.status === 200 && userAAccept.data?.invitation?.acceptedByUserId === userA._id);

    const invite2 = await api("POST", "/api/invitations", {
      token: orgA.token,
      body: { email: "sam@test.com" },
    });
    const cancel = await api("PATCH", `/api/invitations/${invite2.data?.invitation?._id}/cancel`, { token: orgA.token });
    check("owning organisation cancels its invitation (200)", cancel.status === 200);

    const deleteSession = await api("DELETE", `/api/sessions/${sessionId}`, { token: orgA.token });
    check("owner deletes its session (200)", deleteSession.status === 200);
  } finally {
    server.kill();
    await mongoose.disconnect();
    await mongo.stop();
  }

  console.log(`\n${passed} passed, ${failed} failed`);

  if (failed > 0) {
    console.log("\nServer log:\n" + serverLog);
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
