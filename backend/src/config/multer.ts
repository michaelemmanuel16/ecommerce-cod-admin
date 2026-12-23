import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { AppError } from '../middleware/errorHandler';
import { SEND_RULES, SendKind, sendKindOf } from '../services/messaging/media';

// Ensure uploads directory exists (used only when R2 is not configured)
export const uploadDir = path.join(__dirname, '../../uploads');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

// Images are buffered in memory so the controller can push them to R2
// (or write them to disk as a fallback). See uploadController.ts.
const storage = multer.memoryStorage();

/** What POST /api/upload accepts: images, and PDF for expense receipts (F-919). The screens read these values. */
export const UPLOAD_MIME_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/webp', 'application/pdf'];
export const UPLOAD_MAX_BYTES = 15 * 1024 * 1024;

const fileFilter = (_req: any, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
  if (UPLOAD_MIME_TYPES.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new AppError('Only JPEG, PNG, GIF, WebP images and PDF files are allowed (max 15 MB)', 400));
  }
};

// Configure multer for images (original)
export const upload = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: UPLOAD_MAX_BYTES,  // 15MB max file size
    files: 1,                    // Only 1 file per request (prevent DoS)
    fields: 10,                  // Max 10 form fields (prevent field flooding)
    parts: 20,                   // Max 20 parts in multipart (prevent multipart DoS)
    headerPairs: 100             // Max 100 header pairs
  }
});

// Memory storage for spreadsheet parsing
export const memoryStorage = multer.memoryStorage();

// File filter for spreadsheets - extension check only
// Note: MIME type validation is done in the controller after file is uploaded
// because file.buffer is not available during the filter stage
const spreadsheetFilter = (_req: any, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
  const allowedExtensions = ['.csv', '.xlsx', '.xls'];
  const ext = path.extname(file.originalname).toLowerCase();

  // First check extension
  if (!allowedExtensions.includes(ext)) {
    return cb(new AppError('Only CSV and Excel files are allowed', 400));
  }

  cb(null, true);
};

export const spreadsheetUpload = multer({
  storage: memoryStorage,
  fileFilter: spreadsheetFilter,
  limits: {
    fileSize: 10 * 1024 * 1024, // 10MB
    files: 1
  }
});

// Error handler for multer upload errors
export const handleUploadErrors = (err: any, _req: any, res: any, next: any) => {
  if (err instanceof multer.MulterError) {
    // Multer-specific errors
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ error: 'File too large (max 15MB). Use a JPEG, PNG, WebP or PDF file under 15 MB.' });
    }
    if (err.code === 'LIMIT_FILE_COUNT') {
      return res.status(400).json({ error: 'Too many files (max 1)' });
    }
    if (err.code === 'LIMIT_FIELD_COUNT') {
      return res.status(400).json({ error: 'Too many form fields' });
    }
    if (err.code === 'LIMIT_UNEXPECTED_FILE') {
      return res.status(400).json({ error: 'Unexpected file field' });
    }
    if (err.code === 'LIMIT_PART_COUNT') {
      return res.status(400).json({ error: 'Too many parts in multipart data' });
    }
    return res.status(400).json({ error: `Upload error: ${err.message}` });
  }

  // Pass other errors to error handler
  next(err);
};

// Profile photo (F-1222): jpeg, png, webp, up to 5 MB. Over the limit is 413, not 400.
export const AVATAR_MAX_BYTES = 5 * 1024 * 1024;

export const avatarUpload = multer({
  storage,
  fileFilter: (_req, file, cb) => {
    if (['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new AppError('Photo must be a JPEG, PNG or WebP image', 400));
    }
  },
  limits: { fileSize: AVATAR_MAX_BYTES, files: 1, fields: 5, parts: 10 }
});

export const handleAvatarErrors = (err: any, _req: any, _res: any, next: any) => {
  if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
    return next(new AppError('Photo is too large (max 5 MB)', 413));
  }
  if (err instanceof multer.MulterError) {
    return next(new AppError(`Upload error: ${err.message}`, 400));
  }
  next(err);
};

// Import upload (F-319): a file over the 10 MB limit is HTTP 413
export const handleImportUploadErrors = (err: any, req: any, res: any, next: any) => {
  if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
    return res.status(413).json({ message: 'File too large. The limit is 10 MB' });
  }
  return handleUploadErrors(err, req, res, next);
};

// File in a WhatsApp reply (limits per kind in SEND_RULES), in memory only. Over the limit is 413.
// Field `file`; the old field `image` still works and keeps its old error codes, for a screen not yet deployed.
const tooLarge = (field: string | undefined, kind: SendKind | null) => {
  const what = field === 'image' || kind === 'image' ? 'photo' : 'file';
  const max = kind ? SEND_RULES[kind].maxBytes : field === 'image' ? SEND_RULES.image.maxBytes : SEND_RULES.document.maxBytes;
  return new AppError(`The ${what} is too large (max ${max / (1024 * 1024)} MB)`, 413, field === 'image' ? 'IMAGE_TOO_LARGE' : 'FILE_TOO_LARGE');
};

const chatFileParser = multer({
  storage,
  defParamCharset: 'utf8', // a document keeps its own name, also with accents
  fileFilter: (_req, file, cb) => {
    if (sendKindOf(file.mimetype)) {
      cb(null, true);
    } else if (file.fieldname === 'image') {
      cb(new AppError('The photo must be a JPEG or PNG image', 400, 'INVALID_IMAGE_TYPE'));
    } else {
      cb(new AppError('Send a JPEG or PNG photo, an MP4 video, or a PDF, Word, Excel, PowerPoint or text file', 400, 'INVALID_FILE_TYPE'));
    }
  },
  limits: { fileSize: Math.max(...Object.values(SEND_RULES).map((r) => r.maxBytes)), files: 1, fields: 5, parts: 10 }
} as multer.Options).fields([{ name: 'file', maxCount: 1 }, { name: 'image', maxCount: 1 }]);

/** One file in either field, put on `req.file`. */
export const chatFileUpload = (req: any, res: any, next: any) => {
  chatFileParser(req, res, (err?: any) => {
    if (err) return next(err);
    const file: Express.Multer.File | undefined = req.files?.file?.[0] ?? req.files?.image?.[0];
    if (!file) return next();
    const kind = sendKindOf(file.mimetype)!;
    if (file.size > SEND_RULES[kind].maxBytes) return next(tooLarge(file.fieldname, kind));
    req.file = file;
    next();
  });
};

export const handleChatFileErrors = (err: any, _req: any, _res: any, next: any) => {
  if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
    return next(tooLarge(err.field, null));
  }
  if (err instanceof multer.MulterError) {
    return next(new AppError(`Upload error: ${err.message}`, 400, 'UPLOAD_ERROR'));
  }
  next(err);
};
