// Safe cleanup for browser resources (pages, CDP sessions, etc)
// Ensures resources are always released even if cleanup fails

async function safeClosePage(page, logger = null) {
  if (!page) return;
  try {
    await page.close();
  } catch (e) {
    if (logger && e?.code !== 'EPERM') {
      logger.warn({ err: e.message }, 'safeClosePage: error closing page (non-fatal)');
    }
  }
}

async function safeDetachCDP(cdpClient, logger = null) {
  if (!cdpClient) return;
  try {
    await cdpClient.detach();
  } catch (e) {
    if (logger) {
      logger.warn({ err: e.message }, 'safeDetachCDP: error detaching CDP (non-fatal)');
    }
  }
}

async function cleanupCDPAndPage(cdpClient, page, logger = null) {
  await safeDetachCDP(cdpClient, logger);
  await safeClosePage(page, logger);
}

// Cleanup multiple pages/clients in parallel
async function cleanupMultiple(resources, logger = null) {
  const cleanups = [];
  for (const resource of resources) {
    if (resource.client) cleanups.push(safeDetachCDP(resource.client, logger));
    if (resource.page) cleanups.push(safeClosePage(resource.page, logger));
  }
  await Promise.all(cleanups);
}

module.exports = {
  safeClosePage,
  safeDetachCDP,
  cleanupCDPAndPage,
  cleanupMultiple,
};
