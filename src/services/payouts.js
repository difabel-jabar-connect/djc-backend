const env = require('../config/env');
const { ApiError } = require('../utils/response');
const { payoutRejection, rejectionMessage } = require('./payoutRules');

/**
 * Layanan pencairan dana penyedia (manual dan terjadwal) serta pengecekan kelayakan.
 */
function createPayoutService({
  payouts,
  earnings,
  bankAccounts,
  gateway,
  now = () => new Date(),
  config = env,
  logger = console,
}) {
  const paymentsConfig = config.payments ?? config;

  async function eligibility(providerId) {
    const currentNow = now();
    const [summary, account] = await Promise.all([
      earnings.summary(providerId, currentNow),
      bankAccounts.findActive(providerId),
    ]);
    const rejection = payoutRejection({
      available: summary.available,
      account,
      amount: undefined,
      now: currentNow,
      config: paymentsConfig,
    });
    return { available: summary.available, rejection };
  }

  async function executeRequest({ providerId, idempotencyKey, amount, source }) {
    const currentNow = now();
    const outcome = await payouts.createRequested({
      providerId,
      idempotencyKey,
      amount,
      source,
      now: currentNow,
      config: paymentsConfig,
    });

    if (outcome.rejection) {
      return { rejection: outcome.rejection };
    }
    if (!outcome.created) {
      return { payout: outcome.payout, created: false };
    }

    let latest = outcome.payout;
    try {
      const bankCode = outcome.account?.bank_code ?? outcome.payout.bank_code;
      const accountLast4 = outcome.account?.account_last4 ?? outcome.payout.account_last4;
      const { transferId } = await gateway.createTransfer({
        reference: outcome.payout.id,
        amount: Number(outcome.payout.net_amount),
        bankCode,
        accountLast4,
      });
      const updated = await payouts.markProcessing(outcome.payout.id, transferId);
      if (updated && typeof updated === 'object') {
        latest = updated;
      } else {
        latest = (await payouts.findById?.(providerId, outcome.payout.id)) ?? {
          ...outcome.payout,
          status: 'processing',
          gateway_transfer_id: transferId,
        };
      }
    } catch (error) {
      logger.error(`[payouts] gagal mengirim transfer ke gateway: ${error.message}`);
    }

    return { payout: latest, created: true };
  }

  async function request({ providerId, idempotencyKey, amount, source = 'manual' }) {
    const result = await executeRequest({ providerId, idempotencyKey, amount, source });
    if (result.rejection) {
      throw new ApiError(422, 'PAYOUT_REJECTED', rejectionMessage(result.rejection), [
        result.rejection,
      ]);
    }
    return result;
  }

  async function requestScheduled({ providerId, key }) {
    return executeRequest({
      providerId,
      idempotencyKey: key,
      amount: undefined,
      source: 'scheduled',
    });
  }

  return { eligibility, request, requestScheduled };
}

module.exports = { createPayoutService };
