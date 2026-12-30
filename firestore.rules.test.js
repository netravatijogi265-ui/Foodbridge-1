import { test, before, after, beforeEach } from "node:test";
import fs from "node:fs";
import {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails
} from "@firebase/rules-unit-testing";
import {
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  collection,
  writeBatch,
  serverTimestamp,
  Timestamp
} from "firebase/firestore";

const PROJECT_ID = "food-bridge-test";
const rules = fs.readFileSync("./firestore.rules", "utf8");

let testEnv;

const futureTs = (hours = 3) => Timestamp.fromMillis(Date.now() + hours * 3600000);
const pastTs = (mins = 30) => Timestamp.fromMillis(Date.now() - mins * 60000);

function validDonation(donorId = "donor1", name = "Sai Canteen", overrides = {}) {
  return {
    donorId,
    name,
    food: "Veg biryani",
    foodType: "veg",
    qty: 40,
    cookedAt: pastTs(30),
    addr: "Main Road Canteen",
    exp: futureTs(4),
    status: "available",
    claimedBy: "",
    by: "",
    created: serverTimestamp(),
    ...overrides
  };
}

async function seedUsersAndAdmin() {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, "admins", "admin1"), { note: "Owner" });
    await setDoc(doc(db, "users", "donor1"), {
      name: "Sai Canteen",
      role: "donor",
      createdAt: Timestamp.now()
    });
    await setDoc(doc(db, "users", "donor2"), {
      name: "Hostel Mess",
      role: "donor",
      createdAt: Timestamp.now()
    });
    await setDoc(doc(db, "users", "ngoApproved"), {
      name: "Hope Foundation",
      role: "ngo",
      createdAt: Timestamp.now()
    });
    await setDoc(doc(db, "approvals", "ngoApproved"), {
      status: "approved",
      reviewedBy: "admin1",
      reviewedAt: Timestamp.now()
    });
    await setDoc(doc(db, "users", "ngoApproved2"), {
      name: "Care Volunteers",
      role: "ngo",
      createdAt: Timestamp.now()
    });
    await setDoc(doc(db, "approvals", "ngoApproved2"), {
      status: "approved",
      reviewedBy: "admin1",
      reviewedAt: Timestamp.now()
    });
    await setDoc(doc(db, "users", "ngoPending"), {
      name: "New NGO",
      role: "ngo",
      createdAt: Timestamp.now()
    });
    await setDoc(doc(db, "users", "ngoRejected"), {
      name: "Rejected NGO",
      role: "ngo",
      createdAt: Timestamp.now()
    });
    await setDoc(doc(db, "approvals", "ngoRejected"), {
      status: "rejected",
      reviewedBy: "admin1",
      reviewedAt: Timestamp.now()
    });
  });
}

async function seedDonation(id = "d1", overrides = {}, phone = "919876543210") {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, "donations", id), {
      donorId: "donor1",
      name: "Sai Canteen",
      food: "Veg biryani",
      foodType: "veg",
      qty: 40,
      cookedAt: pastTs(30),
      addr: "Main Road Canteen",
      exp: futureTs(4),
      status: "available",
      claimedBy: "",
      by: "",
      created: pastTs(15),
      ...overrides
    });
    await setDoc(doc(db, "contacts", id), {
      donorId: overrides.donorId || "donor1",
      phone
    });
  });
}

before(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules }
  });
});

beforeEach(async () => {
  await testEnv.clearFirestore();
  await seedUsersAndAdmin();
});

after(async () => {
  await testEnv.cleanup();
});

// ---------- Default deny & unauthenticated ----------
test("unauthenticated users cannot read or write any collection", async () => {
  await seedDonation();
  const db = testEnv.unauthenticatedContext().firestore();
  await assertFails(getDocs(collection(db, "donations")));
  await assertFails(getDoc(doc(db, "donations", "d1")));
  await assertFails(getDoc(doc(db, "contacts", "d1")));
  await assertFails(getDoc(doc(db, "users", "donor1")));
  await assertFails(getDoc(doc(db, "admins", "admin1")));
  await assertFails(setDoc(doc(db, "other", "x"), { a: 1 }));
});

// ---------- Users & role permanence ----------
test("new user can create own donor or ngo profile once", async () => {
  const db = testEnv.authenticatedContext("newUser1").firestore();
  await assertSucceeds(
    setDoc(doc(db, "users", "newUser1"), {
      name: "Campus Mess",
      role: "donor",
      createdAt: serverTimestamp()
    })
  );
  // Cannot change own role afterwards
  await assertFails(updateDoc(doc(db, "users", "newUser1"), { role: "ngo" }));
  // Cannot delete own profile
  await assertFails(deleteDoc(doc(db, "users", "newUser1")));
});

test("user cannot create profile as admin or with extra fields", async () => {
  const db = testEnv.authenticatedContext("hacker1").firestore();
  await assertFails(
    setDoc(doc(db, "users", "hacker1"), {
      name: "Evil",
      role: "admin",
      createdAt: serverTimestamp()
    })
  );
  await assertFails(
    setDoc(doc(db, "users", "hacker1"), {
      name: "Evil",
      role: "ngo",
      createdAt: serverTimestamp(),
      approved: true
    })
  );
});

// ---------- Admin & NGO approvals ----------
test("nobody can make themselves admin", async () => {
  const ngoDb = testEnv.authenticatedContext("ngoPending").firestore();
  await assertFails(setDoc(doc(ngoDb, "admins", "ngoPending"), { note: "me" }));
  // Even an existing admin cannot add another admin from the client
  const adminDb = testEnv.authenticatedContext("admin1").firestore();
  await assertFails(setDoc(doc(adminDb, "admins", "donor1"), { note: "nope" }));
  await assertFails(deleteDoc(doc(adminDb, "admins", "admin1")));
});

test("NGO cannot self-approve or list users/approvals", async () => {
  const pendingDb = testEnv.authenticatedContext("ngoPending").firestore();
  await assertFails(
    setDoc(doc(pendingDb, "approvals", "ngoPending"), {
      status: "approved",
      reviewedBy: "ngoPending",
      reviewedAt: serverTimestamp()
    })
  );
  await assertFails(getDocs(collection(pendingDb, "users")));
  await assertFails(getDocs(collection(pendingDb, "approvals")));
});

test("admin can approve and reject NGOs, but cannot approve a donor", async () => {
  const adminDb = testEnv.authenticatedContext("admin1").firestore();
  await assertSucceeds(getDocs(collection(adminDb, "users")));
  await assertSucceeds(
    setDoc(doc(adminDb, "approvals", "ngoPending"), {
      status: "approved",
      reviewedBy: "admin1",
      reviewedAt: serverTimestamp()
    })
  );
  await assertSucceeds(
    updateDoc(doc(adminDb, "approvals", "ngoPending"), {
      status: "rejected",
      reviewedBy: "admin1",
      reviewedAt: serverTimestamp()
    })
  );
  await assertFails(
    setDoc(doc(adminDb, "approvals", "donor1"), {
      status: "approved",
      reviewedBy: "admin1",
      reviewedAt: serverTimestamp()
    })
  );
});

// ---------- Donation create & validation ----------
test("donor creates valid donation + contact atomically in batch", async () => {
  const db = testEnv.authenticatedContext("donor1").firestore();
  const batch = writeBatch(db);
  batch.set(doc(db, "donations", "new1"), validDonation());
  batch.set(doc(db, "contacts", "new1"), { donorId: "donor1", phone: "919876543210" });
  await assertSucceeds(batch.commit());
});

test("donation creation fails without contact doc or with invalid fields", async () => {
  const db = testEnv.authenticatedContext("donor1").firestore();
  // Missing contact doc
  await assertFails(setDoc(doc(db, "donations", "noContact"), validDonation()));

  // Invalid quantity (0, >1000, float)
  for (const qty of [0, 1001, 10.5, "10"]) {
    const id = `badQty_${String(qty).replace(".", "_")}`;
    const b = writeBatch(db);
    b.set(doc(db, "donations", id), validDonation("donor1", "Sai Canteen", { qty }));
    b.set(doc(db, "contacts", id), { donorId: "donor1", phone: "919876543210" });
    await assertFails(b.commit());
  }

  // Invalid foodType
  {
    const b = writeBatch(db);
    b.set(doc(db, "donations", "badType"), validDonation("donor1", "Sai Canteen", { foodType: "vegan" }));
    b.set(doc(db, "contacts", "badType"), { donorId: "donor1", phone: "919876543210" });
    await assertFails(b.commit());
  }

  // Future cookedAt
  {
    const b = writeBatch(db);
    b.set(doc(db, "donations", "futureCook"), validDonation("donor1", "Sai Canteen", { cookedAt: futureTs(1) }));
    b.set(doc(db, "contacts", "futureCook"), { donorId: "donor1", phone: "919876543210" });
    await assertFails(b.commit());
  }

  // Expiry beyond 72 hours
  {
    const b = writeBatch(db);
    b.set(doc(db, "donations", "badExp"), validDonation("donor1", "Sai Canteen", { exp: futureTs(80) }));
    b.set(doc(db, "contacts", "badExp"), { donorId: "donor1", phone: "919876543210" });
    await assertFails(b.commit());
  }

  // Bad phone format
  {
    const b = writeBatch(db);
    b.set(doc(db, "donations", "badPhone"), validDonation());
    b.set(doc(db, "contacts", "badPhone"), { donorId: "donor1", phone: "abc-123" });
    await assertFails(b.commit());
  }
});

// ---------- Donor edit & cancel ----------
test("donor can edit and cancel own unclaimed post, not claimed or other donor's post", async () => {
  await seedDonation("d1");
  await seedDonation("d2", { status: "claimed", claimedBy: "ngoApproved", by: "Hope Foundation" });
  const donor1 = testEnv.authenticatedContext("donor1").firestore();
  const donor2 = testEnv.authenticatedContext("donor2").firestore();

  await assertSucceeds(updateDoc(doc(donor1, "donations", "d1"), { qty: 55, foodType: "non-veg" }));
  await assertFails(updateDoc(doc(donor2, "donations", "d1"), { qty: 10 }));
  await assertFails(updateDoc(doc(donor1, "donations", "d2"), { qty: 10 }));
  await assertFails(
    updateDoc(doc(donor1, "donations", "d2"), { status: "cancelled", cancelledAt: serverTimestamp() })
  );
  await assertSucceeds(
    updateDoc(doc(donor1, "donations", "d1"), { status: "cancelled", cancelledAt: serverTimestamp() })
  );
  await assertFails(deleteDoc(doc(donor1, "donations", "d1")));
});

// ---------- NGO claim, release, pickup ----------
test("unapproved and rejected NGOs cannot read or claim donations", async () => {
  await seedDonation("d1");
  for (const uid of ["ngoPending", "ngoRejected"]) {
    const db = testEnv.authenticatedContext(uid).firestore();
    await assertFails(getDoc(doc(db, "donations", "d1")));
    await assertFails(
      updateDoc(doc(db, "donations", "d1"), { status: "claimed", claimedBy: uid, by: "Nope" })
    );
  }
});

test("approved NGO claim, release, and pickup workflow", async () => {
  await seedDonation("d1");
  await seedDonation("dExpired", { exp: pastTs(5) });

  const ngo1 = testEnv.authenticatedContext("ngoApproved").firestore();
  const ngo2 = testEnv.authenticatedContext("ngoApproved2").firestore();

  // Cannot claim expired food
  await assertFails(
    updateDoc(doc(ngo1, "donations", "dExpired"), {
      status: "claimed",
      claimedBy: "ngoApproved",
      by: "Hope Foundation"
    })
  );

  // Claim available food
  await assertSucceeds(
    updateDoc(doc(ngo1, "donations", "d1"), {
      status: "claimed",
      claimedBy: "ngoApproved",
      by: "Hope Foundation"
    })
  );

  // Second NGO cannot double-claim, release, or mark picked up
  await assertFails(
    updateDoc(doc(ngo2, "donations", "d1"), {
      status: "claimed",
      claimedBy: "ngoApproved2",
      by: "Care Volunteers"
    })
  );
  await assertFails(
    updateDoc(doc(ngo2, "donations", "d1"), {
      status: "available",
      claimedBy: "",
      by: ""
    })
  );
  await assertFails(
    updateDoc(doc(ngo2, "donations", "d1"), {
      status: "picked",
      pickedAt: serverTimestamp()
    })
  );

  // Claiming NGO can read phone while claimed
  await assertSucceeds(getDoc(doc(ngo1, "contacts", "d1")));
  // Other NGO cannot read phone
  await assertFails(getDoc(doc(ngo2, "contacts", "d1")));

  // Claiming NGO releases claim -> immediately loses phone access!
  await assertSucceeds(
    updateDoc(doc(ngo1, "donations", "d1"), {
      status: "available",
      claimedBy: "",
      by: ""
    })
  );
  await assertFails(getDoc(doc(ngo1, "contacts", "d1")));

  // Second NGO can now claim and mark picked up
  await assertSucceeds(
    updateDoc(doc(ngo2, "donations", "d1"), {
      status: "claimed",
      claimedBy: "ngoApproved2",
      by: "Care Volunteers"
    })
  );
  await assertSucceeds(
    updateDoc(doc(ngo2, "donations", "d1"), {
      status: "picked",
      pickedAt: serverTimestamp()
    })
  );
  await assertSucceeds(getDoc(doc(ngo2, "contacts", "d1")));
});

// ---------- Contacts privacy ----------
test("only donor and claiming NGO can read contact phone; nobody can list", async () => {
  await seedDonation("d1");
  const donor1 = testEnv.authenticatedContext("donor1").firestore();
  const donor2 = testEnv.authenticatedContext("donor2").firestore();
  const ngo1 = testEnv.authenticatedContext("ngoApproved").firestore();

  await assertSucceeds(getDoc(doc(donor1, "contacts", "d1")));
  await assertFails(getDoc(doc(donor2, "contacts", "d1")));
  await assertFails(getDoc(doc(ngo1, "contacts", "d1")));
  await assertFails(getDocs(collection(donor1, "contacts")));
});
