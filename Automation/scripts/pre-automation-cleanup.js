#!/usr/bin/env node

/**
 * PRE-AUTOMATION CLEANUP - MANDATORY
 * Runs BEFORE every check-in automation
 * Kills Chrome processes, clears temp directories, validates resources
 */

const { execSync } = require('child_process');
const os = require('os');
const fs = require('fs');

const CHROME_LIMIT = 50;
const RAM_MIN_MB = 2000;
const DISK_MIN_GB = 5;

console.log('\n════════════════════════════════════════════');
console.log('  🧹 PRE-AUTOMATION CLEANUP - MANDATORY');
console.log('════════════════════════════════════════════\n');

try {
  // STEP 1: Kill Chrome processes
  console.log('[1/4] 🔴 Killing all Chrome processes...');
  try {
    if (os.platform() === 'win32') {
      execSync('taskkill /IM chrome.exe /F /T', { stdio: 'ignore' });
    } else {
      execSync('pkill -9 chrome', { stdio: 'ignore' });
      execSync('pkill -9 chromium', { stdio: 'ignore' });
      execSync('pkill -9 google-chrome', { stdio: 'ignore' });
    }
  } catch (e) {
    // Chrome might not be running, that's OK
  }

  // Wait for processes to fully terminate
  if (os.platform() === 'win32') {
    require('child_process').execSync('ping -n 2 127.0.0.1 >nul 2>&1', { stdio: 'ignore', shell: true });
  } else {
    require('child_process').execSync('sleep 1', { stdio: 'ignore', shell: true });
  }

  // Verify Chrome killed
  let chromeCount = 0;
  try {
    if (os.platform() === 'win32') {
      const result = execSync('tasklist | find /c /i "chrome.exe"', { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'ignore'] });
      chromeCount = parseInt(result.trim()) || 0;
    } else {
      const result = execSync('pgrep -c chrome 2>/dev/null || echo 0', { encoding: 'utf-8' });
      chromeCount = parseInt(result.trim()) || 0;
    }
  } catch (e) {
    chromeCount = 0;
  }

  console.log(`   ✅ Chrome processes: ${chromeCount} (limit: ${CHROME_LIMIT})`);
  if (chromeCount > CHROME_LIMIT) {
    console.error(`   ❌ CRITICAL: Too many Chrome processes (${chromeCount} > ${CHROME_LIMIT})`);
    process.exit(1);
  }

  // STEP 2: Clean lighthouse temp directories
  console.log('\n[2/4] 🧹 Cleaning lighthouse temp directories...');
  try {
    const tempDir = os.tmpdir();
    if (os.platform() === 'win32') {
      execSync(`for /d %D in ("${tempDir}\\lighthouse*") do @echo %D && rmdir /s /q "%D" 2>nul`, {
        stdio: 'ignore',
        shell: true
      });
    } else {
      execSync(`rm -rf ${tempDir}/lighthouse* ~/.cache/lighthouse* 2>/dev/null || true`, {
        stdio: 'ignore',
        shell: true
      });
    }
  } catch (e) {
    // Might not have lighthouse temp dirs, that's OK
  }
  console.log('   ✅ Lighthouse temp cleaned');

  // STEP 3: Check system resources
  console.log('\n[3/4] 📊 Checking system resources...');

  // Check RAM
  let freeRAM = 0;
  try {
    if (os.platform() === 'win32') {
      const wmi = execSync(
        'Get-WmiObject Win32_OperatingSystem | Select-Object @{Name="FreeMemoryMB";Expression={[math]::Round($_.FreePhysicalMemory/1KB,0)}}',
        { encoding: 'utf-8', shell: 'powershell.exe', stdio: ['pipe', 'pipe', 'ignore'] }
      );
      const match = wmi.match(/(\d+)/);
      freeRAM = match ? parseInt(match[1]) : os.freemem() / 1024 / 1024;
    } else {
      const result = execSync('free -m | awk "NR==2{print $7}"', { encoding: 'utf-8' });
      freeRAM = parseInt(result.trim());
    }
  } catch (e) {
    freeRAM = Math.round(os.freemem() / 1024 / 1024);
  }

  console.log(`   Free RAM: ${Math.round(freeRAM)} MB (need: >= ${RAM_MIN_MB} MB)`);
  if (freeRAM < RAM_MIN_MB) {
    console.error(`   ⚠️  WARNING: Low RAM (${Math.round(freeRAM)} < ${RAM_MIN_MB})`);
  }

  // STEP 4: Verify automation directories exist
  console.log('\n[4/4] ✅ Verifying automation directories...');
  const requiredDirs = [
    'data/boarding-passes',
    'data/batch-summaries',
    'logs'
  ];

  for (const dir of requiredDirs) {
    const fullPath = require('path').join(__dirname, '..', dir);
    if (!fs.existsSync(fullPath)) {
      fs.mkdirSync(fullPath, { recursive: true });
      console.log(`   Created: ${dir}/`);
    }
  }
  console.log('   ✅ All directories ready');

  // Summary
  console.log('\n════════════════════════════════════════════');
  console.log('  ✅ PRE-AUTOMATION CLEANUP COMPLETE');
  console.log('════════════════════════════════════════════');
  console.log('  Ready to run: npm run checkin\n');

  process.exit(0);

} catch (error) {
  console.error('\n❌ CLEANUP FAILED:', error.message);
  console.error('Cannot proceed with automation.');
  process.exit(1);
}
