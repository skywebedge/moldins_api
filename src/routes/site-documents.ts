import express, { Request, Response } from 'express';
import crypto from 'crypto';
import pool from '../db';
import { requireAuth, requirePermission } from '../middleware/auth';

const router = express.Router();

// GET /api/site-documents - List all non-deleted site documents
router.get(
  '/',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { siteId, category, search } = req.query;
      const conditions: string[] = ['deletedAt IS NULL'];
      const params: any[] = [];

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

      const [rows] = await pool.query(sql, params);
      return res.json({ success: true, data: rows });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message || 'Failed to load site documents' });
    }
  }
);

// POST /api/site-documents - Save a new site document record
router.post(
  '/',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      const { title, category, siteId, siteName, documentDate, fileUrls, notes } = req.body || {};
      if (!title || !String(title).trim()) {
        return res.status(400).json({ success: false, error: 'Document title is required' });
      }
      if (!fileUrls || !String(fileUrls).trim()) {
        return res.status(400).json({ success: false, error: 'Please upload at least one file or photo' });
      }

      const id = `doc_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
      const uploadedBy = (req as any).user?.name || (req as any).user?.phone || 'User';

      await pool.query(
        `INSERT INTO site_documents (id, title, category, siteId, siteName, documentDate, fileUrls, notes, uploadedBy)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          String(title).trim(),
          String(category || 'GENERAL').trim(),
          siteId ? String(siteId) : null,
          siteName ? String(siteName).trim() : null,
          documentDate ? String(documentDate).slice(0, 32) : null,
          String(fileUrls).trim(),
          notes ? String(notes).trim() : null,
          uploadedBy,
        ]
      );

      const [rows]: any = await pool.query(
        'SELECT id, title, category, siteId, siteName, documentDate, fileUrls, notes, uploadedBy, createdAt FROM site_documents WHERE id = ?',
        [id]
      );

      return res.status(201).json({ success: true, data: rows[0] });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message || 'Failed to save site document' });
    }
  }
);

// DELETE /api/site-documents/:id - Soft delete a site document
router.delete(
  '/:id',
  requireAuth,
  requirePermission('canAccessSite'),
  async (req: Request, res: Response) => {
    try {
      await pool.query('UPDATE site_documents SET deletedAt = NOW() WHERE id = ?', [req.params.id]);
      return res.json({ success: true, message: 'Document deleted' });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: error.message || 'Failed to delete document' });
    }
  }
);

export default router;
