const fs = require('fs');
const path = require('path');

// Maximum age for log directories (24 hours)
const MAX_LOG_AGE_MS = 24 * 60 * 60 * 1000;

// Maximum total size for logs directory (500 MB)
const MAX_LOGS_SIZE_BYTES = 500 * 1024 * 1024;

// Clean up old log directories and screenshots to prevent disk exhaustion
async function cleanupOldLogs(logsDir, logger = null) {
  try {
    if (!fs.existsSync(logsDir)) return;

    const now = Date.now();
    let totalSize = 0;
    const dirs = [];

    // Scan all directories in logs/
    for (const entry of fs.readdirSync(logsDir)) {
      const fullPath = path.join(logsDir, entry);
      try {
        const stat = fs.statSync(fullPath);
        if (!stat.isDirectory()) continue;

        const age = now - stat.mtimeMs;
        const size = getDirSize(fullPath);
        totalSize += size;

        dirs.push({ path: fullPath, age, size, mtime: stat.mtimeMs, name: entry });
      } catch (_) {}
    }

    if (logger) {
      logger.info({ totalSize: Math.round(totalSize / 1024 / 1024), dirCount: dirs.length }, 'log-rotation: scanned logs directory');
    }

    // Remove logs older than 24 hours
    let cleaned = 0;
    for (const dir of dirs) {
      if (dir.age > MAX_LOG_AGE_MS) {
        try {
          fs.rmSync(dir.path, { recursive: true, force: true });
          if (logger) {
            logger.info({ dir: dir.name, ageHours: Math.round(dir.age / 1000 / 60 / 60) }, 'log-rotation: removed old log directory');
          }
          cleaned++;
          totalSize -= dir.size;
        } catch (e) {
          if (logger) {
            logger.warn({ dir: dir.name, err: e.message }, 'log-rotation: failed to remove old log (non-fatal)');
          }
        }
      }
    }

    // If total size exceeds limit, remove oldest directories until under limit
    if (totalSize > MAX_LOGS_SIZE_BYTES) {
      const sortedByAge = dirs.sort((a, b) => a.mtime - b.mtime);
      for (const dir of sortedByAge) {
        if (totalSize <= MAX_LOGS_SIZE_BYTES) break;
        try {
          fs.rmSync(dir.path, { recursive: true, force: true });
          if (logger) {
            logger.info({ dir: dir.name, sizeKB: Math.round(dir.size / 1024) }, 'log-rotation: removed log to reduce disk usage');
          }
          totalSize -= dir.size;
          cleaned++;
        } catch (e) {
          if (logger) {
            logger.warn({ dir: dir.name, err: e.message }, 'log-rotation: failed to remove log for space (non-fatal)');
          }
        }
      }
    }

    if (cleaned > 0 && logger) {
      logger.info({ cleaned, remainingMB: Math.round(totalSize / 1024 / 1024) }, 'log-rotation: cleanup complete');
    }
  } catch (e) {
    if (logger) {
      logger.warn({ err: e.message }, 'log-rotation: cleanup failed (non-fatal)');
    }
  }
}

// Get directory size recursively
function getDirSize(dirPath) {
  let size = 0;
  try {
    for (const entry of fs.readdirSync(dirPath)) {
      const fullPath = path.join(dirPath, entry);
      try {
        const stat = fs.statSync(fullPath);
        if (stat.isDirectory()) {
          size += getDirSize(fullPath);
        } else {
          size += stat.size;
        }
      } catch (_) {}
    }
  } catch (_) {}
  return size;
}

module.exports = { cleanupOldLogs, getDirSize, MAX_LOG_AGE_MS, MAX_LOGS_SIZE_BYTES };
