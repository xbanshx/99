/**
 * 99 Media & Tech (i99.sa) — Authenticated Onboarding Sync Endpoint for 99-VIE
 * Path: GET / POST /api/client-onboarding-sync
 *
 * Security:
 * - Strictly requires `Authorization: Bearer <I99_SYNC_TOKEN>` (timingSafeEqual)
 * - Fail-closed 503 if `I99_SYNC_TOKEN` is unset on server
 * - Never cached (`Cache-Control: no-store`, `X-Robots-Tag: noindex, nofollow`)
 */
const crypto = require("crypto");
const core = require("../lib/i99-request-core");
const syncQueue = require("../lib/i99-sync-queue");

function verifyBearer(req) {
    const expected = String(process.env.I99_SYNC_TOKEN || "").trim();
    if (!expected || expected.length < 16) {
        return { ok: false, status: 503, error: "SYNC_NOT_CONFIGURED" };
    }
    const authHeader = String((req.headers && (req.headers.authorization || req.headers.Authorization)) || "").trim();
    if (!authHeader.startsWith("Bearer ")) {
        return { ok: false, status: 401, error: "UNAUTHORIZED" };
    }
    const provided = authHeader.slice(7).trim();
    const a = Buffer.from(provided, "utf8");
    const b = Buffer.from(expected, "utf8");
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return { ok: false, status: 401, error: "UNAUTHORIZED" };
    }
    return { ok: true };
}

async function handler(req, res) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Robots-Tag", "noindex, nofollow");

    if (req.method !== "GET" && req.method !== "POST") {
        res.setHeader("Allow", "GET, POST");
        return res.status(405).json({ ok: false, error: "METHOD_NOT_ALLOWED" });
    }

    const auth = verifyBearer(req);
    if (!auth.ok) {
        return res.status(auth.status).json({ ok: false, error: auth.error });
    }

    try {
        if (req.method === "GET") {
            const items = await syncQueue.listPendingOnboardings();
            return res.status(200).json({
                ok: true,
                queue_configured: syncQueue.isQueueConfigured(),
                count: items.length,
                items
            });
        }

        // POST: acknowledge synced onboarding_ids so they are cleared from pending queue
        const parsed = await core.parseRequestBody(req);
        const ackIds = (parsed && parsed.data && parsed.data.ack_ids) || [];
        const acked = await syncQueue.ackOnboardings(ackIds);
        return res.status(200).json({
            ok: true,
            acked_count: acked.length,
            acked_ids: acked
        });
    } catch (err) {
        return res.status(502).json({
            ok: false,
            error: "SYNC_STORAGE_ERROR",
            detail: String((err && err.message) || "Storage unavailable").slice(0, 120)
        });
    }
}

module.exports = handler;
