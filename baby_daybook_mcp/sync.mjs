// Mirrors recent Baby Daybook activities into a Notion database, read-only for readers.
// Runs next to the MCP server inside the add-on; settings come from environment variables.
import { readFile, writeFile, rename } from "node:fs/promises";
import { BabyDaybookClient, decodeDailyAction, decodeFields, paths } from "/app/dist/index.js";

const env = process.env;
const NOTION_TOKEN = env.NOTION_TOKEN;
const DATABASE_ID = (env.NOTION_DATABASE_ID ?? "").replace(/-/g, "").match(/[0-9a-f]{32}/i)?.[0];
const EMAIL = env.SYNC_BD_EMAIL;
const PASSWORD = env.SYNC_BD_PASSWORD;
const INTERVAL_MS = Math.max(2, Number(env.SYNC_INTERVAL_MINUTES ?? 10)) * 60_000;
const DAYS = Math.max(1, Number(env.SYNC_DAYS ?? 14));
const TIME_ZONE = env.SYNC_TIME_ZONE || "Europe/Budapest";
const SESSION_FILE = "/data/sync-session.json";
const STATE_FILE = "/data/notion-sync.json";
const NOTION_VERSION = "2022-06-28";

const TYPE_LABELS = {
  sleeping: "Alvás", bottle: "Üveg", food: "Étel", drink: "Ital", diaper_change: "Pelenka",
  medicine: "Gyógyszer", bath: "Fürdés", walking_outside: "Séta", breastfeeding: "Szoptatás",
  pump: "Fejés", tummy_time: "Hason fekvés", temperature: "Láz", doctor: "Orvos",
};
const UNIT_LABELS = { drops: "csepp", g: "g", ml: "ml", oz: "oz", pcs: "db" };
const REACTIONS = { liked: "ízlett", neutral: "semleges", disliked: "nem ízlett" };

const log = (...args) => console.log("[notion-sync]", ...args);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function readJson(file, fallback) {
  try { return JSON.parse(await readFile(file, "utf8")); } catch { return fallback; }
}
async function writeJson(file, value) {
  await writeFile(`${file}.tmp`, JSON.stringify(value), { mode: 0o600 });
  await rename(`${file}.tmp`, file);
}

async function connect() {
  const onSessionChanged = async (session) => {
    if (session?.refreshToken) await writeJson(SESSION_FILE, { refreshToken: session.refreshToken });
  };
  const saved = await readJson(SESSION_FILE, undefined);
  if (saved?.refreshToken) {
    try { return await BabyDaybookClient.fromRefreshToken(saved.refreshToken, { onSessionChanged }); }
    catch (error) { log("saved session failed, signing in again:", error.message); }
  }
  if (!EMAIL || !PASSWORD) throw new Error("baby_daybook_email and baby_daybook_password are needed for the first sync");
  const client = await BabyDaybookClient.signInWithEmail(EMAIL, PASSWORD, { onSessionChanged });
  await onSessionChanged(client.session.snapshot);
  return client;
}

async function notion(method, path, body) {
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(`https://api.notion.com/v1/${path}`, {
      method,
      headers: {
        authorization: `Bearer ${NOTION_TOKEN}`,
        "notion-version": NOTION_VERSION,
        "content-type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (response.status === 429 && attempt < 5) {
      await sleep(Number(response.headers.get("retry-after") ?? 1) * 1000 + 250);
      continue;
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(`Notion ${method} ${path}: ${response.status} ${data.message ?? ""}`);
      error.status = response.status;
      throw error;
    }
    await sleep(350); // Notion allows about three requests a second.
    return data;
  }
}

function localIso(millis) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(millis)).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
}

function describe(activity, context) {
  const typeLabel = TYPE_LABELS[activity.type] || context.typeTitles.get(activity.type)?.trim() || activity.type?.trim() || "Egyéb";
  const group = activity.groupUid ? context.groupTitles.get(activity.groupUid) : undefined;
  const details = [];
  if (activity.volume > 0) details.push(`${activity.volume} ml`);
  if (activity.amount > 0) details.push(`${activity.amount} ${UNIT_LABELS[activity.amountUnit] ?? activity.amountUnit ?? ""}`.trim());
  if (activity.type === "diaper_change") {
    details.push(activity.pee && activity.poo ? "pisis + kakis" : activity.poo ? "kakis" : activity.pee ? "pisis" : "száraz");
  }
  if (activity.type === "breastfeeding") {
    if (activity.leftDuration > 0) details.push(`bal ${Math.round(activity.leftDuration / 60000)} perc`);
    if (activity.rightDuration > 0) details.push(`jobb ${Math.round(activity.rightDuration / 60000)} perc`);
  }
  if (activity.temperature > 0) details.push(`${activity.temperature} °C`);
  if (activity.hairWash) details.push("hajmosással");
  if (activity.reaction && REACTIONS[activity.reaction]) details.push(REACTIONS[activity.reaction]);

  let minutes = null;
  if (!activity.inProgress) {
    const ms = activity.duration > 0 ? activity.duration
      : activity.endMillis > activity.startMillis ? activity.endMillis - activity.startMillis : 0;
    if (ms > 0) minutes = Math.round(ms / 60000);
  }
  const title = [group ? `${typeLabel} – ${group}` : typeLabel, details.join(", ")].filter(Boolean).join(" · ");
  const date = { start: localIso(activity.startMillis), time_zone: TIME_ZONE };
  if (!activity.inProgress && activity.endMillis > activity.startMillis) date.end = localIso(activity.endMillis);
  // Select option names must be non-empty and may not contain commas.
  const option = (value, fallback) => String(value ?? "").replace(/,/g, " ").replace(/\s+/g, " ").trim().slice(0, 100) || fallback;
  const text = (value) => [{ type: "text", text: { content: String(value ?? "").slice(0, 1900) } }];

  return {
    "Bejegyzés": { title: text(title) },
    "Időpont": { date },
    "Típus": { select: { name: option(typeLabel, "Egyéb") } },
    "Részletek": { rich_text: text(details.join(", ")) },
    "Időtartam (perc)": { number: minutes },
    "Megjegyzés": { rich_text: text(activity.notes) },
    "Folyamatban": { checkbox: Boolean(activity.inProgress) },
    "Baba": { select: { name: option(context.babyName, "Baba") } },
    "Azonosító": { rich_text: text(activity.uid) },
  };
}

// Baby Daybook's Firestore has no index on startMillis (neither direction), so the
// records are listed once in full and then kept current through the svt sync stamp,
// the same field the app's own sync uses.
const FULL_RELOAD_MS = 24 * 3_600_000;
const cache = new Map(); // babyUid -> { byUid: Map, lastSvt: number, loadedAt: number }

async function runQuery(client, babyUid, structuredQuery) {
  const response = await fetch(`${client.firestore.baseUrl}/${paths.baby(babyUid)}:runQuery`, {
    method: "POST",
    headers: { authorization: `Bearer ${await client.session.getIdToken()}`, "content-type": "application/json" },
    body: JSON.stringify({ structuredQuery: { from: [{ collectionId: "dailyActions" }], ...structuredQuery } }),
  });
  const rows = await response.json().catch(() => undefined);
  if (!response.ok || !Array.isArray(rows)) {
    const message = (Array.isArray(rows) ? rows[0] : rows)?.error?.message ?? `HTTP ${response.status}`;
    throw new Error(`Firestore query failed: ${message}`);
  }
  return rows.filter((row) => row.document).map(({ document }) => ({
    ...decodeDailyAction(decodeFields(document.fields ?? {})),
    uid: document.name.split("/").pop(),
  }));
}

function remember(entry, activity) {
  entry.byUid.set(activity.uid, activity);
  if (typeof activity.svt === "number" && activity.svt > entry.lastSvt) entry.lastSvt = activity.svt;
}

async function recentActivities(client, babyUid, cutoff) {
  let entry = cache.get(babyUid);
  if (!entry || Date.now() - entry.loadedAt > FULL_RELOAD_MS) {
    entry = { byUid: new Map(), lastSvt: 0, loadedAt: Date.now() };
    const collection = paths.babyCollection(babyUid, "dailyActions");
    let pageToken;
    do {
      const page = await client.firestore.listPage(collection, { pageSize: 1000, includeDeleted: true, pageToken });
      for (const document of page.documents) remember(entry, { ...decodeDailyAction(document.data), uid: document.id });
      pageToken = page.nextPageToken;
    } while (pageToken);
    cache.set(babyUid, entry);
    log(`loaded ${entry.byUid.size} records for ${babyUid}`);
  } else {
    for (;;) {
      const changed = await runQuery(client, babyUid, {
        where: { fieldFilter: {
          field: { fieldPath: "svt" }, op: "GREATER_THAN",
          value: { timestampValue: new Date(entry.lastSvt).toISOString() },
        } },
        orderBy: [{ field: { fieldPath: "svt" }, direction: "ASCENDING" }],
        limit: 300,
      });
      const before = entry.lastSvt;
      for (const activity of changed) remember(entry, activity);
      if (changed.length < 300 || entry.lastSvt === before) break;
    }
  }
  return [...entry.byUid.values()].filter((activity) => (activity.startMillis ?? 0) >= cutoff);
}

let botUserId;

async function queryAllPages() {
  const pages = [];
  let cursor;
  do {
    const page = await notion("POST", `databases/${DATABASE_ID}/query`, {
      page_size: 100, ...(cursor ? { start_cursor: cursor } : {}),
    });
    pages.push(...page.results);
    cursor = page.has_more ? page.next_cursor : undefined;
  } while (cursor);
  return pages;
}

async function archive(pageId) {
  await notion("PATCH", `pages/${pageId}`, { archived: true }).catch((error) => {
    if (error.status !== 404) throw error;
  });
}

async function syncOnce(client) {
  const state = await readJson(STATE_FILE, {});
  const cutoff = Date.now() - DAYS * 86_400_000;
  const counts = { created: 0, updated: 0, archived: 0, reverted: 0 };

  // 1. Everything the database should show: live activities of the last DAYS days.
  const wanted = new Map();
  for (const baby of await client.listBabies()) {
    const babyClient = client.baby(baby.uid);
    const [groups, types] = await Promise.all([babyClient.listGroups(), babyClient.activityTypes.list()]);
    const context = {
      babyName: baby.name || "Baba",
      groupTitles: new Map(groups.map((group) => [group.uid, group.title])),
      typeTitles: new Map(types.map((type) => [type.uid, type.title])),
    };
    for (const activity of await recentActivities(client, baby.uid, cutoff)) {
      if (!activity.deleted) wanted.set(activity.uid, { activity, context });
    }
  }

  // 2. Reconcile what is in Notion: only rows this add-on wrote, unedited, inside the window.
  botUserId ??= (await notion("GET", "users/me")).id;
  const seen = new Set();
  for (const page of await queryAllPages()) {
    const uid = page.properties?.["Azonosító"]?.rich_text?.map((part) => part.plain_text).join("") ?? "";
    const entry = wanted.get(uid);
    const ours = page.created_by?.id === botUserId;
    if (!ours || !entry || seen.has(uid)) {
      // Rows added by hand, duplicates, deleted activities and rows older than the window go.
      await archive(page.id);
      if (state[uid]?.pageId === page.id) delete state[uid];
      counts.archived++;
      continue;
    }
    seen.add(uid);
    const editedByHand = page.last_edited_by?.id !== botUserId;
    const changed = state[uid]?.updatedMillis !== entry.activity.updatedMillis || state[uid]?.pageId !== page.id;
    if (editedByHand || changed) {
      try {
        await notion("PATCH", `pages/${page.id}`, { properties: describe(entry.activity, entry.context) });
        counts[editedByHand ? "reverted" : "updated"]++;
      } catch (error) {
        log(`skipped ${uid}: ${error.message}`);
        continue;
      }
    }
    state[uid] = { pageId: page.id, updatedMillis: entry.activity.updatedMillis };
  }

  // 3. New activities that have no row yet.
  for (const [uid, entry] of wanted) {
    if (seen.has(uid)) continue;
    let page;
    try {
      page = await notion("POST", "pages", {
        parent: { database_id: DATABASE_ID },
        properties: describe(entry.activity, entry.context),
      });
    } catch (error) {
      if (error.status !== 400) throw error;
      log(`skipped ${uid} (${entry.activity.type}): ${error.message}`);
      continue;
    }
    state[uid] = { pageId: page.id, updatedMillis: entry.activity.updatedMillis };
    counts.created++;
    await writeJson(STATE_FILE, state);
  }

  for (const uid of Object.keys(state)) if (!wanted.has(uid)) delete state[uid];
  await writeJson(STATE_FILE, state);
  if (Object.values(counts).some(Boolean)) {
    log(`created ${counts.created}, updated ${counts.updated}, reverted ${counts.reverted}, removed ${counts.archived}`);
  }
}

async function main() {
  if (!NOTION_TOKEN || !DATABASE_ID) {
    log("notion_token or notion_database_id is not set; sync is off");
    return;
  }
  log(`syncing the last ${DAYS} days every ${INTERVAL_MS / 60000} minutes`);
  let client;
  for (;;) {
    try {
      client ??= await connect();
      await syncOnce(client);
    } catch (error) {
      log("sync failed:", error.message);
      if (/auth|token|sign|credential|401|403/i.test(error.message)) client = undefined;
    }
    await sleep(INTERVAL_MS);
  }
}

main();
