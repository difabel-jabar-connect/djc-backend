const express = require('express');
const { z } = require('zod');
const env = require('../config/env');
const { requireAuth, requireRole, requireActiveUser } = require('../middlewares/auth');
const { ApiError, sendSuccess } = require('../utils/response');
const { validate } = require('../utils/validate');
const {
  BANKS,
  maskAccount,
  rejectionMessage,
  nextScheduledPayoutAt,
} = require('../services/payoutRules');

const TRANSACTION_TYPES = ['earning', 'commission', 'payout', 'payout_reversal', 'refund_clawback'];
const BANK_CODES = Object.keys(BANKS);
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{8,80}$/;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

const pageSchema = z.object({
  page: z.coerce.number().int().min(1, 'Halaman minimal 1.').max(10_000).optional(),
  limit: z.coerce.number().int().min(1).max(50, 'Maksimal 50 per halaman.').optional(),
});

const transactionsQuerySchema = pageSchema.extend({
  type: z.enum(TRANSACTION_TYPES, 'Tipe transaksi tidak dikenal.').optional(),
  status: z.enum(['held', 'available'], 'Status transaksi tidak dikenal.').optional(),
});

const createPayoutSchema = z.object({
  amount: z
    .number('Jumlah pencairan harus berupa angka.')
    .int('Jumlah pencairan harus bilangan bulat.')
    .positive('Jumlah pencairan harus lebih dari 0.')
    .optional(),
});

const createBankAccountSchema = z.object({
  bank_code: z.enum(BANK_CODES, 'Kode bank tidak didukung.'),
  account_number: z
    .string('Nomor rekening wajib diisi.')
    .trim()
    .regex(/^\d{6,20}$/, 'Nomor rekening harus terdiri dari 6–20 digit angka.'),
  holder_name: z
    .string('Nama pemilik rekening wajib diisi.')
    .trim()
    .min(3, 'Nama pemilik rekening minimal 3 karakter.')
    .max(100, 'Nama pemilik rekening maksimal 100 karakter.'),
});

const verifyOtpSchema = z.object({
  code: z
    .string('Kode OTP wajib diisi.')
    .trim()
    .regex(/^\d{6}$/, 'Kode OTP harus terdiri dari 6 digit angka.'),
});

function formatPayout(row) {
  return {
    id: row.id,
    status: row.status,
    amount: Number(row.amount),
    fee: Number(row.fee),
    net_amount: Number(row.net_amount),
    bank: {
      bank_code: row.bank_code,
      bank_name: BANKS[row.bank_code] ?? row.bank_code,
      masked: maskAccount(row.account_last4),
    },
    failure_reason: row.failure_reason ?? null,
    requested_at: row.requested_at,
    completed_at: row.completed_at ?? null,
    source: row.source,
  };
}

/** Router pendapatan, pencairan dana, dan rekening bank milik penyedia jasa. */
function createProviderEarningsRouter({
  users,
  bookings,
  earnings,
  payouts,
  payoutService,
  bankAccountService,
  now = () => new Date(),
}) {
  const router = express.Router();
  router.use(requireAuth, requireRole('provider'), requireActiveUser({ users }));

  async function requireProviderId(req) {
    const providerId = await bookings.findProviderProfileId(req.auth.userId);
    if (!providerId) {
      throw new ApiError(404, 'NOT_FOUND', 'Profil penyedia jasa belum dibuat.');
    }
    return providerId;
  }

  router.get('/earnings/summary', async (req, res) => {
    const providerId = await requireProviderId(req);
    const currentNow = now();
    const since = new Date(currentNow.getTime() - SEVEN_DAYS_MS);

    const [summary, eligibility, lastFailed] = await Promise.all([
      earnings.summary(providerId, currentNow),
      payoutService.eligibility(providerId),
      payouts.findLatestFailed(providerId, since),
    ]);
    const rejection = eligibility.rejection ?? null;

    return sendSuccess(res, {
      held: Number(summary.held),
      held_days: env.payments.holdDays,
      next_release_at: summary.next_release_at ? summary.next_release_at.toISOString() : null,
      available: Number(summary.available),
      processing: Number(summary.processing),
      paid_out: Number(summary.paid_out),
      minimum: env.payments.payoutMin,
      fee: env.payments.payoutFee,
      next_scheduled_payout_at: nextScheduledPayoutAt(currentNow),
      can_withdraw: !rejection,
      reason: rejection ? rejection.reason : null,
      reason_message: rejection ? rejectionMessage(rejection) : null,
      reason_detail: rejection,
      last_failed_payout: lastFailed
        ? {
            id: lastFailed.id,
            amount: Number(lastFailed.amount),
            failure_reason: lastFailed.failure_reason ?? null,
            completed_at: lastFailed.completed_at,
          }
        : null,
    });
  });

  router.get('/earnings/transactions', async (req, res) => {
    const providerId = await requireProviderId(req);
    const { type, status, page = 1, limit = 20 } = validate(transactionsQuerySchema, req.query);
    const { items, total } = await earnings.listTransactions(providerId, {
      now: now(),
      type,
      status,
      page,
      limit,
    });

    return sendSuccess(res, items, {
      meta: { page, limit, total_items: total, total_pages: Math.ceil(total / limit) },
    });
  });

  router.get('/earnings/bookings/:bookingId', async (req, res) => {
    const providerId = await requireProviderId(req);
    const earning = await earnings.bookingEarning(providerId, req.params.bookingId, now());
    if (!earning) {
      throw new ApiError(404, 'NOT_FOUND', 'Data pendapatan pesanan tidak ditemukan.');
    }
    return sendSuccess(res, earning);
  });

  router.post('/payouts', async (req, res) => {
    const providerId = await requireProviderId(req);
    const idempotencyKey = req.get('idempotency-key');
    if (!idempotencyKey || !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Data yang dikirim belum valid.', [
        {
          field: 'Idempotency-Key',
          message: 'Header Idempotency-Key wajib 8–80 karakter (huruf, angka, -, _).',
        },
      ]);
    }

    const body = validate(createPayoutSchema, req.body);
    const { payout, created } = await payoutService.request({
      providerId,
      idempotencyKey,
      amount: body.amount,
      source: 'manual',
    });

    return sendSuccess(res, formatPayout(payout), { status: created ? 201 : 200 });
  });

  router.get('/payouts', async (req, res) => {
    const providerId = await requireProviderId(req);
    const { page = 1, limit = 20 } = validate(pageSchema, req.query);
    const { items, total } = await payouts.list(providerId, { page, limit });

    return sendSuccess(res, items.map(formatPayout), {
      meta: { page, limit, total_items: total, total_pages: Math.ceil(total / limit) },
    });
  });

  router.get('/bank-account', async (req, res) => {
    const providerId = await requireProviderId(req);
    return sendSuccess(res, await bankAccountService.getAccounts(providerId));
  });

  router.post('/bank-account', async (req, res) => {
    const providerId = await requireProviderId(req);
    const body = validate(createBankAccountSchema, req.body);
    const result = await bankAccountService.requestChange({
      providerId,
      userId: req.auth.userId,
      bankCode: body.bank_code,
      accountNumber: body.account_number,
      holderName: body.holder_name,
    });
    return sendSuccess(res, result, { status: 202 });
  });

  router.post('/bank-account/verify-otp', async (req, res) => {
    const providerId = await requireProviderId(req);
    const body = validate(verifyOtpSchema, req.body);
    const accounts = await bankAccountService.verify({
      providerId,
      code: body.code,
    });
    return sendSuccess(res, accounts);
  });

  return router;
}

module.exports = { createProviderEarningsRouter };
