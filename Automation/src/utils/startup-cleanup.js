const { execSync, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

// Kill Chrome processes that were launched by our automation (carry --test-type flag)
// and have been running for more than 10 minutes — safe to kill, our runs finish < 5 min.
// Never kills the user's real Chrome browser (different command-line fingerprint).
function cleanupStaleChromeProcesses(logger) {
  // wmic/taskkill are Windows-only. In a Linux container these just spam
  // "/bin/sh: 1: wmic: not found" to stderr and a non-fatal warn every run —
  // container lifecycle handles Chrome cleanup there, so skip quietly.
  if (process.platform !== 'win32') {
    logger.debug('startup-cleanup: Chrome process cleanup skipped (non-Windows)');
    return;
  }
  try {
    const output = execSync(
      'wmic process where "name=\'chrome.exe\' and commandline like \'%--test-type%\'" get ProcessId,CreationDate /format:csv 2>nul',
      { encoding: 'utf8', timeout: 8000, shell: true }
    ).trim();

    const lines = output.split('\n')
      .map(l => l.trim())
      .filter(l => l && !l.toLowerCase().startsWith('node') && l.includes(','));

    if (lines.length === 0) {
      logger.info('startup-cleanup: no automation Chrome processes found');
      return;
    }

    const now = Date.now();
    const TEN_MIN = 10 * 60 * 1000;
    let killed = 0;

    for (const line of lines) {
      const parts = line.split(',');
      if (parts.length < 3) continue;
      const creationStr = parts[1].trim(); // WMI format: YYYYMMDDHHmmss.micro+tz
      const pid = parts[2].trim();
      if (!pid || !creationStr || creationStr.length < 14) continue;

      try {
        const y = creationStr.slice(0, 4), mo = creationStr.slice(4, 6);
        const d = creationStr.slice(6, 8), h = creationStr.slice(8, 10);
        const mi = creationStr.slice(10, 12), s = creationStr.slice(12, 14);
        const startTime = new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}Z`).getTime();

        if (Date.now() - startTime > TEN_MIN) {
          spawnSync('taskkill', ['/F', '/PID', pid], { timeout: 3000 });
          killed++;
        }
      } catch (_) { }
    }

    if (killed > 0) logger.warn({ killed }, 'startup-cleanup: killed stale Chrome processes')
  } catch (e) {
    logger.warn({ err: e.message }, 'startup-cleanup: Chrome cleanup skipped (non-fatal)');
  }
}

// Delete lighthouse.* temp dirs older than 1 hour — they accumulate because
// chrome-launcher on Windows sometimes fails to remove them with EPERM.
function cleanupLighthouseTempDirs(logger) {
  try {
    const tmpDir = os.tmpdir();
    const ONE_HOUR = 60 * 60 * 1000;
    let cleaned = 0;

    for (const entry of fs.readdirSync(tmpDir)) {
      if (!entry.startsWith('lighthouse.')) continue;
      const fullPath = path.join(tmpDir, entry);
      try {
        const stat = fs.statSync(fullPath);
        if (Date.now() - stat.mtimeMs > ONE_HOUR) {
          fs.rmSync(fullPath, { recursive: true, force: true });
          cleaned++;
        }
      } catch (_) { }
    }

    if (cleaned > 0) logger.info({ cleaned }, 'startup-cleanup: removed stale lighthouse temp dirs');
  } catch (e) {
    logger.warn({ err: e.message }, 'startup-cleanup: lighthouse temp cleanup skipped (non-fatal)');
  }
}

// Delete chrome-* and lighthouse.* temp dirs older than 30 minutes
function cleanupChromeTempDirs(logger) {
  try {
    const tmpDir = os.tmpdir();
    const THIRTY_MIN = 30 * 60 * 1000;
    let cleaned = 0;

    for (const entry of fs.readdirSync(tmpDir)) {
      if (!entry.startsWith('chrome-') && !entry.startsWith('lighthouse.')) continue;
      const fullPath = path.join(tmpDir, entry);
      try {
        const stat = fs.statSync(fullPath);
        if (Date.now() - stat.mtimeMs > THIRTY_MIN) {
          fs.rmSync(fullPath, { recursive: true, force: true });
          cleaned++;
        }
      } catch (_) { }
    }

    if (cleaned > 0) logger.info({ cleaned }, 'cleanup-chrome-temp: removed stale dirs');
  } catch (e) {
    logger.warn({ err: e.message }, 'cleanup-chrome-temp: skipped (non-fatal)');
  }
}

// Main cleanup orchestrator - runs all cleanup tasks
async function preAutomationCleanup(logger) {
  try {
    cleanupStaleChromeProcesses(logger);
    cleanupLighthouseTempDirs(logger);
    cleanupChromeTempDirs(logger);
  } catch (e) {
    logger.warn({ err: e.message }, 'preAutomationCleanup: non-fatal cleanup error');
  }
}

// Mid-automation cleanup (if needed during execution)
async function midAutomationCleanup(logger) {
  try {
    cleanupChromeTempDirs(logger);
  } catch (e) {
    logger.warn({ err: e.message }, 'midAutomationCleanup: non-fatal cleanup error');
  }
}

module.exports = { cleanupStaleChromeProcesses, cleanupLighthouseTempDirs, cleanupChromeTempDirs, preAutomationCleanup, midAutomationCleanup };
