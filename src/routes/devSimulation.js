const express = require('express');
const { z } = require('zod');
const env = require('../config/env');
const devSimRepository = require('../repositories/devSimRepository');
const { JOB_NAMES } = require('../services/jobs');
const { requireAuth, requireRole, requireActiveUser } = require('../middlewares/auth');
const { ApiError, sendSuccess } = require('../utils/response');
const { validate } = require('../utils/validate');
const { signToken, setTokenCookie } = require('../utils/token');
const { toAuthUser } = require('./authUser');

const HOUR_MS = 3600000;
const DEFAULT_REFUND_REASON = 'Simulasi refund setelah dana dicairkan.';

const idSchema = z.uuid();

const loginAsSchema = z.object({
  user_id: z.uuid('user_id harus berupa UUID.'),
});

const advanceClockSchema = z.object({
  hours: z
    .number('Jumlah jam harus berupa angka.')
    .gt(0, 'Jumlah jam harus lebih dari 0.')
    .lte(2000, 'Jumlah jam maksimal 2000.')
    .refine((value) => Number.isInteger(value * 4), 'Jumlah jam harus kelipatan 0,25.'),
});

const payBookingSchema = z.object({
  outcome: z.enum(['success', 'failed', 'expired'], 'outcome harus success, failed, atau expired.'),
  duplicate: z.boolean('duplicate harus true atau false.').optional().default(false),
});

const nextOutcomeSchema = z.object({
  outcome: z
    .enum(['succeeded', 'failed'], 'outcome harus succeeded, failed, atau null.')
    .nullable(),
});

const forcePayoutSchema = z.object({
  outcome: z.enum(['succeeded', 'failed'], 'outcome harus succeeded atau failed.'),
});

const refundAfterPayoutSchema = z.object({
  reason: z
    .string('Alasan harus berupa teks.')
    .trim()
    .min(1, 'Alasan tidak boleh kosong.')
    .max(500, 'Alasan maksimal 500 karakter.')
    .optional(),
});

const resetSchema = z.object({
  confirm: z.literal('RESET', 'Konfirmasi harus bernilai RESET.'),
});

/**
 * Router simulasi development (`/api/v1/dev/sim`, docs/payment-flow.md §10).
 * Hanya dipasang saat `env.devSimulation` aktif dan bukan production.
 */
function createDevSimulationRouter({
  users,
  bookings,
  clock,
  jobs,
  gateway,
  payments,
  bankAccountService,
  devSim = devSimRepository,
  disputeRefund,
  now = clock ? () => clock.now() : () => new Date(),
  config = env,
}) {
  const router = express.Router();

  // POST /dev/sim/login-as — ganti akun tanpa login (hanya dipasang di development).
  router.post('/login-as', async (req, res) => {
    const { user_id: userId } = validate(loginAsSchema, req.body);
    const user = await users.findById(userId);
    if (!user) {
      throw new ApiError(404, 'NOT_FOUND', 'Pengguna tidak ditemukan.');
    }
    const { token, expiresAt } = signToken(user);
    setTokenCookie(res, token, { expiresAt });
    return sendSuccess(res, {
      user: toAuthUser(user),
      token,
      expires_at: expiresAt.toISOString(),
    });
  });

  // Semua endpoint simulasi lain hanya untuk admin aktif.
  router.use(requireAuth, requireRole('admin'), requireActiveUser({ users }));

  // GET /dev/sim/state — ringkasan kondisi jam, mock gateway, akun, transaksi pending, dan OTP dev.
  router.get('/state', async (req, res) => {
    const currentNow = now();
    const offsetMs = clock.offsetMs();
    const [
      nextTransferOutcome,
      accounts,
      pendingPayments,
      recentPayouts,
      pendingBanks,
      recentCompleted,
    ] = await Promise.all([
      gateway.getNextTransferOutcome(),
      devSim.listAccounts(),
      devSim.listPendingPayments(),
      devSim.listRecentPayouts(),
      devSim.listPendingBankAccounts(),
      devSim.listRecentCompleted?.() ?? [],
    ]);

    const pendingBankAccounts = pendingBanks.map((account) => ({
      ...account,
      otp: bankAccountService.getDevOtp(account.id) ?? null,
    }));

    return sendSuccess(res, {
      clock: {
        now: currentNow.toISOString(),
        offset_ms: offsetMs,
        offset_hours: offsetMs / HOUR_MS,
      },
      mock: {
        next_transfer_outcome: nextTransferOutcome ?? null,
      },
      accounts,
      pending_payments: pendingPayments,
      recent_payouts: recentPayouts,
      pending_bank_accounts: pendingBankAccounts,
      recent_completed: recentCompleted,
      jobs: JOB_NAMES,
    });
  });

  // POST /dev/sim/clock/advance — majukan jam aplikasi untuk menguji batas waktu & masa tahan.
  router.post('/clock/advance', async (req, res) => {
    const { hours } = validate(advanceClockSchema, req.body);
    await clock.advance(Math.round(hours * HOUR_MS));
    return sendSuccess(res, {
      now: clock.now().toISOString(),
      offset_ms: clock.offsetMs(),
    });
  });

  // POST /dev/sim/clock/reset — kembalikan jam aplikasi ke waktu nyata.
  router.post('/clock/reset', async (req, res) => {
    await clock.reset();
    return sendSuccess(res, {
      now: clock.now().toISOString(),
      offset_ms: 0,
    });
  });

  // POST /dev/sim/jobs/:name/run — jalankan job otomatis secara manual.
  router.post('/jobs/:name/run', async (req, res) => {
    const { name } = req.params;
    if (!JOB_NAMES.includes(name)) {
      throw new ApiError(404, 'NOT_FOUND', 'Job tidak ditemukan.');
    }
    const result = await jobs.run(name);
    return sendSuccess(res, { name, result });
  });

  // POST /dev/sim/bookings/:id/pay — simulasi pembayaran pesanan pending di mock gateway.
  router.post('/bookings/:id/pay', async (req, res) => {
    const { outcome, duplicate } = validate(payBookingSchema, req.body);
    const booking = idSchema.safeParse(req.params.id).success
      ? await bookings.findById(req.params.id)
      : null;
    if (!booking) {
      throw new ApiError(404, 'NOT_FOUND', 'Pesanan tidak ditemukan.');
    }
    if (booking.status !== 'pending_payment') {
      throw new ApiError(
        409,
        'INVALID_TRANSITION',
        'Hanya pesanan yang menunggu pembayaran yang bisa disimulasikan.',
      );
    }

    const pending = await devSim.findLatestPendingPayment(booking.id);
    let invoiceId = pending?.gateway_invoice_id ?? null;
    if (!invoiceId) {
      const amount = Number(booking.price_total);
      const expiresAt =
        booking.payment_due_at ??
        new Date(now().getTime() + config.payments.paymentWindowMinutes * 60000);
      const returnUrl = `${config.app.frontendUrl}/bookings/${booking.code}/pembayaran`;
      const created = await gateway.createInvoice({
        reference: booking.code,
        amount,
        expiresAt,
        returnUrl,
      });
      await payments.createPending({
        bookingId: booking.id,
        gateway: config.payments.gateway,
        invoiceId: created.invoiceId,
        amount,
        payUrl: created.payUrl,
        expiresAt,
      });
      invoiceId = created.invoiceId;
    }

    const { event } = await gateway.payInvoice(invoiceId, { outcome, duplicate });
    const latest = await bookings.findById(booking.id);

    return sendSuccess(res, {
      booking: latest
        ? {
            id: latest.id,
            code: latest.code,
            status: latest.status,
            paid_at: latest.paid_at ?? null,
          }
        : null,
      event_id: event?.event_id ?? null,
    });
  });

  // POST /dev/sim/payouts/next-outcome — atur hasil transfer mock gateway berikutnya.
  router.post('/payouts/next-outcome', async (req, res) => {
    const { outcome } = validate(nextOutcomeSchema, req.body);
    await gateway.setNextTransferOutcome(outcome);
    return sendSuccess(res, { next_transfer_outcome: outcome });
  });

  // POST /dev/sim/payouts/:id/force — paksa hasil transfer pencairan tertentu.
  router.post('/payouts/:id/force', async (req, res) => {
    const { outcome } = validate(forcePayoutSchema, req.body);
    const payout = idSchema.safeParse(req.params.id).success
      ? await devSim.findPayout(req.params.id)
      : null;
    if (!payout) {
      throw new ApiError(404, 'NOT_FOUND', 'Pencairan tidak ditemukan.');
    }
    if (!payout.gateway_transfer_id) {
      throw new ApiError(409, 'INVALID_TRANSITION', 'Pencairan belum dikirim ke gateway.');
    }
    const event = await gateway.forceTransferOutcome(payout.gateway_transfer_id, outcome);
    return sendSuccess(res, { event });
  });

  // POST /dev/sim/bookings/:id/refund-after-payout — simulasi refund sengketa setelah pencairan.
  router.post('/bookings/:id/refund-after-payout', async (req, res) => {
    const body = validate(refundAfterPayoutSchema, req.body ?? {});
    const reason = body.reason || DEFAULT_REFUND_REASON;
    const { booking, clawback } = await disputeRefund.refund({
      bookingId: req.params.id,
      adminId: req.auth.userId,
      reason,
    });
    return sendSuccess(res, { status: booking.status, clawback });
  });

  // POST /dev/sim/reset — hapus seluruh data transaksi & kembalikan jam ke waktu nyata.
  router.post('/reset', async (req, res) => {
    validate(resetSchema, req.body);
    const deletedBookings = await devSim.resetTransactions();
    await clock.reset();
    return sendSuccess(res, { deleted_bookings: deletedBookings });
  });

  return router;
}

module.exports = { createDevSimulationRouter };
