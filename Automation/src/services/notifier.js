async function notifySuccess({ airline, pnr, passFile }) {
  console.log(`[OK] ${airline} check-in for ${pnr} -> ${passFile}`);
}

async function notifyFailure({ airline, pnr, error }) {
  console.error(`[FAIL] ${airline} check-in for ${pnr}: ${error.message}`);
}

module.exports = { notifySuccess, notifyFailure };
