/**
 * 99 Media & Tech (i99.sa) — Private Vercel Blob Onboarding Sync Queue
 * Stores post-payment client onboarding payloads strictly inside the
 * private Vercel Blob store (`access: "private"`) until 99-VIE on the
 * owner's Mac pulls and acknowledges them.
 */
const PENDING_PREFIX = "onboarding/pending/";
const SAFE_ID_RE = /^ONB99-[A-Z0-9-]{4,48}$/;

let _blobOverride = null;

function getBlobClient() {
    if (_blobOverride) return _blobOverride;
    return require("@vercel/blob");
}

function isQueueConfigured() {
    return Boolean(_blobOverride || process.env.BLOB_READ_WRITE_TOKEN);
}

async function readStreamToText(stream) {
    if (!stream) return "";
    if (typeof stream === "string") return stream;
    if (typeof Response !== "undefined") {
        return await new Response(stream).text();
    }
    const chunks = [];
    for await (const chunk of stream) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks).toString("utf8");
}

async function enqueueOnboarding(payload) {
    if (!isQueueConfigured()) {
        return { queued: false, reason: "BLOB_NOT_CONFIGURED" };
    }
    const id = String((payload && payload.onboarding_id) || "").trim();
    if (!SAFE_ID_RE.test(id)) {
        return { queued: false, reason: "INVALID_ID" };
    }
    const blob = getBlobClient();
    const pathname = `${PENDING_PREFIX}${id}.json`;
    const body = JSON.stringify(
        Object.assign({}, payload, { queued_at_utc: new Date().toISOString() }),
        null,
        2
    );
    await blob.put(pathname, body, {
        access: "private",
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType: "application/json; charset=utf-8"
    });
    return { queued: true, pathname };
}

async function listPendingOnboardings() {
    if (!isQueueConfigured()) {
        return [];
    }
    const blob = getBlobClient();
    const res = await blob.list({ prefix: PENDING_PREFIX, limit: 100 });
    const blobs = (res && Array.isArray(res.blobs) ? res.blobs : []).slice();
    blobs.sort((a, b) => new Date(a.uploadedAt || 0).getTime() - new Date(b.uploadedAt || 0).getTime());

    const items = [];
    for (const entry of blobs) {
        if (!entry || !entry.pathname || !entry.pathname.endsWith(".json")) continue;
        try {
            const fetched = await blob.get(entry.pathname, { access: "private", useCache: false });
            if (!fetched || fetched.statusCode !== 200 || !fetched.stream) continue;
            const text = await readStreamToText(fetched.stream);
            const parsed = JSON.parse(text);
            if (parsed && parsed.onboarding_id) {
                items.push(parsed);
            }
        } catch (_) {
            // Skip malformed entry without breaking other pending items
        }
    }
    return items;
}

async function ackOnboardings(ids) {
    if (!isQueueConfigured()) return [];
    const safeIds = (Array.isArray(ids) ? ids : [])
        .map((x) => String(x || "").trim())
        .filter((x) => SAFE_ID_RE.test(x));
    if (safeIds.length === 0) return [];

    const blob = getBlobClient();
    const paths = safeIds.map((id) => `${PENDING_PREFIX}${id}.json`);
    await blob.del(paths);
    return safeIds;
}

module.exports = {
    PENDING_PREFIX,
    SAFE_ID_RE,
    isQueueConfigured,
    enqueueOnboarding,
    listPendingOnboardings,
    ackOnboardings,
    _setBlobClientForTests: (mock) => { _blobOverride = mock; }
};
