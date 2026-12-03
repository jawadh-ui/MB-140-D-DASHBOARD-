const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require("@firebase/rules-unit-testing");
const { test, before, after, beforeEach } = require("node:test");
const fs = require("node:fs");

let testEnv;
const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const ALICE_UID = "alice_mb140d_1";
const BOB_UID = "bob_mb140d_2";

const [emulatorHost, emulatorPortStr] = (
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085"
).split(":");
const emulatorPort = parseInt(emulatorPortStr, 10);

before(async () => {
  const rules = fs.readFileSync("./firestore.rules", "utf8");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: emulatorHost,
      port: emulatorPort,
    },
  });
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

beforeEach(async () => {
  if (testEnv) {
    await testEnv.clearFirestore();
  }
});

function buildProfilePayload(uid, now) {
  return {
    userId: uid,
    totalOdometerKm: 124.5,
    tripAKm: 14.2,
    tripBKm: 58.0,
    driveDurationSec: 1840,
    maxSpeedKmh: 96.4,
    speedUnit: "KMH",
    driveMode: "COMFORT",
    darkTheme: true,
    keepScreenOn: true,
    pitchOffsetDeg: 1.5,
    rollOffsetDeg: -0.4,
    pinnedPackages: ["com.google.android.apps.maps"],
    createdAt: now,
    updatedAt: now,
  };
}

function buildTripPayload(uid, now) {
  return {
    userId: uid,
    label: "Evening Highway Run",
    distanceKm: 24.6,
    durationSec: 1500,
    maxSpeedKmh: 104.2,
    avgSpeedKmh: 59.0,
    peakG: 0.42,
    createdAt: now,
    updatedAt: now,
  };
}

test("Unauthenticated users cannot read or write cockpit profiles or trips", async () => {
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  const past = new Date(Date.now() - 1000);

  await assertFails(unauthDb.collection("users").doc(ALICE_UID).get());
  await assertFails(
    unauthDb.collection("users").doc(ALICE_UID).set(buildProfilePayload(ALICE_UID, past))
  );
  await assertFails(
    unauthDb.collection("users").doc(ALICE_UID).collection("trips").get()
  );
});

test("Authenticated owner can create, update, and read own CockpitProfile and TripLog", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const created = new Date(Date.now() - 5000);

  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).set(buildProfilePayload(ALICE_UID, created))
  );

  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).update({
      tripAKm: 19.8,
      driveMode: "SPORT",
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  await assertSucceeds(
    aliceDb
      .collection("users")
      .doc(ALICE_UID)
      .collection("trips")
      .doc("trip_001")
      .set(buildTripPayload(ALICE_UID, created))
  );

  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).collection("trips").get()
  );
});

test("Rejects cross-user reads/writes, ghost fields, immutable createdAt mutation, and @DocumentId field", async () => {
  const created = new Date(Date.now() - 5000);
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await db.collection("users").doc(BOB_UID).set(buildProfilePayload(BOB_UID, created));
    await db
      .collection("users")
      .doc(BOB_UID)
      .collection("trips")
      .doc("bob_trip")
      .set(buildTripPayload(BOB_UID, created));
  });

  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();

  // Cross-user isolation
  await assertFails(aliceDb.collection("users").doc(BOB_UID).get());
  await assertFails(
    aliceDb.collection("users").doc(BOB_UID).update({ driveMode: "SPORT" })
  );
  await assertFails(
    aliceDb.collection("users").doc(BOB_UID).collection("trips").get()
  );

  // Ghost field & future timestamp rejection
  const ghostPayload = buildProfilePayload(ALICE_UID, created);
  ghostPayload.isAdmin = true;
  await assertFails(aliceDb.collection("users").doc(ALICE_UID).set(ghostPayload));

  const futureTrip = buildTripPayload(ALICE_UID, new Date(Date.now() + 120000));
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).collection("trips").doc("t2").set(futureTrip)
  );

  // Reject @DocumentId `id` field in TripLog write
  const idTrip = buildTripPayload(ALICE_UID, created);
  idTrip.id = "t3";
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).collection("trips").doc("t3").set(idTrip)
  );

  // Reject immutable createdAt modification
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).set(buildProfilePayload(ALICE_UID, created))
  );
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).update({
      createdAt: new Date(Date.now() - 1000),
      updatedAt: new Date(Date.now() - 500),
    })
  );
});
