import express, { Request, Response } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { requireAuth } from '../middleware/auth';
import prisma from '../prisma';

const router = express.Router();

// Ensure uploads folder always lives inside the API root (works from src/ or dist/)
export const uploadsDir = path.resolve(__dirname, '../../uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

// Disallowed dangerous executable extensions
const DANGEROUS_EXTENSIONS = new Set([
  'exe', 'bat', 'cmd', 'sh', 'php', 'phtml', 'py', 'pl', 'jsp', 'asp', 'aspx', 'cgi',
  'com', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'msc', 'jar', 'bin'
]);

// Allowed extension map with human category
const ALLOWED_EXTENSIONS = new Set([
  // Images
  'jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'svg', 'heic', 'heif', 'jfif',
  // Documents
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'csv', 'txt', 'rtf',
  // Archives
  'zip', 'rar', '7z', 'tar', 'gz',
  // Video
  'mp4', 'mov', 'avi', 'webm', 'mkv', 'm4v'
]);

function inferExtFromMime(mimeType?: string): string {
  const mt = String(mimeType || '').toLowerCase();
  if (mt.includes('jpeg') || mt.includes('jpg')) return 'jpg';
  if (mt.includes('png')) return 'png';
  if (mt.includes('webp')) return 'webp';
  if (mt.includes('gif')) return 'gif';
  if (mt.includes('heic')) return 'heic';
  if (mt.includes('heif')) return 'heif';
  if (mt.includes('pdf')) return 'pdf';
  return '';
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    if (!fs.existsSync(uploadsDir)) {
      fs.mkdirSync(uploadsDir, { recursive: true });
    }
    cb(null, uploadsDir);
  },
  filename: (_req, file, cb) => {
    const rawExt = path.extname(file.originalname).toLowerCase().replace('.', '');
    const cleanExt = rawExt || inferExtFromMime(file.mimetype) || 'bin';
    const timestamp = Date.now();
    const random = Math.round(Math.random() * 1e9);
    // Sanitize base name
    const sanitizedBase = path.basename(file.originalname || 'upload', rawExt ? `.${rawExt}` : '')
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .slice(0, 30) || 'upload';
    cb(null, `${timestamp}-${random}-${sanitizedBase}.${cleanExt}`);
  },
});

const upload = multer({
  storage,
  limits: {
    fileSize: 100 * 1024 * 1024, // 100MB maximum limit
  },
  fileFilter: (_req, file, cb) => {
    const rawExt = path.extname(file.originalname).toLowerCase().replace('.', '');
    const ext = rawExt || inferExtFromMime(file.mimetype);
    if (DANGEROUS_EXTENSIONS.has(ext)) {
      return cb(new Error(`Security Alert: Executable or script files (.${ext}) are not permitted.`));
    }
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      return cb(new Error(`Unsupported file type (.${ext || 'unknown'}). Allowed: Images, PDF, Excel, Word, ZIP, and Videos.`));
    }
    cb(null, true);
  },
});

// Middleware supporting single file OR multiple files under 'file' or 'files'
const multiUpload = upload.fields([
  { name: 'file', maxCount: 1 },
  { name: 'files', maxCount: 10 },
]);

// POST /api/upload - Reusable Upload (Supports single & multiple, documents, images, GPS metadata)
router.post('/', requireAuth, (req: Request, res: Response) => {
  multiUpload(req, res, async (err: any) => {
    if (err) {
      console.error('File upload error:', err);
      const isSizeError = err.code === 'LIMIT_FILE_SIZE';
      return res.status(400).json({
        success: false,
        error: isSizeError
          ? 'File exceeds maximum permitted size (100 MB).'
          : err.message || 'File upload failed. Please try again.',
      });
    }

    const filesDict = req.files as { [fieldname: string]: Express.Multer.File[] } | undefined;
    const singleFile = req.file;

    const uploadedFiles: Express.Multer.File[] = [];
    if (singleFile) uploadedFiles.push(singleFile);
    if (filesDict?.file) uploadedFiles.push(...filesDict.file);
    if (filesDict?.files) uploadedFiles.push(...filesDict.files);

    if (uploadedFiles.length === 0) {
      return res.status(400).json({
        success: false,
        error: 'No files provided. Please select at least one file or photo.',
      });
    }

    try {
      const user = (req as any).user;
      const {
        entityType,
        entityId,
        latitude,
        longitude,
        accuracy,
        capturedAt,
        isGpsMissing,
      } = req.body;

      const numLat = latitude ? parseFloat(latitude) : null;
      const numLng = longitude ? parseFloat(longitude) : null;
      const numAcc = accuracy ? parseFloat(accuracy) : null;
      const boolGpsMissing = isGpsMissing === 'true' || isGpsMissing === true || (!numLat && !numLng);
      const captureDate = capturedAt ? new Date(capturedAt) : new Date();

      const savedFiles = await Promise.all(
        uploadedFiles.map(async (file) => {
          const fileUrl = `/uploads/${file.filename}`;
          const ext = path.extname(file.originalname).toLowerCase().replace('.', '');

          let attachmentRecord = null;
          if (entityType && entityId) {
            attachmentRecord = await prisma.attachment.create({
              data: {
                entityType: String(entityType),
                entityId: String(entityId),
                fileName: file.originalname,
                fileUrl,
                fileType: ext,
                fileSize: file.size,
                latitude: numLat !== null ? numLat : undefined,
                longitude: numLng !== null ? numLng : undefined,
                accuracy: numAcc !== null ? numAcc : undefined,
                capturedAt: captureDate,
                isGpsMissing: boolGpsMissing,
                createdBy: user?.name || user?.email || 'SYSTEM',
              },
            });
          }

          return {
            id: attachmentRecord?.id || undefined,
            url: fileUrl,
            filename: file.filename,
            originalName: file.originalname,
            size: file.size,
            mimeType: file.mimetype,
            ext,
            latitude: numLat,
            longitude: numLng,
            accuracy: numAcc,
            capturedAt: captureDate.toISOString(),
            isGpsMissing: boolGpsMissing,
          };
        })
      );

      // Backwards-compatible response for both json.url and json.data.fileUrl callers
      const primary = savedFiles[0];
      return res.json({
        success: true,
        message: 'Upload completed successfully',
        url: primary.url,
        filename: primary.filename,
        originalName: primary.originalName,
        size: primary.size,
        data: {
          ...primary,
          fileUrl: primary.url,
        },
        files: savedFiles,
        count: savedFiles.length,
      });
    } catch (dbErr: any) {
      console.error('Error saving attachment records:', dbErr);
      return res.status(500).json({
        success: false,
        error: 'Files saved to disk, but error recording metadata: ' + dbErr.message,
      });
    }
  });
});

// POST /api/upload/base64 - JSON base64 fallback for proxies/WAFs that strip multipart bodies
router.post('/base64', requireAuth, async (req: Request, res: Response) => {
  try {
    const { fileName, mimeType, base64 } = req.body || {};
    if (!base64 || typeof base64 !== 'string') {
      return res.status(400).json({
        success: false,
        error: 'No image data provided.',
      });
    }

    const match = base64.match(/^data:([^;]+);base64,(.+)$/);
    const detectedMime = match?.[1] || mimeType || 'image/jpeg';
    const rawBase64 = match?.[2] || base64;
    const buffer = Buffer.from(rawBase64, 'base64');

    if (!buffer.length) {
      return res.status(400).json({ success: false, error: 'Invalid empty image payload.' });
    }
    if (buffer.length > 15 * 1024 * 1024) {
      return res.status(400).json({ success: false, error: 'Image exceeds 15 MB limit.' });
    }

    const rawExt = path.extname(String(fileName || '')).toLowerCase().replace('.', '');
    const ext = rawExt || inferExtFromMime(detectedMime) || 'jpg';
    if (DANGEROUS_EXTENSIONS.has(ext) || !ALLOWED_EXTENSIONS.has(ext)) {
      return res.status(400).json({ success: false, error: `Unsupported file type (.${ext}).` });
    }

    if (!fs.existsSync(uploadsDir)) {
      fs.mkdirSync(uploadsDir, { recursive: true });
    }

    const sanitizedBase =
      path
        .basename(String(fileName || 'photo'), rawExt ? `.${rawExt}` : '')
        .replace(/[^a-zA-Z0-9_-]/g, '_')
        .slice(0, 30) || 'photo';
    const finalName = `${Date.now()}-${Math.round(Math.random() * 1e9)}-${sanitizedBase}.${ext}`;
    fs.writeFileSync(path.join(uploadsDir, finalName), buffer);

    const fileUrl = `/uploads/${finalName}`;
    const primary = {
      url: fileUrl,
      filename: finalName,
      originalName: fileName || finalName,
      size: buffer.length,
      mimeType: detectedMime,
      ext,
    };

    return res.json({
      success: true,
      message: 'Upload completed successfully',
      url: primary.url,
      filename: primary.filename,
      originalName: primary.originalName,
      size: primary.size,
      data: {
        ...primary,
        fileUrl: primary.url,
      },
      files: [primary],
      count: 1,
    });
  } catch (err: any) {
    console.error('Base64 upload error:', err);
    return res.status(500).json({
      success: false,
      error: err?.message || 'Image upload failed. Please retry.',
    });
  }
});

export default router;
