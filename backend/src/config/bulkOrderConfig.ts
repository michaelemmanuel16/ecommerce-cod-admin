/**
 * Configuration constants for bulk order operations
 */

export const BULK_ORDER_CONFIG = {
  // Export limits
  EXPORT_MAX_RECORDS: 50000, // Rows per export (F-320, F-361). Above it the user narrows the date range; the file streams, so this is no memory limit

  // Import processing
  IMPORT_BATCH_SIZE: 50, // Number of orders to process in each batch

  // File size limits (in bytes)
  MAX_FILE_SIZE: 10 * 1024 * 1024, // 10MB max file size

  // Duplicate detection window (in milliseconds)
  DUPLICATE_DETECTION_WINDOW: 24 * 60 * 60 * 1000, // 24 hours

  RATE_LIMIT: {
    EXPORT: {
      WINDOW_MS: 5 * 60 * 1000, // 5 minutes
      MAX_REQUESTS: 5
    },
    IMPORT: {
      WINDOW_MS: 5 * 60 * 1000, // 5 minutes (reduced from 10 for easier testing)
      MAX_REQUESTS: 10 // Increased from 3 for testing
    }
  },

  PHONE_NUMBER: {
    MIN_LENGTH: 10,
    MAX_LENGTH: 20,
    DIGITS_MIN: 9, // Changed from 10 to support numbers written without a leading 0
    DIGITS_MAX: 15
  },

  ADDRESS: {
    MIN_LENGTH: 5,
    MAX_LENGTH: 500
  },

  NAME: {
    MAX_LENGTH: 100
  },

  NOTES: {
    MAX_LENGTH: 1000
  }
} as const;
