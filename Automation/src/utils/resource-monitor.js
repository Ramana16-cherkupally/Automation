const os = require('os');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const defaultLogger = require('./logger');

// tasklist/wmic/taskkill are Windows-only. On Linux (containers) running them
// just spams "command not found" to stderr — these helpers no-op there.
const IS_WINDOWS = process.platform === 'win32';

// Thresholds for resource exhaustion
const LIMITS = {
  MAX_CHROME_PROCESSES: 50,          // Allow up to 50 Chrome processes (increased for dev)
  MAX_MEMORY_MB: 2000,               // Warn if process uses >2 GB (increased for dev)
  MAX_TEMP_GB: 10,                   // Abort if temp dir >10 GB (increased for dev)
  MAX_DISK_USED_PERCENT: 95,         // Abort if disk >95% full
  MIN_FREE_DISK_GB: 0.5,             // Abort if <0.5 GB free
  FD_WARNING_PERCENT: 90,            // Warn if file descriptors >90% used
};

class ResourceMonitor {
  constructor(logger = null) {
    this.logger = logger;
    this.checkCount = 0;
    this.lastCleanup = Date.now();
  }

  log(level, msg, data = {}) {
    // Route through pino (passed-in or default) so output obeys LOG_LEVEL and
    // doesn't unconditionally hit stdout → CloudWatch.
    const log = this.logger || defaultLogger;
    log[level](data, msg);
  }

  // Check all resource limits, return { safe: bool, issues: [] }
  checkResources() {
    const issues = [];
    const warnings = [];

    // 1. Check Chrome process count
    try {
      const chromeCount = this.getChromeProcessCount();
      if (chromeCount > LIMITS.MAX_CHROME_PROCESSES) {
        issues.push(`Too many Chrome processes: ${chromeCount} > ${LIMITS.MAX_CHROME_PROCESSES}`);
      } else if (chromeCount > 3) {
        warnings.push(`High Chrome count: ${chromeCount} (limit: ${LIMITS.MAX_CHROME_PROCESSES})`);
      }
    } catch (e) {
      this.log('warn', 'Could not check Chrome processes', { err: e.message });
    }

    // 2. Check memory usage
    try {
      const memMB = process.memoryUsage().heapUsed / 1024 / 1024;
      if (memMB > LIMITS.MAX_MEMORY_MB) {
        issues.push(`Memory usage too high: ${Math.round(memMB)}MB > ${LIMITS.MAX_MEMORY_MB}MB`);
      } else if (memMB > LIMITS.MAX_MEMORY_MB * 0.7) {
        warnings.push(`Memory climbing: ${Math.round(memMB)}MB (limit: ${LIMITS.MAX_MEMORY_MB}MB)`);
      }
    } catch (e) {
      this.log('warn', 'Could not check memory', { err: e.message });
    }

    // 3. Check temp directory size
    try {
      const tempGB = this.getTempDirSizeGB();
      if (tempGB > LIMITS.MAX_TEMP_GB) {
        issues.push(`Temp directory too large: ${tempGB.toFixed(1)}GB > ${LIMITS.MAX_TEMP_GB}GB`);
      } else if (tempGB > LIMITS.MAX_TEMP_GB * 0.7) {
        warnings.push(`Temp dir growing: ${tempGB.toFixed(1)}GB (limit: ${LIMITS.MAX_TEMP_GB}GB)`);
      }
    } catch (e) {
      this.log('warn', 'Could not check temp directory', { err: e.message });
    }

    // 4. Check disk space (non-critical — warning only, skip if fails)
    try {
      const diskStats = this.getDiskStats();
      if (diskStats.freeGB < LIMITS.MIN_FREE_DISK_GB) {
        issues.push(`Insufficient disk space: ${diskStats.freeGB.toFixed(1)}GB < ${LIMITS.MIN_FREE_DISK_GB}GB`);
      } else if (diskStats.usedPercent > LIMITS.MAX_DISK_USED_PERCENT) {
        warnings.push(`Disk nearly full: ${diskStats.usedPercent}% used`);
      }
    } catch (e) {
      // Disk check is non-critical — skip if it fails (may be permission/platform issue)
      // Log only at trace level to avoid noise
    }

    // 5. Check file descriptors (rough estimate on Windows via process handles)
    try {
      const fdUsagePercent = this.getFileDescriptorUsagePercent();
      if (fdUsagePercent > LIMITS.FD_WARNING_PERCENT) {
        warnings.push(`File descriptor usage high: ${fdUsagePercent}%`);
      }
    } catch (e) {
      // FD check is optional
    }

    if (warnings.length > 0) {
      this.log('warn', 'Resource warnings', { warnings });
    }

    const safe = issues.length === 0;
    return { safe, issues, warnings };
  }

  // Perform aggressive cleanup if resources are tight
  async aggressiveCleanup() {
    const now = Date.now();
    const timeSinceLastCleanup = now - this.lastCleanup;

    // Don't run cleanup too frequently
    if (timeSinceLastCleanup < 30000) {
      return;
    }

    this.log('info', 'Running aggressive resource cleanup');

    try {
      // 1. Kill all stale Chrome processes (even recent ones)
      this.killAllChromeProcesses();

      // 2. Clear all temp dirs aggressively (even recent ones)
      this.clearTempDirs();

      // 3. Force garbage collection if available
      if (global.gc) {
        global.gc(true);
      }

      this.lastCleanup = now;
      this.log('info', 'Aggressive cleanup complete');
    } catch (e) {
      this.log('warn', 'Aggressive cleanup failed', { err: e.message });
    }
  }

  // Get count of Chrome processes
  getChromeProcessCount() {
    if (!IS_WINDOWS) return 0;  // tasklist is Windows-only; skip the count on Linux
    try {
      const output = execSync('tasklist /FI "IMAGENAME eq chrome.exe" /NH', { encoding: 'utf8', timeout: 5000 });
      const lines = output.split('\n').filter(l => l.trim().length > 0);
      return lines.length;
    } catch (e) {
      throw new Error(`Failed to count Chrome processes: ${e.message}`);
    }
  }

  // Kill all Chrome processes (force)
  killAllChromeProcesses() {
    if (!IS_WINDOWS) return;  // taskkill is Windows-only
    try {
      execSync('taskkill /F /IM chrome.exe 2>nul', { timeout: 5000, stdio: 'ignore' });
      this.log('info', 'Killed all Chrome processes');
    } catch (_) {
      // Ignore errors — taskkill might fail if no processes exist
    }
  }

  // Get total size of temp directory
  getTempDirSizeGB() {
    const tmpDir = os.tmpdir();
    let totalSize = 0;

    try {
      const walk = (dir) => {
        for (const entry of fs.readdirSync(dir)) {
          try {
            const fullPath = path.join(dir, entry);
            const stat = fs.statSync(fullPath);
            if (stat.isDirectory()) {
              walk(fullPath);
            } else {
              totalSize += stat.size;
            }
          } catch (_) {}
        }
      };
      walk(tmpDir);
    } catch (e) {
      throw new Error(`Failed to calculate temp dir size: ${e.message}`);
    }

    return totalSize / 1024 / 1024 / 1024;
  }

  // Clear temp directories aggressively
  clearTempDirs() {
    const tmpDir = os.tmpdir();
    let cleaned = 0;

    try {
      for (const entry of fs.readdirSync(tmpDir)) {
        // Only remove automation-related temp dirs, not all temp dirs
        if (!entry.startsWith('chrome-') && !entry.startsWith('lighthouse.')) continue;

        const fullPath = path.join(tmpDir, entry);
        try {
          fs.rmSync(fullPath, { recursive: true, force: true });
          cleaned++;
        } catch (_) {}
      }

      if (cleaned > 0) {
        this.log('info', 'Cleared temp directories', { count: cleaned });
      }
    } catch (e) {
      this.log('warn', 'Failed to clear temp dirs', { err: e.message });
    }
  }

  // Get disk usage stats (Windows)
  getDiskStats() {
    if (!IS_WINDOWS) throw new Error('disk stats unavailable (non-Windows)');  // caller treats as non-critical
    try {
      // Use wmic for disk info (Windows built-in)
      const output = execSync(
        'wmic logicaldisk where name="C:" get freespace,size /format:value',
        { encoding: 'utf8', timeout: 5000 }
      );

      let freeBytes = 0, totalBytes = 0;
      for (const line of output.split('\n')) {
        const match = line.match(/freespace=(\d+)/);
        if (match) freeBytes = parseInt(match[1]);
        const match2 = line.match(/size=(\d+)/);
        if (match2) totalBytes = parseInt(match2[1]);
      }

      if (!freeBytes || !totalBytes) {
        throw new Error('Could not parse disk values');
      }

      const freeGB = freeBytes / 1024 / 1024 / 1024;
      const totalGB = totalBytes / 1024 / 1024 / 1024;
      const usedGB = totalGB - freeGB;
      const usedPercent = Math.round((usedGB / totalGB) * 100);

      return { freeGB, totalGB, usedGB, usedPercent };
    } catch (e) {
      throw new Error(`Failed to get disk stats: ${e.message}`);
    }
  }

  // Estimate file descriptor usage (rough)
  getFileDescriptorUsagePercent() {
    if (!IS_WINDOWS) throw new Error('FD usage unavailable (non-Windows)');  // caller treats as optional
    try {
      // Use /format:value so we get "HandleCount=N" lines — avoids the tabular
      // column-order ambiguity that caused the old code to read the PID value instead
      // of the handle count, producing spurious 190% readings.
      const output = execSync(
        `wmic process where processid=${process.pid} get HandleCount /format:value`,
        { encoding: 'utf8', timeout: 5000 }
      );
      const match = output.match(/HandleCount=(\d+)/i);
      if (!match) throw new Error('HandleCount not found in wmic output');
      const handles = parseInt(match[1]);
      // Windows typically allows ~16k handles per process
      return Math.round((handles / 16000) * 100);
    } catch (e) {
      throw new Error('Could not estimate FD usage');
    }
  }

  // Format resource status for logging
  getStatus() {
    const status = {
      chromeProcesses: 0,
      memoryMB: 0,
      tempGB: 0,
      diskFreeGB: 0,
    };

    try {
      status.chromeProcesses = this.getChromeProcessCount();
    } catch (_) {}

    try {
      status.memoryMB = Math.round(process.memoryUsage().heapUsed / 1024 / 1024);
    } catch (_) {}

    try {
      status.tempGB = Math.round(this.getTempDirSizeGB() * 10) / 10;
    } catch (_) {}

    try {
      status.diskFreeGB = Math.round(this.getDiskStats().freeGB);
    } catch (_) {}

    return status;
  }
}

module.exports = ResourceMonitor;
