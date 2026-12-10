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
// GET /api/site-documents - List all non-deleted site documents
router.get('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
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
        return res.json({ success: true, data: rows });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message || 'Failed to load site documents' });
    }
});
// POST /api/site-documents - Save a new site document record
router.post('/', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        const { title, category, siteId, siteName, documentDate, fileUrls, notes } = req.body || {};
        if (!title || !String(title).trim()) {
            return res.status(400).json({ success: false, error: 'Document title is required' });
        }
        if (!fileUrls || !String(fileUrls).trim()) {
            return res.status(400).json({ success: false, error: 'Please upload at least one file or photo' });
        }
        const id = `doc_${crypto_1.default.randomUUID().replace(/-/g, '').slice(0, 20)}`;
        const uploadedBy = req.user?.name || req.user?.phone || 'User';
        await db_1.default.query(`INSERT INTO site_documents (id, title, category, siteId, siteName, documentDate, fileUrls, notes, uploadedBy)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
            id,
            String(title).trim(),
            String(category || 'GENERAL').trim(),
            siteId ? String(siteId) : null,
            siteName ? String(siteName).trim() : null,
            documentDate ? String(documentDate).slice(0, 32) : null,
            String(fileUrls).trim(),
            notes ? String(notes).trim() : null,
            uploadedBy,
        ]);
        const [rows] = await db_1.default.query('SELECT id, title, category, siteId, siteName, documentDate, fileUrls, notes, uploadedBy, createdAt FROM site_documents WHERE id = ?', [id]);
        return res.status(201).json({ success: true, data: rows[0] });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message || 'Failed to save site document' });
    }
});
// DELETE /api/site-documents/:id - Soft delete a site document
router.delete('/:id', auth_1.requireAuth, (0, auth_1.requirePermission)('canAccessSite'), async (req, res) => {
    try {
        await db_1.default.query('UPDATE site_documents SET deletedAt = NOW() WHERE id = ?', [req.params.id]);
        return res.json({ success: true, message: 'Document deleted' });
    }
    catch (error) {
        return res.status(500).json({ success: false, error: error.message || 'Failed to delete document' });
    }
});
exports.default = router;
