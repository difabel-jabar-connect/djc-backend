const env = require('../config/env');
const { isScheduledPayoutWindow, scheduledPayoutKey } = require('./payoutRules');

const JOB_NAMES = ['expire-payments', 'auto-confirm', 'scheduled-payouts', 'flag-stuck-payouts'];

/**
 * Job otomatis alur pembayaran (docs/payment-flow.md §9): kedaluwarsa pembayaran,
 * konfirmasi otomatis, pencairan terjadwal, dan penandaan pencairan macet.
 */
function createJobs({
  bookings,
  payouts,
  payoutService,
  gateway,
  now = () => new Date(),
  config = env,
  logger = console,
}) {
  const paymentsConfig = config.payments ?? config;
  const running = new Set();
  let timer = null;

  function guarded(name, fn) {
    return async () => {
      if (running.has(name)) {
        return { processed: 0, skipped: 'running' };
      }
      running.add(name);
      try {
        return await fn();
      } finally {
        running.delete(name);
      }
    };
  }

  const expirePayments = guarded('expire-payments', async () => {
    const ids = await bookings.listOverduePayments(now());
    let processed = 0;
    for (const id of ids) {
      const result = await bookings.expireOne(id, now());
      if (!result) continue;
      processed += 1;
      for (const invoiceId of result.invoiceIds ?? []) {
        try {
          await gateway.expireInvoice(invoiceId);
        } catch (error) {
          logger.error(
            `[jobs] expire-payments gagal mengkedaluwarsakan tagihan ${invoiceId}: ${error.message}`,
          );
        }
      }
    }
    return { processed };
  });

  const autoConfirm = guarded('auto-confirm', async () => {
    const ids = await bookings.listDueConfirmations(now());
    let processed = 0;
    for (const id of ids) {
      const result = await bookings.autoConfirmOne(id, now(), paymentsConfig.holdDays);
      if (result) processed += 1;
    }
    return { processed };
  });

  const scheduledPayouts = guarded('scheduled-payouts', async () => {
    const currentNow = now();
    if (!isScheduledPayoutWindow(currentNow)) {
      return { processed: 0, skipped: 'outside_window' };
    }
    const key = scheduledPayoutKey(currentNow);
    const candidates = await payouts.listScheduledCandidates(currentNow, paymentsConfig.payoutMin);
    let created = 0;
    let rejected = 0;
    for (const providerId of candidates) {
      try {
        const outcome = await payoutService.requestScheduled({ providerId, key });
        if (outcome?.rejection) {
          rejected += 1;
        } else if (outcome?.created === true) {
          created += 1;
        }
      } catch (error) {
        logger.error(
          `[jobs] scheduled-payouts gagal untuk penyedia ${providerId}: ${error.message}`,
        );
      }
    }
    return { processed: created, rejected };
  });

  const flagStuckPayouts = guarded('flag-stuck-payouts', async () => {
    const currentNow = now();
    const olderThan = new Date(currentNow.getTime() - paymentsConfig.payoutStuckMinutes * 60000);
    const processed = await payouts.flagStuck({ now: currentNow, olderThan });
    return { processed };
  });

  const runners = {
    'expire-payments': expirePayments,
    'auto-confirm': autoConfirm,
    'scheduled-payouts': scheduledPayouts,
    'flag-stuck-payouts': flagStuckPayouts,
  };

  async function run(name) {
    if (!Object.hasOwn(runners, name)) {
      throw new Error('Job tidak dikenal.');
    }
    return runners[name]();
  }

  async function runAll() {
    for (const name of JOB_NAMES) {
      try {
        const result = await runners[name]();
        if (result.processed > 0) {
          logger.info(`[jobs] ${name}: ${result.processed} diproses.`);
        }
      } catch (error) {
        logger.error(`[jobs] ${name} gagal: ${error.message}`);
      }
    }
  }

  function start(intervalMs) {
    if (timer) return;
    runAll();
    timer = setInterval(runAll, intervalMs);
    timer.unref?.();
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  return {
    expirePayments,
    autoConfirm,
    scheduledPayouts,
    flagStuckPayouts,
    run,
    start,
    stop,
  };
}

module.exports = { createJobs, JOB_NAMES };
