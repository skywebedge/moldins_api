"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const crypto_1 = __importDefault(require("crypto"));
const db_1 = __importDefault(require("../db"));
const auth_1 = require("../middleware/auth");
const router = express_1.default.Router();
const PIN_LOCK_RE = /\[PIN_LOCK:([a-f0-9]+)\]/i;
function hashPin(pin) {
    return crypto_1.default.createHash('sha256').update(String(pin).trim()).digest('hex').slice(0, 16);
}
function formatDocRow(row) {
    const rawNotes = String(row.notes || '');
    const isLocked = PIN_LOCK_RE.test(rawNotes);
    const cleanNotes = rawNotes.replace(PIN_LOCK_RE, '').trim() || null;
    return {
        ...row,
        notes: cleanNotes,
        isLocked,
        fileUrls: isLocked ? '' : row.fileUrls,
    };
}
// GET /api/site-documents - List all non-deleted site documents
router.get('/', auth_1.requireAuth, async (req, res) => {
    try {
        const { siteId, category, search } = req.query;
        const conditions = ['deletedAt IS NULL'];
        const params = [];
        if (siteId && siteId !== 'ALL') {
            conditions.push('siteId = ?');
            params.push(String(siteId));
        }
        if (category && category !== 'ALL') {
            conditions.push('category = ?');
            params.push(String(category));
        }
        if (search && String(search).trim()) {
            const q = `%${String(search).trim()}%`;
            conditions.push('(title LIKE ? OR siteName LIKE ? OR notes LIKE ?)');
            params.push(q, q, q);
        }
        const sql = `SELECT id, title, category, siteId, siteName, documentDate, fileUrls, notes, uploadedBy, createdAt
        FROM site_documents
        WHERE ${conditions.join(' AND ')}
        ORDER BY createdAt DESC
        LIMIT 300`;
        const [rows] = await db_1.default.query(sql, params);
        const formatted = Array.isArray(rows) ? rows.map(formatDocRow) : [];
        return res.json({ success: true, data: formatted });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message || 'Failed to load site documents' });
    }
});
// POST /api/site-documents - Save a new site document record
router.post('/', auth_1.requireAuth, async (req, res) => {
    try {
        const { title, category, siteId, siteName, documentDate, fileUrls, notes, lockPin } = req.body || {};
        if (!title || !String(title).trim()) {
            return res.status(400).json({ success: false, error: 'Document title is required' });
        }
        if (!fileUrls || !String(fileUrls).trim()) {
            return res.status(400).json({ success: false, error: 'Please upload at least one file or photo' });
        }
        const id = `doc_${crypto_1.default.randomUUID().replace(/-/g, '').slice(0, 20)}`;
        const uploadedBy = req.user?.name || req.user?.phone || 'User';
        const pinClean = lockPin ? String(lockPin).trim() : '';
        const finalNotes = [
            notes ? String(notes).trim() : '',
            pinClean.length >= 4 ? `[PIN_LOCK:${hashPin(pinClean)}]` : '',
        ]
            .filter(Boolean)
            .join(' ')
            .trim() || null;
        await db_1.default.query(`INSERT INTO site_documents (id, title, category, siteId, siteName, documentDate, fileUrls, notes, uploadedBy)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
            id,
            String(title).trim(),
            String(category || 'GENERAL').trim(),
            siteId ? String(siteId) : null,
            siteName ? String(siteName).trim() : null,
            documentDate ? String(documentDate).slice(0, 32) : null,
            String(fileUrls).trim(),
            finalNotes,
            uploadedBy,
        ]);
        const [rows] = await db_1.default.query('SELECT id, title, category, siteId, siteName, documentDate, fileUrls, notes, uploadedBy, createdAt FROM site_documents WHERE id = ?', [id]);
        return res.status(201).json({ success: true, data: formatDocRow(rows[0]) });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message || 'Failed to save site document' });
    }
});
// PATCH /api/site-documents/:id/lock - Lock a document with a PIN
router.patch('/:id/lock', auth_1.requireAuth, async (req, res) => {
    try {
        const pin = String(req.body?.pin || '').trim();
        if (pin.length < 4) {
            return res.status(400).json({ success: false, error: 'PIN must be at least 4 characters' });
        }
        const [rows] = await db_1.default.query('SELECT id, notes FROM site_documents WHERE id = ? AND deletedAt IS NULL', [req.params.id]);
        if (!rows || rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Document not found' });
        }
        const cleanNotes = String(rows[0].notes || '').replace(PIN_LOCK_RE, '').trim();
        const updatedNotes = [cleanNotes, `[PIN_LOCK:${hashPin(pin)}]`].filter(Boolean).join(' ');
        await db_1.default.query('UPDATE site_documents SET notes = ? WHERE id = ?', [updatedNotes, req.params.id]);
        return res.json({ success: true, isLocked: true });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message || 'Failed to lock document' });
    }
});
// POST /api/site-documents/:id/unlock - Verify PIN to view or permanently unlock document
router.post('/:id/unlock', auth_1.requireAuth, async (req, res) => {
    try {
        const pin = String(req.body?.pin || '').trim();
        const permanent = Boolean(req.body?.permanent);
        const [rows] = await db_1.default.query('SELECT id, fileUrls, notes FROM site_documents WHERE id = ? AND deletedAt IS NULL', [req.params.id]);
        if (!rows || rows.length === 0) {
            return res.status(404).json({ success: false, error: 'Document not found' });
        }
        const rawNotes = String(rows[0].notes || '');
        const match = rawNotes.match(PIN_LOCK_RE);
        if (!match) {
            return res.json({ success: true, fileUrls: rows[0].fileUrls, isLocked: false });
        }
        if (hashPin(pin) !== match[1]) {
            return res.status(403).json({ success: false, error: 'गलत पिन (Incorrect PIN)' });
        }
        if (permanent) {
            const cleanNotes = rawNotes.replace(PIN_LOCK_RE, '').trim() || null;
            await db_1.default.query('UPDATE site_documents SET notes = ? WHERE id = ?', [cleanNotes, req.params.id]);
        }
        return res.json({
            success: true,
            fileUrls: rows[0].fileUrls,
            isLocked: !permanent,
        });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message || 'Failed to unlock document' });
    }
});
// DELETE /api/site-documents/:id - Soft delete a site document
router.delete('/:id', auth_1.requireAuth, async (req, res) => {
    try {
        await db_1.default.query('UPDATE site_documents SET deletedAt = NOW() WHERE id = ?', [req.params.id]);
        return res.json({ success: true, message: 'Document deleted' });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message || 'Failed to delete document' });
    }
});
exports.default = router;
