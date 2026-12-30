import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore,
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  query,
  where,
  writeBatch,
  runTransaction,
  onSnapshot,
  serverTimestamp,
  Timestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getSavedLang, saveLang, translate } from "./i18n.js";

// Keep existing Firebase project config (Spark free plan)
const firebaseConfig = {
  apiKey: "AIzaSyCT9abwSt-D4PJxcW-ZkroAtcUzOzQ_DBM",
  authDomain: "food-bridge-91fac.firebaseapp.com",
  projectId: "food-bridge-91fac",
  storageBucket: "food-bridge-91fac.firebasestorage.app",
  messagingSenderId: "225098477643",
  appId: "1:225098477643:web:761deb0ffd6a18214b5dce"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
// Default memory-only Firestore cache: never persist stale donations to IndexedDB.
const db = getFirestore(app);

const $ = (id) => document.getElementById(id);
const ref = (col, id) => doc(db, col, id);

let lang = getSavedLang();
let user = null;
let profile = null;
let isAdmin = false;
let items = [];
let phones = {};
let editing = null;
let stopDonations = null;
let isLive = false;
let hasReceivedLiveSnapshot = false;
let loadError = null;
let currentTab = "home";
let deferredInstallPrompt = null;
let adminCache = { ngos: [], approvals: {} };
let demoMode = false;
let demoRole = "ngo";
let demoContacts = {};
let demoSeq = 1;

const t = (key, vars) => translate(lang, key, vars);
const locale = () => (lang === "kn" ? "kn-IN" : "en-IN");

// ---------- Safety helpers ----------
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const digitsOnly = (s) => String(s ?? "").replace(/\D/g, "");

const tsMillis = (ts) => {
  if (!ts) return 0;
  if (typeof ts.toMillis === "function") return ts.toMillis();
  if (typeof ts === "number") return ts;
  return 0;
};

function fmtDateTime(ts) {
  const ms = tsMillis(ts);
  if (!ms) return "—";
  return new Intl.DateTimeFormat(locale(), {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit"
  }).format(new Date(ms));
}

function fmtShortDate(date) {
  return new Intl.DateTimeFormat(locale(), {
    day: "numeric",
    month: "short"
  }).format(date);
}

function toDatetimeLocalValue(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function toast(text) {
  const el = $("toast");
  el.textContent = text;
  el.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove("show"), 3600);
}

function fail(err) {
  console.error(err);
  const code = err?.code;
  if (code === "auth/unauthorized-domain") return toast(t("errUnauthDomain"));
  if (code === "auth/operation-not-allowed") return toast(t("errOpNotAllowed"));
  if (code === "auth/invalid-credential" || code === "auth/wrong-password" || code === "auth/user-not-found") {
    return toast(t("errInvalidCreds"));
  }
  if (code === "auth/email-already-in-use") return toast(t("errEmailInUse"));
  if (code === "auth/weak-password") return toast(t("errWeakPass"));
  toast(t("toastError", { msg: code || err?.message || "unknown" }));
}

function showScreen(id) {
  ["loading", "login", "setup", "pending", "app"].forEach((s) => {
    $(s).hidden = s !== id;
  });
}

// ---------- Theme ----------
function initTheme() {
  try {
    const saved = localStorage.getItem("fb_theme");
    if (saved === "dark" || saved === "light") {
      document.documentElement.setAttribute("data-theme", saved);
    }
  } catch {
    // ignore
  }
  updateThemeButton();
}

function isDarkActive() {
  const attr = document.documentElement.getAttribute("data-theme");
  if (attr === "dark") return true;
  if (attr === "light") return false;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
}

function updateThemeButton() {
  $("themeBtn").textContent = isDarkActive() ? "☀️" : "🌙";
}

$("themeBtn").onclick = () => {
  const next = isDarkActive() ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  try {
    localStorage.setItem("fb_theme", next);
  } catch {
    // ignore
  }
  updateThemeButton();
};

// ---------- Language ----------
function applyTranslations() {
  document.documentElement.lang = lang;
  $("langBtn").textContent = t("langToggle");

  document.querySelectorAll("[data-i18n]").forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });
  document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
    el.placeholder = t(el.dataset.i18nPlaceholder);
  });
  document.querySelectorAll("[data-i18n-aria]").forEach((el) => {
    el.setAttribute("aria-label", t(el.dataset.i18nAria));
  });

  if (user && (profile || isAdmin)) {
    updateRoleLabels();
    renderNetBanner();
    renderAll();
    if (currentTab === "admin" && isAdmin) renderAdminList();
  }
}

$("langBtn").onclick = () => {
  lang = lang === "en" ? "kn" : "en";
  saveLang(lang);
  applyTranslations();
};

// ---------- Network / live status banner ----------
function renderNetBanner() {
  const banner = $("netBanner");
  const text = $("netText");
  const retry = $("retryConn");

  if (demoMode) {
    banner.hidden = true;
    return;
  }

  if (!user || (!profile && !isAdmin)) {
    banner.hidden = true;
    return;
  }

  banner.hidden = false;
  banner.classList.remove("live", "warn", "error");
  retry.hidden = true;

  if (!navigator.onLine) {
    banner.classList.add("warn");
    text.textContent = `⚠️ ${t("connOffline")}`;
    retry.hidden = false;
  } else if (loadError) {
    banner.classList.add("error");
    text.textContent = `🔴 ${t("connError")}`;
    retry.hidden = false;
  } else if (!isLive) {
    banner.classList.add("warn");
    text.textContent = `⏳ ${t("connCached")}`;
  } else {
    banner.classList.add("live");
    text.textContent = `🟢 ${t("connLive")}`;
  }
}

window.addEventListener("online", () => {
  renderNetBanner();
  if (user && (profile || isAdmin) && !stopDonations) subscribeDonations();
  else renderAll();
});

window.addEventListener("offline", () => {
  isLive = false;
  renderNetBanner();
  renderAll();
});

$("retryConn").onclick = () => {
  loadError = null;
  if (user && (profile || isAdmin)) subscribeDonations();
};

// ---------- PWA install & Service Worker ----------
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch((e) => {
      console.warn("SW registration skipped:", e);
    });
  });
}

window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  $("installBtn").hidden = false;
});

$("installBtn").onclick = async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  $("installBtn").hidden = true;
};

window.addEventListener("appinstalled", () => {
  $("installBtn").hidden = true;
  deferredInstallPrompt = null;
});

// ---------- Auth & Startup ----------
$("google").onclick = () => signInWithPopup(auth, new GoogleAuthProvider()).catch(fail);

async function handleEmailAuth(isSignUp) {
  const email = $("authEmail").value.trim();
  const password = $("authPass").value;
  if (!email || !email.includes("@") || password.length < 6) {
    return toast(t("valEmailPass"));
  }
  $("emailSignIn").disabled = true;
  $("emailSignUp").disabled = true;
  try {
    if (isSignUp) {
      await createUserWithEmailAndPassword(auth, email, password);
      toast(t("toastAccountCreated"));
    } else {
      await signInWithEmailAndPassword(auth, email, password);
    }
    $("authPass").value = "";
  } catch (err) {
    fail(err);
  }
  $("emailSignIn").disabled = false;
  $("emailSignUp").disabled = false;
}

$("emailForm").onsubmit = (e) => {
  e.preventDefault();
  handleEmailAuth(false);
};
$("emailSignUp").onclick = () => handleEmailAuth(true);

$("logout").onclick = () => {
  if (stopDonations) {
    stopDonations();
    stopDonations = null;
  }
  phones = {};
  items = [];
  isAdmin = false;
  profile = null;
  isLive = false;
  hasReceivedLiveSnapshot = false;
  signOut(auth).then(() => location.reload()).catch(fail);
};

$("copyUid").onclick = async () => {
  try {
    await navigator.clipboard.writeText($("uid").textContent);
    toast(t("copiedUid"));
  } catch {
    toast($("uid").textContent);
  }
};

$("checkStatus").onclick = () => start().catch(fail);

onAuthStateChanged(auth, (u) => {
  if (demoMode) return;
  user = u;
  start().catch(fail);
});

// ---------- Interactive Demo Mode (local memory only, zero Firestore writes) ----------
function seedDemoData() {
  const now = Date.now();
  const min = 60000;
  const hr = 3600000;
  const day = 86400000;

  items = [
    {
      id: "demo-1",
      donorId: "demo-donor",
      name: "Sai Canteen",
      food: "Veg biryani & raita",
      foodType: "veg",
      qty: 45,
      cookedAt: now - 45 * min,
      addr: "Main Road, Bantwal",
      exp: now + 42 * min,
      status: "available",
      claimedBy: "",
      by: "",
      created: now - 20 * min
    },
    {
      id: "demo-2",
      donorId: "demo-donor-2",
      name: "Grand Hostel Mess",
      food: "Chicken curry & chapati",
      foodType: "non-veg",
      qty: 30,
      cookedAt: now - 90 * min,
      addr: "Hostel Block B, College Campus",
      exp: now + 135 * min,
      status: "available",
      claimedBy: "",
      by: "",
      created: now - 35 * min
    },
    {
      id: "demo-3",
      donorId: "demo-donor-3",
      name: "Sri Event Hall",
      food: "Rice, sambar & palya",
      foodType: "veg",
      qty: 120,
      cookedAt: now - 60 * min,
      addr: "Bypass Road, Sri Hall",
      exp: now + 260 * min,
      status: "claimed",
      claimedBy: "demo-ngo",
      by: "Hope Foundation",
      created: now - 50 * min
    },
    {
      id: "demo-4",
      donorId: "demo-donor",
      name: "Sai Canteen",
      food: "Idli, vada & chutney",
      foodType: "veg",
      qty: 60,
      cookedAt: now - 5 * hr,
      addr: "Main Road, Bantwal",
      exp: now - 30 * min,
      status: "available",
      claimedBy: "",
      by: "",
      created: now - 4.5 * hr
    },
    {
      id: "demo-5",
      donorId: "demo-donor",
      name: "Sai Canteen",
      food: "Lemon rice",
      foodType: "veg",
      qty: 35,
      cookedAt: now - 2 * day,
      addr: "Main Road, Bantwal",
      exp: now - 2 * day + 4 * hr,
      status: "picked",
      claimedBy: "demo-ngo",
      by: "Hope Foundation",
      created: now - 2 * day,
      pickedAt: now - 2 * day + 2 * hr
    },
    {
      id: "demo-6",
      donorId: "demo-donor-2",
      name: "Grand Hostel Mess",
      food: "Poori & bhaji",
      foodType: "veg",
      qty: 50,
      cookedAt: now - 9 * day,
      addr: "Hostel Block B, College Campus",
      exp: now - 9 * day + 3 * hr,
      status: "picked",
      claimedBy: "demo-ngo",
      by: "Hope Foundation",
      created: now - 9 * day,
      pickedAt: now - 9 * day + 90 * min
    },
    {
      id: "demo-7",
      donorId: "demo-donor-3",
      name: "Sri Event Hall",
      food: "Puliyogare & curd rice",
      foodType: "veg",
      qty: 80,
      cookedAt: now - 16 * day,
      addr: "Bypass Road, Sri Hall",
      exp: now - 16 * day + 4 * hr,
      status: "picked",
      claimedBy: "demo-ngo",
      by: "Hope Foundation",
      created: now - 16 * day,
      pickedAt: now - 16 * day + 2 * hr
    },
    {
      id: "demo-8",
      donorId: "demo-donor",
      name: "Sai Canteen",
      food: "Egg fried rice",
      foodType: "non-veg",
      qty: 40,
      cookedAt: now - 23 * day,
      addr: "Main Road, Bantwal",
      exp: now - 23 * day + 3 * hr,
      status: "picked",
      claimedBy: "demo-ngo",
      by: "Hope Foundation",
      created: now - 23 * day,
      pickedAt: now - 23 * day + 75 * min
    },
    {
      id: "demo-9",
      donorId: "demo-donor-2",
      name: "Grand Hostel Mess",
      food: "Bisibelebath",
      foodType: "veg",
      qty: 55,
      cookedAt: now - 31 * day,
      addr: "Hostel Block B, College Campus",
      exp: now - 31 * day + 4 * hr,
      status: "picked",
      claimedBy: "demo-ngo",
      by: "Hope Foundation",
      created: now - 31 * day,
      pickedAt: now - 31 * day + 90 * min
    },
    {
      id: "demo-10",
      donorId: "demo-donor",
      name: "Sai Canteen",
      food: "Vegetable pulao",
      foodType: "veg",
      qty: 25,
      cookedAt: now - 3 * day,
      addr: "Main Road, Bantwal",
      exp: now - 3 * day + 3 * hr,
      status: "cancelled",
      claimedBy: "",
      by: "",
      created: now - 3 * day,
      cancelledAt: now - 3 * day + 30 * min
    }
  ];

  demoContacts = {
    "demo-1": "919876543210",
    "demo-2": "919812345678",
    "demo-3": "919800011122",
    "demo-4": "919876543210",
    "demo-5": "919876543210",
    "demo-6": "919812345678",
    "demo-7": "919800011122",
    "demo-8": "919876543210",
    "demo-9": "919812345678",
    "demo-10": "919876543210"
  };

  adminCache = {
    ngos: [
      { uid: "demo-ngo-pending", name: "Seva Kitchen Trust", role: "ngo", createdAt: now - 3 * hr },
      { uid: "demo-ngo", name: "Hope Foundation", role: "ngo", createdAt: now - 12 * day },
      { uid: "demo-ngo-rejected", name: "Unverified Group", role: "ngo", createdAt: now - 20 * day }
    ],
    approvals: {
      "demo-ngo": { status: "approved", reviewedBy: "demo-admin", reviewedAt: now - 11 * day },
      "demo-ngo-rejected": { status: "rejected", reviewedBy: "demo-admin", reviewedAt: now - 19 * day }
    }
  };
}

function applyDemoRole(role) {
  demoRole = role;
  editing = null;
  if (role === "donor") {
    user = { uid: "demo-donor" };
    profile = { name: "Sai Canteen", role: "donor" };
    isAdmin = false;
  } else if (role === "ngo") {
    user = { uid: "demo-ngo" };
    profile = { name: "Hope Foundation", role: "ngo" };
    isAdmin = false;
  } else {
    user = { uid: "demo-admin" };
    profile = null;
    isAdmin = true;
  }

  document.querySelectorAll("[data-demo-role]").forEach((btn) => {
    const active = btn.dataset.demoRole === role;
    btn.classList.toggle("ghost", !active);
  });

  syncDemoPhones();
  updateRoleLabels();
  if (role === "donor") resetForm();
  setActiveTab(role === "admin" ? "admin" : "home");
  renderAll();
  if (role === "admin") renderAdminList();
}

function syncDemoPhones() {
  phones = {};
  if (demoRole !== "ngo") return;
  for (const i of items) {
    if (i.claimedBy === user.uid && (i.status === "claimed" || i.status === "picked")) {
      phones[i.id] = demoContacts[i.id];
    }
  }
}

function enterDemoMode(initialRole = "ngo") {
  if (stopDonations) {
    stopDonations();
    stopDonations = null;
  }
  demoMode = true;
  isLive = true;
  hasReceivedLiveSnapshot = true;
  loadError = null;
  seedDemoData();
  $("logout").hidden = true;
  $("demoBar").hidden = false;
  $("netBanner").hidden = true;
  showScreen("app");
  applyDemoRole(initialRole);
}

function exitDemoMode() {
  demoMode = false;
  isLive = false;
  hasReceivedLiveSnapshot = false;
  items = [];
  phones = {};
  demoContacts = {};
  $("demoBar").hidden = true;
  const cleanUrl = new URL(location.href);
  cleanUrl.searchParams.delete("demo");
  history.replaceState(null, "", cleanUrl.pathname + cleanUrl.search);
  user = auth.currentUser;
  start().catch(fail);
}

$("demoBtn").onclick = () => enterDemoMode("ngo");
$("exitDemo").onclick = exitDemoMode;
document.querySelectorAll("[data-demo-role]").forEach((btn) => {
  btn.onclick = () => {
    applyDemoRole(btn.dataset.demoRole);
    const labelKey =
      btn.dataset.demoRole === "donor"
        ? "demoRoleDonor"
        : btn.dataset.demoRole === "admin"
          ? "demoRoleAdmin"
          : "demoRoleNgo";
    toast(t("toastDemoRole", { role: t(labelKey) }));
  };
});

function updateRoleLabels() {
  const isDonor = profile?.role === "donor";
  const isNgo = profile?.role === "ngo";
  $("form").hidden = !isDonor;
  $("adminTab").hidden = !isAdmin;

  if (isDonor) {
    $("homeTab").textContent = t("tabDonorHome");
    $("historyTitle").textContent = t("historyTitleDonor");
    $("userBadge").textContent = `🍱 ${profile.name} · ${t("roleDonor").split(" (")[0]}`;
  } else if (isNgo) {
    $("homeTab").textContent = t("tabNgoHome");
    $("historyTitle").textContent = t("historyTitleNgo");
    $("userBadge").textContent = `🤝 ${profile.name} · NGO`;
  } else {
    $("homeTab").textContent = t("tabAdminHome");
    $("historyTitle").textContent = t("historyTitleAdmin");
    $("userBadge").textContent = `🛡️ ${t("adminViewCard")}`;
  }
  if (isAdmin && profile) {
    $("userBadge").textContent += " · Admin";
  }
}

async function start() {
  if (stopDonations) {
    stopDonations();
    stopDonations = null;
  }
  phones = {};
  items = [];
  isLive = false;
  hasReceivedLiveSnapshot = false;
  loadError = null;
  $("logout").hidden = !user;

  if (!user) {
    $("netBanner").hidden = true;
    return showScreen("login");
  }

  showScreen("loading");

  // Check manual admin marker first (created in Firebase Console: admins/{uid})
  let adminSnap, profileSnap;
  try {
    adminSnap = await getDoc(ref("admins", user.uid));
    profileSnap = await getDoc(ref("users", user.uid));
  } catch (err) {
    console.error("Startup Firestore read failed:", err);
    $("pendingIcon").textContent = "⚠️";
    $("pendingTitle").textContent =
      err?.code === "permission-denied"
        ? "Publish Firestore rules first"
        : "Database connection failed";
    $("pendingBody").textContent =
      err?.code === "permission-denied"
        ? "Google Sign-In worked! Now publish firestore.rules in Firebase Console → Firestore Database → Rules. To make this account an Admin, add this User ID under the admins collection:"
        : `Could not read Firestore (${err?.code || err?.message}). Check that Firestore Database is created in Firebase Console and try again.`;
    $("uid").textContent = user.uid;
    $("netBanner").hidden = true;
    showScreen("pending");
    fail(err);
    return;
  }

  isAdmin = adminSnap.exists();
  profile = profileSnap.exists() ? profileSnap.data() : null;

  // Non-admin users must complete profile setup first
  if (!profile && !isAdmin) {
    $("pName").value = (user.displayName || "").slice(0, 60);
    $("netBanner").hidden = true;
    return showScreen("setup");
  }

  // Non-admin NGOs must have approvals/{uid}.status === "approved"
  if (!isAdmin && profile?.role === "ngo") {
    const appSnap = await getDoc(ref("approvals", user.uid));
    const status = appSnap.exists() ? appSnap.data().status : "pending";
    if (status !== "approved") {
      const rejected = status === "rejected";
      $("pendingIcon").textContent = rejected ? "⛔" : "⏳";
      $("pendingTitle").textContent = t(rejected ? "rejectedTitle" : "pendingTitle");
      $("pendingBody").textContent = t(rejected ? "rejectedBody" : "pendingBody");
      $("uid").textContent = user.uid;
      $("netBanner").hidden = true;
      return showScreen("pending");
    }
  }

  // Set default cooked-at input for donors
  if (profile?.role === "donor") {
    resetForm();
  }

  updateRoleLabels();
  showScreen("app");
  setActiveTab(isAdmin && !profile ? "admin" : "home");
  subscribeDonations();
  if (isAdmin) loadAdminData();
}

$("saveProfile").onclick = async () => {
  const name = $("pName").value.trim();
  const role = $("pRole").value;
  if (!name || name.length > 60) return toast(t("valName"));
  if (role !== "donor" && role !== "ngo") return;
  if (!navigator.onLine) return toast(t("valOfflineAction"));

  $("saveProfile").disabled = true;
  try {
    await setDoc(ref("users", user.uid), {
      name,
      role,
      createdAt: serverTimestamp()
    });
    toast(t("toastProfileSaved"));
    await start();
  } catch (err) {
    fail(err);
  }
  $("saveProfile").disabled = false;
};

// ---------- Live Firestore listener (strictly online/live only) ----------
function subscribeDonations() {
  if (stopDonations) {
    stopDonations();
    stopDonations = null;
  }
  isLive = false;
  loadError = null;
  renderNetBanner();
  $("list").innerHTML = `<div class="panel state-box"><div class="spinner" aria-hidden="true"></div><p>${esc(t("loadingDonations"))}</p></div>`;

  stopDonations = onSnapshot(
    collection(db, "donations"),
    { includeMetadataChanges: true },
    (snap) => {
      loadError = null;
      // NEVER present cached snapshots as live donations
      if (snap.metadata.fromCache || !navigator.onLine) {
        isLive = false;
        renderNetBanner();
        if (!hasReceivedLiveSnapshot) {
          $("list").innerHTML = `<div class="empty-box">📡 ${esc(t("connOffline"))}</div>`;
          $("historyList").innerHTML = `<div class="empty-box">📡 ${esc(t("connOffline"))}</div>`;
        } else {
          renderAll();
        }
        return;
      }

      isLive = true;
      hasReceivedLiveSnapshot = true;
      items = snap.docs.map((d) => ({
        ...d.data({ serverTimestamps: "estimate" }),
        id: d.id
      }));
      renderNetBanner();
      renderAll();
      loadPhones();
    },
    (err) => {
      isLive = false;
      loadError = err;
      renderNetBanner();
      $("list").innerHTML = `<div class="error-box">${esc(t("errorLoadDonations"))}<br><small>${esc(err.code || err.message)}</small></div>`;
      fail(err);
    }
  );
}

// Fetch donor phone ONLY for donations claimed/picked by this NGO (or owned by donor)
async function loadPhones() {
  if (!user || profile?.role !== "ngo") return;
  const needed = items.filter(
    (i) =>
      i.claimedBy === user.uid &&
      (i.status === "claimed" || i.status === "picked") &&
      !phones[i.id]
  );
  for (const i of needed) {
    try {
      const snap = await getDoc(ref("contacts", i.id));
      if (snap.exists() && snap.data().phone) {
        phones[i.id] = snap.data().phone;
        renderAll();
      }
    } catch (err) {
      console.warn("Could not load contact:", i.id, err.code);
    }
  }
}

// ---------- Card calculations & rendering ----------
const minsLeft = (i) => Math.floor((tsMillis(i.exp) - Date.now()) / 60000);
const isExpired = (i) =>
  i.status !== "picked" && i.status !== "cancelled" && minsLeft(i) <= 0;

function effectiveStatus(i) {
  if (i.status === "cancelled") return "cancelled";
  if (i.status === "picked") return "picked";
  if (isExpired(i)) return "expired";
  return i.status;
}

function renderCard(i, context = "home") {
  const m = minsLeft(i);
  const expd = isExpired(i);
  const eff = effectiveStatus(i);
  const isMine = i.donorId === user.uid;
  const isMyClaim = i.claimedBy === user.uid;
  const isNgo = profile?.role === "ngo";
  const foodType = i.foodType === "non-veg" ? "non-veg" : "veg";
  const cookedMs = tsMillis(i.cookedAt);

  // Prominent time-left badge
  let timeMain = "";
  let timeLabel = "";
  let timeClass = "";

  if (eff === "picked") {
    timeMain = "✓";
    timeLabel = t("timeDone");
    timeClass = "done";
  } else if (eff === "cancelled") {
    timeMain = "—";
    timeLabel = t("timeCancelled");
    timeClass = "cancelled";
  } else if (expd) {
    timeMain = "0 min";
    timeLabel = t("timeExpired");
    timeClass = "expired";
  } else if (m < 60) {
    timeMain = t("timeMinLeft", { m });
    timeLabel = t("urgencyUrgent");
    timeClass = "urgent";
  } else {
    const h = Math.floor(m / 60);
    const rem = m % 60;
    timeMain = t("timeHrMinLeft", { h, m: rem });
    if (m < 180) {
      timeLabel = t("urgencySoon");
      timeClass = "soon";
    } else {
      timeLabel = t("urgencyFresh");
      timeClass = "";
    }
  }

  let statusText = t("statusAvailable");
  if (i.status === "claimed") statusText = t("statusClaimedBy", { name: i.by || "NGO" });
  else if (i.status === "picked") statusText = t("statusPickedBy", { name: i.by || "NGO" });
  else if (i.status === "cancelled") statusText = t("statusCancelled");

  const mapsUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(i.addr || "")}`;

  // Action buttons
  const acts = [];
  const btn = (act, text, cls = "btn") =>
    `<button type="button" class="${cls}" data-act="${act}" data-id="${esc(i.id)}">${esc(text)}</button>`;

  if (context === "home" && isLive) {
    if (isNgo && i.status === "available" && !expd) {
      acts.push(btn("claim", t("claimBtn")));
    }
    if (isNgo && i.status === "claimed" && isMyClaim) {
      acts.push(btn("pick", t("markPickedBtn")));
      acts.push(btn("release", t("releaseBtn"), "btn danger"));
    }
    if (isMine && i.status === "available") {
      if (!expd) acts.push(btn("edit", t("editBtn"), "btn ghost"));
      acts.push(btn("cancelPost", t("cancelPostBtn"), "btn danger"));
    }
  }

  // Contact links ONLY for donor (not needed for self) or NGO that claimed it
  if (isNgo && isMyClaim && (i.status === "claimed" || i.status === "picked") && phones[i.id]) {
    const cleanPhone = digitsOnly(phones[i.id]);
    if (cleanPhone) {
      acts.push(
        `<a class="btn ghost" target="_blank" rel="noopener noreferrer" href="https://wa.me/${esc(cleanPhone)}?text=${encodeURIComponent(t("waMessage", { food: i.food }))}">${esc(t("whatsappBtn"))}</a>`
      );
      acts.push(
        `<a class="btn ghost" href="tel:+${esc(cleanPhone)}">${esc(t("callBtn"))}</a>`
      );
    }
  }

  // Always offer Open in Maps link
  if (i.addr) {
    acts.push(
      `<a class="btn ghost" target="_blank" rel="noopener noreferrer" href="${mapsUrl}">🗺️ ${esc(t("mapsBtn"))}</a>`
    );
  }

  const historyTime =
    i.status === "picked"
      ? t("pickedOn", { date: fmtDateTime(i.pickedAt || i.created) })
      : i.status === "cancelled"
        ? t("cancelledOn", { date: fmtDateTime(i.cancelledAt || i.created) })
        : t("postedOn", { date: fmtDateTime(i.created) });

  return `
    <article class="food-card ${timeClass}">
      <div class="card-top">
        <div class="card-title-group">
          <div class="card-badges">
            <span class="pill">
              <span class="diet-dot ${foodType}" aria-hidden="true"></span>
              ${esc(foodType === "veg" ? t("veg") : t("nonVeg"))}
            </span>
            <span class="pill ${eff === "picked" ? "pill-ok" : eff === "expired" || eff === "cancelled" ? "pill-bad" : ""}">
              ${esc(t("mealsCount", { n: Number(i.qty) || 0 }))}
            </span>
          </div>
          <h3 class="food-title">${esc(i.food)}</h3>
        </div>
        <div class="time-badge ${timeClass}" aria-label="${esc(timeMain)} ${esc(timeLabel)}">
          <span class="time-main">${esc(timeMain)}</span>
          <span class="time-label">${esc(timeLabel)}</span>
        </div>
      </div>

      <div class="card-meta">
        <span><strong>${esc(t("fromDonor", { name: i.name || "—" }))}</strong></span>
        ${cookedMs ? `<span>🍳 ${esc(t("cookedPrefix"))}: ${esc(fmtDateTime(i.cookedAt))}</span>` : ""}
        <span>📍 ${esc(i.addr || "")}</span>
        ${context === "history" ? `<span>🕒 ${esc(historyTime)}</span>` : ""}
      </div>

      <div class="card-status">${i.status === "picked" ? "✅ " : i.status === "cancelled" ? "🚫 " : ""}${esc(statusText)}</div>
      ${acts.length ? `<div class="acts">${acts.join("")}</div>` : ""}
    </article>
  `;
}

function renderAll() {
  if (!isLive && !hasReceivedLiveSnapshot) return;
  renderHome();
  renderHistory();
  renderImpact();
}

function renderHome() {
  if (!demoMode && (!navigator.onLine || !isLive)) {
    $("list").innerHTML = `<div class="empty-box">⚠️ ${esc(t("connOffline"))}</div>`;
    return;
  }

  const q = $("search").value.trim().toLowerCase();
  const fType = $("fType").value;
  const st = $("fStatus").value;
  const urg = Number($("fUrgency").value);
  const canSeeAll = isAdmin || profile?.role === "ngo";

  const filtered = items
    .filter((i) => canSeeAll || i.donorId === user.uid)
    .filter((i) => !q || `${i.food} ${i.addr} ${i.name}`.toLowerCase().includes(q))
    .filter((i) => !fType || (i.foodType || "veg") === fType)
    .filter((i) => !st || effectiveStatus(i) === st)
    .filter(
      (i) =>
        !urg ||
        (i.status !== "picked" &&
          i.status !== "cancelled" &&
          minsLeft(i) > 0 &&
          minsLeft(i) < urg)
    )
    .sort((a, b) => {
      const rank = (x) => {
        const eff = effectiveStatus(x);
        if (eff === "available") return 0;
        if (eff === "claimed") return 1;
        if (eff === "expired") return 2;
        if (eff === "picked") return 3;
        return 4;
      };
      return rank(a) - rank(b) || tsMillis(a.exp) - tsMillis(b.exp);
    });

  $("list").innerHTML = filtered.length
    ? filtered.map((i) => renderCard(i, "home")).join("")
    : `<div class="empty-box">${esc(t("emptyDonations"))}</div>`;
}

function renderHistory() {
  if (!demoMode && (!navigator.onLine || !isLive)) {
    $("historyList").innerHTML = `<div class="empty-box">⚠️ ${esc(t("connOffline"))}</div>`;
    return;
  }

  const hFilter = $("hFilter").value;
  const mine = items
    .filter((i) => {
      if (isAdmin && !profile) return true;
      if (profile?.role === "donor") return i.donorId === user.uid;
      if (profile?.role === "ngo") return i.claimedBy === user.uid;
      return true;
    })
    .filter((i) => !hFilter || effectiveStatus(i) === hFilter)
    .sort((a, b) => {
      const timeOf = (x) =>
        tsMillis(x.pickedAt) || tsMillis(x.cancelledAt) || tsMillis(x.created);
      return timeOf(b) - timeOf(a);
    });

  $("historyList").innerHTML = mine.length
    ? mine.map((i) => renderCard(i, "history")).join("")
    : `<div class="empty-box">${esc(t("emptyHistory"))}</div>`;
}

function renderImpact() {
  if (!demoMode && !isLive) {
    ["s1", "s2", "s3", "s4"].forEach((id) => ($(id).textContent = "—"));
    $("weeklyChart").innerHTML = `<p class="empty-box">${esc(t("connOffline"))}</p>`;
    return;
  }

  const sum = (arr) => arr.reduce((total, x) => total + (Number(x.qty) || 0), 0);
  const done = items.filter((i) => i.status === "picked");
  const active = items.filter(
    (i) => (i.status === "available" || i.status === "claimed") && !isExpired(i)
  );
  const expired = items.filter((i) => isExpired(i));

  $("s1").textContent = sum(done);
  $("s2").textContent = done.length;
  $("s3").textContent = active.length;
  $("s4").textContent = sum(expired);

  renderWeeklyChart(done);
}

// Pure vanilla SVG bar chart: meals rescued per week (last 8 weeks)
function getMondayStart(date) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const day = d.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  d.setHours(0, 0, 0, 0);
  return d;
}

function renderWeeklyChart(pickedItems) {
  const container = $("weeklyChart");
  const weeks = [];
  const thisMonday = getMondayStart(new Date());

  for (let i = 7; i >= 0; i--) {
    const start = new Date(thisMonday);
    start.setDate(thisMonday.getDate() - i * 7);
    const end = new Date(start);
    end.setDate(start.getDate() + 7);
    weeks.push({
      start,
      end,
      label: fmtShortDate(start),
      meals: 0
    });
  }

  for (const item of pickedItems) {
    const ms = tsMillis(item.pickedAt) || tsMillis(item.created);
    if (!ms) continue;
    const bucket = weeks.find((w) => ms >= w.start.getTime() && ms < w.end.getTime());
    if (bucket) bucket.meals += Number(item.qty) || 0;
  }

  const maxMeals = Math.max(...weeks.map((w) => w.meals), 0);
  if (maxMeals === 0) {
    container.innerHTML = `<div class="empty-box">${esc(t("chartEmpty"))}</div>`;
    return;
  }

  const width = 680;
  const height = 240;
  const padLeft = 40;
  const padRight = 16;
  const padTop = 26;
  const padBottom = 42;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const step = plotW / weeks.length;
  const barW = Math.min(44, step * 0.62);

  const gridLines = [0, 0.5, 1]
    .map((f) => {
      const y = padTop + plotH - f * plotH;
      const val = Math.round(maxMeals * f);
      return `
        <line x1="${padLeft}" y1="${y}" x2="${width - padRight}" y2="${y}" stroke="var(--line)" stroke-dasharray="${f === 0 ? "" : "4 4"}" />
        <text x="${padLeft - 8}" y="${y + 4}" text-anchor="end" fill="var(--muted)" font-size="11" font-weight="600">${val}</text>
      `;
    })
    .join("");

  const bars = weeks
    .map((w, idx) => {
      const barH = (w.meals / maxMeals) * plotH;
      const x = padLeft + idx * step + (step - barW) / 2;
      const y = padTop + plotH - barH;
      const fill = idx === weeks.length - 1 ? "var(--sun)" : "var(--brand)";
      const ariaLabel = t("chartWeekLabel", { date: w.label, n: w.meals });
      return `
        <g role="img" aria-label="${esc(ariaLabel)}">
          <title>${esc(ariaLabel)}</title>
          <rect x="${x}" y="${y}" width="${barW}" height="${Math.max(barH, w.meals > 0 ? 4 : 0)}" rx="6" fill="${fill}" />
          ${w.meals > 0 ? `<text x="${x + barW / 2}" y="${y - 6}" text-anchor="middle" fill="var(--text)" font-size="12" font-weight="700">${w.meals}</text>` : ""}
          <text x="${x + barW / 2}" y="${height - 16}" text-anchor="middle" fill="var(--muted)" font-size="11" font-weight="600">${esc(w.label)}</text>
        </g>
      `;
    })
    .join("");

  container.innerHTML = `
    <svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(t("chartTitle"))}">
      ${gridLines}
      ${bars}
    </svg>
  `;
}

// ---------- Donor Form (Post / Edit) ----------
function resetForm() {
  editing = null;
  $("form").reset();
  $("foodType").value = "veg";
  $("cookedAt").value = toDatetimeLocalValue(Date.now() - 15 * 60000);
  $("formTitle").textContent = t("postTitle");
  $("submit").textContent = t("postBtn");
  $("cancel").hidden = true;
}

$("cancel").onclick = resetForm;

$("form").onsubmit = async (e) => {
  e.preventDefault();
  if (!demoMode && !navigator.onLine) return toast(t("valOfflineAction"));

  const food = $("food").value.trim();
  const foodType = $("foodType").value;
  const addr = $("addr").value.trim();
  const phone = $("phone").value.trim();
  const qty = Number($("qty").value);
  const hrs = Number($("hrs").value);
  const cookedStr = $("cookedAt").value;

  if (
    !food ||
    food.length > 80 ||
    !addr ||
    addr.length > 200 ||
    (foodType !== "veg" && foodType !== "non-veg") ||
    !Number.isInteger(qty) ||
    qty < 1 ||
    qty > 1000 ||
    !(hrs > 0 && hrs <= 72) ||
    !/^[0-9]{10,15}$/.test(phone)
  ) {
    return toast(t("valFields"));
  }

  const cookedMs = cookedStr ? new Date(cookedStr).getTime() : NaN;
  const nowMs = Date.now();
  // Allow up to 1 minute tolerance for current-minute datetime-local entry; clamp to server time.
  if (
    Number.isNaN(cookedMs) ||
    cookedMs > nowMs + 60000 ||
    cookedMs < nowMs - 71.9 * 3600000
  ) {
    return toast(t("valCookedAt"));
  }

  if (demoMode) {
    const expMs = nowMs + Math.min(hrs, 71.9) * 3600000;
    const cMs = Math.min(cookedMs, nowMs);
    if (editing) {
      const idx = items.findIndex((x) => x.id === editing);
      if (idx >= 0) {
        items[idx] = { ...items[idx], food, foodType, addr, qty, cookedAt: cMs, exp: expMs };
        demoContacts[editing] = phone;
      }
      toast(t("toastEdited"));
    } else {
      const newId = `demo-new-${demoSeq++}`;
      items.unshift({
        id: newId,
        donorId: user.uid,
        name: profile.name,
        food,
        foodType,
        qty,
        cookedAt: cMs,
        addr,
        exp: expMs,
        status: "available",
        claimedBy: "",
        by: "",
        created: nowMs
      });
      demoContacts[newId] = phone;
      toast(t("toastPosted"));
    }
    resetForm();
    renderAll();
    return;
  }

  const cookedAtValue =
    cookedMs > nowMs - 60000 ? serverTimestamp() : Timestamp.fromMillis(cookedMs);
  const expValue = Timestamp.fromMillis(nowMs + Math.min(hrs, 71.9) * 3600000);

  const data = { food, foodType, addr, qty, cookedAt: cookedAtValue, exp: expValue };
  const d = editing ? ref("donations", editing) : doc(collection(db, "donations"));
  const batch = writeBatch(db);

  if (editing) {
    batch.update(d, data);
  } else {
    batch.set(d, {
      ...data,
      donorId: user.uid,
      name: profile.name,
      status: "available",
      claimedBy: "",
      by: "",
      created: serverTimestamp()
    });
  }
  batch.set(ref("contacts", d.id), { donorId: user.uid, phone });

  $("submit").disabled = true;
  try {
    await batch.commit();
    toast(t(editing ? "toastEdited" : "toastPosted"));
    resetForm();
  } catch (err) {
    fail(err);
  }
  $("submit").disabled = false;
};

// ---------- Card Actions ----------
$("list").onclick = async (e) => {
  const b = e.target.closest("button[data-act]");
  if (!b) return;
  if (!demoMode && !navigator.onLine) return toast(t("valOfflineAction"));

  const { act, id } = b.dataset;

  if (demoMode) {
    const item = items.find((x) => x.id === id);
    if (!item) return toast(t("valNoLongerAvail"));
    if (act === "claim") {
      if (item.status !== "available" || tsMillis(item.exp) <= Date.now()) {
        return toast(t("valNoLongerAvail"));
      }
      item.status = "claimed";
      item.claimedBy = user.uid;
      item.by = profile.name;
      syncDemoPhones();
      toast(t("toastClaimed"));
      renderAll();
    } else if (act === "release") {
      if (!confirm(t("confirmReleaseClaim"))) return;
      item.status = "available";
      item.claimedBy = "";
      item.by = "";
      delete phones[id];
      toast(t("toastReleased"));
      renderAll();
    } else if (act === "pick") {
      item.status = "picked";
      item.pickedAt = Date.now();
      toast(t("toastPicked"));
      renderAll();
    } else if (act === "cancelPost") {
      if (!confirm(t("confirmCancelPost"))) return;
      item.status = "cancelled";
      item.cancelledAt = Date.now();
      toast(t("toastCancelled"));
      renderAll();
    } else if (act === "edit") {
      editing = id;
      $("food").value = item.food || "";
      $("foodType").value = item.foodType === "non-veg" ? "non-veg" : "veg";
      $("qty").value = item.qty || "";
      $("addr").value = item.addr || "";
      $("phone").value = demoContacts[id] || "";
      $("cookedAt").value = toDatetimeLocalValue(tsMillis(item.cookedAt) || Date.now() - 15 * 60000);
      $("hrs").value = Math.max(0.1, Math.min(72, minsLeft(item) / 60)).toFixed(1);
      $("formTitle").textContent = t("editTitle");
      $("submit").textContent = t("saveChangesBtn");
      $("cancel").hidden = false;
      $("form").scrollIntoView({ behavior: "smooth" });
    }
    return;
  }

  const d = ref("donations", id);
  b.disabled = true;

  try {
    if (act === "claim") {
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(d);
        const s = snap.data();
        if (!s || s.status !== "available" || tsMillis(s.exp) <= Date.now()) {
          throw new Error(t("valNoLongerAvail"));
        }
        tx.update(d, {
          status: "claimed",
          claimedBy: user.uid,
          by: profile.name
        });
      });
      toast(t("toastClaimed"));
    } else if (act === "release") {
      if (!confirm(t("confirmReleaseClaim"))) {
        b.disabled = false;
        return;
      }
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(d);
        const s = snap.data();
        if (!s || s.status !== "claimed" || s.claimedBy !== user.uid) {
          throw new Error(t("valNotClaimed"));
        }
        tx.update(d, {
          status: "available",
          claimedBy: "",
          by: ""
        });
      });
      delete phones[id];
      toast(t("toastReleased"));
    } else if (act === "pick") {
      await updateDoc(d, {
        status: "picked",
        pickedAt: serverTimestamp()
      });
      toast(t("toastPicked"));
    } else if (act === "cancelPost") {
      if (!confirm(t("confirmCancelPost"))) {
        b.disabled = false;
        return;
      }
      await updateDoc(d, {
        status: "cancelled",
        cancelledAt: serverTimestamp()
      });
      toast(t("toastCancelled"));
    } else if (act === "edit") {
      const i = items.find((x) => x.id === id);
      if (!i) throw new Error(t("valNoLongerAvail"));
      const contactSnap = await getDoc(ref("contacts", id));
      const phone = contactSnap.exists() ? contactSnap.data().phone : "";
      editing = id;
      $("food").value = i.food || "";
      $("foodType").value = i.foodType === "non-veg" ? "non-veg" : "veg";
      $("qty").value = i.qty || "";
      $("addr").value = i.addr || "";
      $("phone").value = phone;
      $("cookedAt").value = toDatetimeLocalValue(
        tsMillis(i.cookedAt) || tsMillis(i.created) || Date.now() - 15 * 60000
      );
      $("hrs").value = Math.max(0.1, Math.min(72, minsLeft(i) / 60)).toFixed(1);
      $("formTitle").textContent = t("editTitle");
      $("submit").textContent = t("saveChangesBtn");
      $("cancel").hidden = false;
      $("form").scrollIntoView({ behavior: "smooth" });
      b.disabled = false;
    }
  } catch (err) {
    fail(err);
    b.disabled = false;
  }
};

// ---------- Admin Panel ----------
async function loadAdminData() {
  if (!isAdmin) return;
  if (demoMode) {
    renderAdminList();
    return;
  }
  $("adminList").innerHTML = `<div class="panel state-box"><div class="spinner" aria-hidden="true"></div><p>${esc(t("adminLoading"))}</p></div>`;
  try {
    const [usersSnap, approvalsSnap] = await Promise.all([
      getDocs(query(collection(db, "users"), where("role", "==", "ngo"))),
      getDocs(collection(db, "approvals"))
    ]);

    const approvals = {};
    approvalsSnap.forEach((docSnap) => {
      approvals[docSnap.id] = docSnap.data();
    });

    const ngos = usersSnap.docs
      .map((docSnap) => ({ uid: docSnap.id, ...docSnap.data() }))
      .sort((a, b) => {
        const order = (u) => {
          const st = approvals[u.uid]?.status;
          if (!st) return 0; // pending first
          if (st === "approved") return 1;
          return 2;
        };
        return order(a) - order(b) || tsMillis(b.createdAt) - tsMillis(a.createdAt);
      });

    adminCache = { ngos, approvals };
    renderAdminList();
  } catch (err) {
    $("adminList").innerHTML = `<div class="error-box">${esc(t("adminError"))}<br><small>${esc(err.code || err.message)}</small></div>`;
    fail(err);
  }
}

function renderAdminList() {
  const { ngos, approvals } = adminCache;
  const pendingCount = ngos.filter((n) => !approvals[n.uid]?.status).length;
  $("adminPendingBadge").textContent = t("adminPendingCount", { n: pendingCount });

  if (!ngos.length) {
    $("adminList").innerHTML = `<div class="empty-box">${esc(t("adminEmpty"))}</div>`;
    return;
  }

  $("adminList").innerHTML = ngos
    .map((ngo) => {
      const appDoc = approvals[ngo.uid];
      const st = appDoc?.status || "pending";
      const badgeCls =
        st === "approved" ? "pill-ok" : st === "rejected" ? "pill-bad" : "pill-sun";
      const badgeTxt =
        st === "approved"
          ? t("adminStatusApproved")
          : st === "rejected"
            ? t("adminStatusRejected")
            : t("adminStatusPending");

      return `
        <article class="admin-card">
          <div class="admin-info">
            <h3>
              <span>${esc(ngo.name)}</span>
              <span class="pill ${badgeCls}">${esc(badgeTxt)}</span>
            </h3>
            <div><code>${esc(ngo.uid)}</code></div>
            <div class="muted">${esc(fmtDateTime(ngo.createdAt))}</div>
          </div>
          <div class="admin-acts">
            <button type="button" class="btn btn-sm" data-admin-act="approved" data-uid="${esc(ngo.uid)}" ${st === "approved" ? "disabled" : ""}>${esc(t("approveBtn"))}</button>
            <button type="button" class="btn btn-sm danger" data-admin-act="rejected" data-uid="${esc(ngo.uid)}" ${st === "rejected" ? "disabled" : ""}>${esc(t("rejectBtn"))}</button>
          </div>
        </article>
      `;
    })
    .join("");
}

$("adminList").onclick = async (e) => {
  const b = e.target.closest("button[data-admin-act]");
  if (!b || !isAdmin) return;
  if (!demoMode && !navigator.onLine) return toast(t("valOfflineAction"));

  const status = b.dataset.adminAct;
  const targetUid = b.dataset.uid;

  if (demoMode) {
    adminCache.approvals[targetUid] = {
      status,
      reviewedBy: user.uid,
      reviewedAt: Date.now()
    };
    toast(t(status === "approved" ? "toastApproved" : "toastRejected"));
    renderAdminList();
    return;
  }

  b.disabled = true;

  try {
    await setDoc(ref("approvals", targetUid), {
      status,
      reviewedBy: user.uid,
      reviewedAt: serverTimestamp()
    });
    toast(t(status === "approved" ? "toastApproved" : "toastRejected"));
    await loadAdminData();
  } catch (err) {
    fail(err);
    b.disabled = false;
  }
};

// ---------- Tabs & Filters ----------
function setActiveTab(tabId) {
  currentTab = tabId;
  document.querySelectorAll(".tab").forEach((b) => {
    const active = b.dataset.t === tabId;
    b.classList.toggle("on", active);
    b.setAttribute("aria-pressed", String(active));
  });
  ["home", "history", "impact", "admin"].forEach((id) => {
    $(id).hidden = id !== tabId;
  });
  if (tabId === "admin" && isAdmin) loadAdminData();
}

document.querySelectorAll(".tab").forEach((b) => {
  b.onclick = () => setActiveTab(b.dataset.t);
});

["search", "fType", "fStatus", "fUrgency"].forEach((id) => {
  $(id).addEventListener("input", renderHome);
  $(id).addEventListener("change", renderHome);
});
$("hFilter").addEventListener("change", renderHistory);

// Refresh countdown labels every 30 seconds
setInterval(() => {
  if (isLive) {
    renderHome();
    renderImpact();
  }
}, 30000);

// ---------- Boot ----------
initTheme();
applyTranslations();
if (new URLSearchParams(location.search).get("demo") === "1") {
  enterDemoMode("ngo");
}
