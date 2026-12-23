const express = require('express');
const { z } = require('zod');
const env = require('../config/env');
const { requireAuth, requireRole, requireActiveUser } = require('../middlewares/auth');
const { ApiError, sendSuccess } = require('../utils/response');
const { validate } = require('../utils/validate');
const { emitBookingUpdated } = require('../realtime/bookingEvents');

const STATUSES = [
  'pending_payment',
  'paid',
  'in_progress',
  'completed',
  'expired',
  'cancelled',
  'refunded',
];
// Batas pemesanan ke depan, supaya jadwal tidak dipesan bertahun-tahun sebelumnya.
const MAX_DAYS_AHEAD = 90;
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const STATUS_LABELS = {
  pending_payment: 'menunggu pembayaran',
  paid: 'dibayar',
  in_progress: 'sedang dikerjakan',
  completed: 'selesai',
  expired: 'kedaluwarsa',
  cancelled: 'dibatalkan',
  refunded: 'dikembalikan dananya',
};

/** Tanggal hari ini di WIB (jadwal booking memakai waktu lokal Jawa Barat). */
function todayInJakarta(now) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(now);
}

/** Jam sekarang di WIB, "HH:mm". */
function timeInJakarta(now) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(now);
}

/** DATE dari mysql2 (Date UTC tengah malam) atau string → "YYYY-MM-DD". */
function dateOnly(value) {
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
}

const dayOfWeek = (date) => new Date(`${date}T00:00:00Z`).getUTCDay();
const toMinutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
// Jadwal "buka 24 jam" disimpan 00:00–23:59 (kolom TIME tidak bisa 24:00): 23:59 = akhir hari,
// sehingga pesanan 1 jam mulai 23:00 tetap muat.
const endMinutes = (time) => {
  const minutes = toMinutes(time);
  return minutes >= 23 * 60 + 59 ? 24 * 60 : minutes;
};
const toNumber = (value) => (value === null || value === undefined ? null : Number(value));

/** "Budi Santoso" → "Budi S." (customer belum dikenal provider sebelum pesanan dibayar). */
function shortName(fullName) {
  const words = String(fullName).trim().split(/\s+/);
  return words.length > 1 ? `${words[0]} ${words.at(-1)[0].toUpperCase()}.` : words[0];
}

// Kontak dan alamat lawan transaksi hanya terbuka selama layanan berjalan (BE-07).
// Selesai, kedaluwarsa, dibatalkan, atau direfund → dikunci lagi.
const CONTACT_OPEN = new Set(['paid', 'in_progress']);

/**
 * Apa yang boleh dilihat `viewer` (customer/provider pemilik booking, atau admin) dari
 * data privat booking ini. Data milik sendiri selalu terlihat oleh pemiliknya; data lawan
 * transaksi hanya saat status `paid`/`in_progress`. Admin tidak melihat kontak atau
 * alamat sama sekali (default paling aman; moderasi tidak butuh data itu).
 */
function contactAccess(row, viewer) {
  const open = CONTACT_OPEN.has(row.status);
  const isCustomer = viewer === 'customer';
  const isProvider = viewer === 'provider';
  return {
    providerPhone: isProvider || (isCustomer && open),
    providerAddress: row.service_mode === 'at_provider' && (isProvider || (isCustomer && open)),
    customerPhone: isCustomer || (isProvider && open),
    customerLocation: isCustomer || (isProvider && open),
    // Nama lengkap customer untuk provider: setelah dibayar, dan tetap terlihat setelah
    // selesai/dibatalkan/direfund jika pesanan pernah dibayar. Saat `pending_payment`: nama singkat.
    customerFullName: !isProvider || open || Boolean(row.was_paid),
  };
}

/**
 * Link navigasi Google Maps ke titik pin pelanggan (gratis, tanpa API key). Hanya untuk
 * penyedia jasa selama lokasi pelanggan terbuka untuknya.
 */
function navigationUrl(lat, lng) {
  return `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;
}

/** Aksi yang boleh dilakukan `viewer` pada status booking saat ini (docs/payment-flow.md §8). */
function allowedActions(row, viewer, currentNow) {
  const actions = [];
  if (viewer === 'customer') {
    if (
      row.status === 'pending_payment' &&
      row.payment_due_at &&
      new Date(row.payment_due_at) > currentNow
    ) {
      actions.push('pay');
    }
    if (row.status === 'pending_payment' || row.status === 'paid') {
      actions.push('cancel');
    }
    if (row.status === 'in_progress' && row.provider_done_at) {
      actions.push('confirm');
    }
    if (row.status === 'completed' && !row.has_review) {
      actions.push('review');
    }
  } else if (viewer === 'provider') {
    if (row.status === 'paid' && todayInJakarta(currentNow) >= dateOnly(row.scheduled_date)) {
      actions.push('start');
    }
    if (row.status === 'in_progress' && !row.provider_done_at) {
      actions.push('finish');
    }
    if (row.status === 'paid' || (row.status === 'in_progress' && !row.provider_done_at)) {
      actions.push('cancel');
    }
  } else if (viewer === 'admin') {
    if (row.status === 'completed') {
      actions.push('refund');
    }
  }
  return actions;
}

/**
 * Bentuk booking untuk respons (B2/B3). Field privat diisi atau dikosongkan (`null`)
 * menurut contactAccess(), dipakai sama untuk daftar maupun detail.
 */
function toBooking(row, viewer, { now = new Date(), payUrl } = {}) {
  const access = contactAccess(row, viewer);
  const lat = access.customerLocation ? toNumber(row.location_lat) : null;
  const lng = access.customerLocation ? toNumber(row.location_lng) : null;
  const priceTotal = Number(row.price_total ?? row.estimated_total ?? 0);
  const commissionAmount = Number(row.commission_amount ?? 0);
  const showCommission = viewer === 'provider' || viewer === 'admin';

  const booking = {
    id: row.id,
    code: row.code,
    status: row.status,
    service: {
      id: row.service_id,
      title: row.service_title,
      category: row.category_id
        ? { id: row.category_id, name: row.category_name, slug: row.category_slug }
        : null,
    },
    provider: {
      id: row.provider_id,
      display_name: row.provider_display_name,
      photo_url: row.provider_photo_url ?? null,
      photo_alt: row.provider_photo_alt ?? null,
      rating_avg: toNumber(row.provider_rating_avg) ?? 0,
      rating_count: toNumber(row.provider_rating_count) ?? 0,
      city: row.provider_city,
      district: row.provider_district,
      phone: access.providerPhone ? (row.provider_phone ?? null) : null,
      address_detail: access.providerAddress ? (row.provider_address_detail ?? null) : null,
    },
    customer: {
      name: access.customerFullName ? row.customer_full_name : shortName(row.customer_full_name),
      phone: access.customerPhone ? (row.customer_phone ?? null) : null,
    },
    scheduled_date: dateOnly(row.scheduled_date),
    start_time: String(row.start_time).slice(0, 5),
    service_mode: row.service_mode,
    location: {
      area: row.location_area,
      address: access.customerLocation ? row.location_address : null,
      lat,
      lng,
      navigation_url:
        viewer === 'provider' && row.service_mode === 'at_customer' && lat !== null
          ? navigationUrl(lat, lng)
          : null,
    },
    customer_note: row.customer_note,
    pricing_type_snapshot: row.pricing_type_snapshot,
    unit_price_snapshot: Number(row.unit_price_snapshot),
    quantity: Number(row.quantity),
    estimated_total: Number(row.estimated_total),
    actual_quantity: toNumber(row.actual_quantity),
    final_total: toNumber(row.final_total),
    price: {
      total: priceTotal,
      commission: showCommission ? commissionAmount : null,
      net: showCommission ? priceTotal - commissionAmount : null,
    },
    payment: {
      due_at: row.payment_due_at ?? null,
      paid_at: row.paid_at ?? null,
      refunded_at: row.refunded_at ?? null,
      pay_url: payUrl ?? null,
    },
    provider_done_at: row.provider_done_at ?? null,
    confirm_due_at: row.confirm_due_at ?? null,
    completed_at: row.completed_at ?? null,
    cancelled_by: row.cancelled_by,
    status_reason: row.status_reason,
    allowed_actions: allowedActions(row, viewer, now),
    // Customer pemilik bisa memberi satu ulasan setelah pesanan selesai (R1, BE-08).
    can_review: viewer === 'customer' && row.status === 'completed' && !row.has_review,
    created_at: row.created_at,
  };
  if (row.history) {
    booking.history = row.history.map((entry) => ({
      from_status: entry.from_status,
      to_status: entry.to_status,
      changed_by_role: entry.changed_by_role ?? 'system',
      reason: entry.reason,
      created_at: entry.created_at,
    }));
  }
  // W13: jam server agar hitung mundur di klien tidak bergantung jam perangkat.
  booking.server_now = now.toISOString();
  return booking;
}

const reasonSchema = (min) =>
  z
    .string('Alasan wajib diisi.')
    .trim()
    .min(min, `Alasan minimal ${min} karakter.`)
    .max(500, 'Alasan maksimal 500 karakter.');

const createSchema = z
  .object({
    service_id: z.uuid('service_id harus berupa UUID layanan.'),
    scheduled_date: z
      .string('Tanggal wajib diisi.')
      .regex(DATE_PATTERN, 'Tanggal berformat YYYY-MM-DD.')
      .refine((value) => {
        // Date menggeser tanggal yang tidak ada (2026-02-30 → 2026-03-02), jadi dicek bolak-balik.
        const date = new Date(`${value}T00:00:00Z`);
        return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
      }, 'Tanggal tidak valid.'),
    start_time: z
      .string('Jam mulai wajib diisi.')
      .regex(TIME_PATTERN, 'Jam mulai berformat HH:mm.'),
    service_mode: z.enum(
      ['at_customer', 'at_provider'],
      'Mode layanan: at_customer atau at_provider.',
    ),
    quantity: z
      .number('Jumlah jam harus berupa angka.')
      .positive('Jumlah jam harus lebih dari 0.')
      .max(999, 'Jumlah jam terlalu besar.')
      .refine((value) => Number.isInteger(value * 2), 'Jumlah jam kelipatan 0,5.')
      .optional(),
    location_area: z.string().trim().min(3, 'Area lokasi minimal 3 karakter.').max(100).optional(),
    location_address: z
      .string()
      .trim()
      .min(5, 'Alamat minimal 5 karakter.')
      .max(500, 'Alamat maksimal 500 karakter.')
      .optional(),
    location_lat: z.number('Latitude harus berupa angka.').min(-90).max(90).optional(),
    location_lng: z.number('Longitude harus berupa angka.').min(-180).max(180).optional(),
    customer_note: z.string().trim().max(500, 'Catatan maksimal 500 karakter.').optional(),
  })
  .superRefine((data, ctx) => {
    if (data.service_mode === 'at_customer') {
      // Titik pin wajib supaya penyedia bisa bernavigasi ke lokasi pelanggan.
      for (const field of ['location_area', 'location_address', 'location_lat']) {
        if (data[field] === undefined || data[field] === '') {
          ctx.addIssue({
            code: 'custom',
            path: [field],
            message:
              field === 'location_lat'
                ? 'Pilih titik lokasi di peta (pin) untuk layanan di lokasi customer.'
                : 'Wajib diisi untuk layanan di lokasi customer.',
          });
        }
      }
    }
    if ((data.location_lat === undefined) !== (data.location_lng === undefined)) {
      ctx.addIssue({
        code: 'custom',
        path: ['location_lat'],
        message: 'location_lat dan location_lng wajib dikirim bersamaan.',
      });
    }
  });

const paySchema = z.object({
  return_url: z
    .url('URL kembali tidak valid.')
    .max(500, 'URL kembali maksimal 500 karakter.')
    .optional(),
});

const listSchema = z.object({
  status: z
    .preprocess(
      (value) => (value === '' || value === undefined ? undefined : String(value).split(',')),
      z
        .array(z.enum(STATUSES, `Status tidak dikenal. Pilihan: ${STATUSES.join(', ')}.`))
        .optional(),
    )
    .optional(),
  page: z.coerce.number().int().min(1, 'Halaman minimal 1.').max(10_000).optional(),
  limit: z.coerce.number().int().min(1).max(50, 'Maksimal 50 per halaman.').optional(),
});

const idSchema = z.uuid();

function invalidTransition(current, action) {
  return new ApiError(
    409,
    'INVALID_TRANSITION',
    `Pesanan yang ${STATUS_LABELS[current]} tidak bisa ${action}.`,
  );
}

const reviewSchema = z.object({
  rating: z
    .number('Rating wajib diisi.')
    .int('Rating harus bilangan bulat 1–5.')
    .min(1, 'Rating minimal 1.')
    .max(5, 'Rating maksimal 5.'),
  comment: z
    .string('Komentar harus berupa teks.')
    .trim()
    .max(1000, 'Komentar maksimal 1000 karakter.')
    .optional(),
});

const reviewExists = () => new ApiError(409, 'CONFLICT', 'Pesanan ini sudah diberi ulasan.');

function createBookingsRouter({
  bookings,
  reviews,
  users,
  payments,
  ledger,
  gateway,
  chatHub = null,
  now = () => new Date(),
  config = env,
}) {
  const router = express.Router();
  router.use(requireAuth, requireActiveUser({ users }));

  /** Booking yang boleh dilihat pemanggil beserta perannya di booking itu, atau 404. */
  async function loadForViewer(req) {
    const row = idSchema.safeParse(req.params.id).success
      ? await bookings.findById(req.params.id)
      : null;
    const viewer =
      row &&
      ((req.auth.role === 'admin' && 'admin') ||
        (req.auth.role === 'customer' && row.customer_id === req.auth.userId && 'customer') ||
        (req.auth.role === 'provider' && row.provider_user_id === req.auth.userId && 'provider'));
    // Booking milik orang lain dijawab 404, bukan 403 (API-07).
    if (!viewer) throw new ApiError(404, 'NOT_FOUND', 'Pesanan tidak ditemukan.');
    return { row, viewer };
  }

  // B1 POST /bookings
  router.post('/', requireRole('customer'), async (req, res) => {
    const at = now();
    const body = validate(createSchema, req.body);
    const service = await bookings.findBookableService(body.service_id);
    if (!service) throw new ApiError(404, 'NOT_FOUND', 'Layanan tidak ditemukan.');

    const fieldError = (field, message) =>
      new ApiError(400, 'VALIDATION_ERROR', 'Data yang dikirim belum valid.', [{ field, message }]);

    const today = todayInJakarta(at);
    if (body.scheduled_date < today) {
      throw fieldError('scheduled_date', 'Tanggal pesanan tidak boleh di masa lalu.');
    }
    if (body.scheduled_date === today && body.start_time < timeInJakarta(at)) {
      throw fieldError('start_time', 'Jam yang dipilih sudah lewat.');
    }
    const lastDay = new Date(`${today}T00:00:00Z`);
    lastDay.setUTCDate(lastDay.getUTCDate() + MAX_DAYS_AHEAD);
    if (body.scheduled_date > lastDay.toISOString().slice(0, 10)) {
      throw fieldError(
        'scheduled_date',
        `Tanggal pesanan maksimal ${MAX_DAYS_AHEAD} hari dari hari ini.`,
      );
    }
    if (service.service_mode !== 'both' && service.service_mode !== body.service_mode) {
      throw fieldError('service_mode', 'Mode layanan ini tidak tersedia untuk penyedia jasa ini.');
    }

    let quantity = 1;
    if (service.pricing_type === 'hourly') {
      if (body.quantity === undefined) throw fieldError('quantity', 'Jumlah jam wajib diisi.');
      if (service.min_hours && body.quantity < service.min_hours) {
        throw fieldError('quantity', `Minimal ${service.min_hours} jam untuk layanan ini.`);
      }
      quantity = body.quantity;
    }

    // Pesanan menempati `quantity` jam sejak jam mulai (non-hourly dihitung 1 jam) dan harus
    // muat di satu slot jadwal provider.
    const slots = await bookings.listSlotsForDay(
      service.provider_id,
      dayOfWeek(body.scheduled_date),
    );
    const start = toMinutes(body.start_time);
    const slot = slots.find(
      (s) => start >= toMinutes(s.start_time) && start < endMinutes(s.end_time),
    );
    if (!slot) {
      throw fieldError('start_time', 'Jam yang dipilih berada di luar jam operasional penyedia.');
    }
    if (start + quantity * 60 > endMinutes(slot.end_time)) {
      throw fieldError(
        'start_time',
        `Durasi pesanan melewati jam operasional penyedia (tutup pukul ${slot.end_time}).`,
      );
    }

    const atCustomer = body.service_mode === 'at_customer';
    const unitPrice = Number(service.price_amount);
    const priceTotal = Math.round(unitPrice * quantity);
    const commissionAmount = Math.round((priceTotal * config.payments.commissionBp) / 10000);
    const paymentDueAt = new Date(at.getTime() + config.payments.paymentWindowMinutes * 60000);

    let booking;
    try {
      booking = await bookings.create(
        {
          customerId: req.auth.userId,
          providerId: service.provider_id,
          serviceId: service.id,
          scheduledDate: body.scheduled_date,
          startTime: body.start_time,
          serviceMode: body.service_mode,
          locationArea: atCustomer ? body.location_area : null,
          locationAddress: atCustomer ? body.location_address : null,
          locationLat: atCustomer ? (body.location_lat ?? null) : null,
          locationLng: atCustomer ? (body.location_lng ?? null) : null,
          customerNote: body.customer_note || null,
          pricingType: service.pricing_type,
          unitPrice,
          quantity,
          estimatedTotal: priceTotal,
          priceTotal,
          commissionAmount,
          paymentDueAt,
        },
        { changedBy: req.auth.userId, now: at },
      );
    } catch (error) {
      if (error.code === 'SLOT_CONFLICT') {
        if (error.conflict === 'customer') {
          throw new ApiError(
            409,
            'CONFLICT',
            'Anda sudah punya pesanan aktif ke penyedia ini di jam yang sama.',
          );
        }
        throw new ApiError(
          409,
          'CONFLICT',
          'Jam ini sudah terisi pesanan lain. Silakan pilih jam lain.',
        );
      }
      throw error;
    }
    return sendSuccess(res, toBooking(booking, 'customer', { now: at }), { status: 201 });
  });

  // POST /bookings/:id/pay — buat atau pakai ulang tagihan pembayaran di gateway
  router.post('/:id/pay', requireRole('customer'), async (req, res) => {
    const at = now();
    const { row } = await loadForViewer(req);
    if (row.status !== 'pending_payment') {
      throw invalidTransition(row.status, 'dibayar');
    }
    if (!row.payment_due_at || new Date(row.payment_due_at) <= at) {
      throw new ApiError(
        409,
        'PAYMENT_EXPIRED',
        'Batas waktu pembayaran sudah lewat. Silakan pesan ulang.',
      );
    }

    const body = validate(paySchema, req.body);
    // Harus tepat origin frontend atau path di bawahnya ("https://app.test.evil" tidak lolos).
    const frontendUrl = config.app.frontendUrl;
    const sameApp = (url) => url === frontendUrl || url.startsWith(`${frontendUrl}/`);
    if (body.return_url !== undefined && !sameApp(body.return_url)) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Data yang dikirim belum valid.', [
        { field: 'return_url', message: 'URL kembali harus mengarah ke aplikasi ini.' },
      ]);
    }
    const returnUrl =
      body.return_url ?? `${config.app.frontendUrl}/bookings/${row.code}/pembayaran`;

    let payment = await payments.findReusable(row.id, at);
    if (!payment) {
      const amount = Number(row.price_total);
      const { invoiceId, payUrl } = await gateway.createInvoice({
        reference: row.code,
        amount,
        expiresAt: row.payment_due_at,
        returnUrl,
      });
      payment = await payments.createPending({
        bookingId: row.id,
        gateway: config.payments.gateway,
        invoiceId,
        amount,
        payUrl,
        expiresAt: row.payment_due_at,
        createdAt: at,
      });
    }

    return sendSuccess(res, {
      pay_url: payment.pay_url,
      expires_at: payment.expires_at,
      booking: toBooking(row, 'customer', { now: at, payUrl: payment.pay_url }),
    });
  });

  // B2 GET /bookings
  router.get('/', requireRole('customer', 'provider'), async (req, res) => {
    const at = now();
    const query = validate(listSchema, req.query);
    const page = query.page ?? 1;
    const limit = query.limit ?? 12;
    const owner =
      req.auth.role === 'customer'
        ? { customerId: req.auth.userId }
        : { providerId: await bookings.findProviderProfileId(req.auth.userId) };
    if (owner.providerId === null) {
      return sendSuccess(res, [], { meta: { page, limit, total_items: 0, total_pages: 0 } });
    }

    const { items, total } = await bookings.list({ ...owner, statuses: query.status, page, limit });
    return sendSuccess(
      res,
      items.map((row) => toBooking(row, req.auth.role, { now: at })),
      { meta: { page, limit, total_items: total, total_pages: Math.ceil(total / limit) } },
    );
  });

  // B3 GET /bookings/:id
  router.get('/:id', async (req, res) => {
    const at = now();
    const { row, viewer } = await loadForViewer(req);
    let payUrl = null;
    if (viewer === 'customer' && row.status === 'pending_payment') {
      const pending = await payments.findReusable(row.id, at);
      payUrl = pending?.pay_url ?? null;
    }
    return sendSuccess(res, toBooking(row, viewer, { now: at, payUrl }));
  });

  // R1 POST /bookings/:id/reviews (issue #13) dan /bookings/:id/review (api-contract.md)
  const reviewHandler = async (req, res) => {
    const { row } = await loadForViewer(req);
    if (row.customer_id !== req.auth.userId) {
      throw new ApiError(404, 'NOT_FOUND', 'Pesanan tidak ditemukan.');
    }
    const body = validate(reviewSchema, req.body);
    if (row.status !== 'completed') {
      throw new ApiError(
        409,
        'INVALID_TRANSITION',
        'Ulasan hanya bisa diberikan setelah pesanan selesai.',
      );
    }
    if (row.has_review) throw reviewExists();

    let review;
    try {
      review = await reviews.createForBooking({
        bookingId: row.id,
        customerId: row.customer_id,
        providerId: row.provider_id,
        rating: body.rating,
        comment: body.comment || null,
        createdAt: now(),
      });
    } catch (error) {
      // Dua ulasan bersamaan untuk booking yang sama: index unik reviews_booking_id_unique.
      if (error.code === 'ER_DUP_ENTRY') throw reviewExists();
      throw error;
    }
    return sendSuccess(res, review, { status: 201 });
  };
  router.post('/:id/reviews', requireRole('customer'), reviewHandler);
  router.post('/:id/review', requireRole('customer'), reviewHandler);

  /**
   * Mendaftarkan aksi status di PUT dan POST.
   * `handle` menerima { viewer, body, row, at } dan mengembalikan { to, decide } untuk transition().
   */
  function action(name, handle) {
    const handler = async (req, res) => {
      const at = now();
      const { row, viewer } = await loadForViewer(req);
      if (viewer === 'admin') {
        throw new ApiError(403, 'FORBIDDEN', 'Admin tidak bisa mengubah status pesanan di sini.');
      }
      const { to, decide } = handle({ viewer, body: req.body ?? {}, row, at });
      const updated = await bookings.transition(row.id, {
        to,
        changedBy: req.auth.userId,
        decide,
        at,
      });
      emitBookingUpdated(chatHub, updated);
      return sendSuccess(res, toBooking(updated, viewer, { now: at }));
    };
    router.put(`/:id/${name}`, handler);
    router.post(`/:id/${name}`, handler);
  }

  const providerOnly = (viewer, what) => {
    if (viewer !== 'provider') {
      throw new ApiError(403, 'FORBIDDEN', `Hanya penyedia jasa yang bisa ${what} pesanan.`);
    }
  };
  const requireStatus = (current, allowed, what) => {
    if (!allowed.includes(current.status)) throw invalidTransition(current.status, what);
  };

  // start: paid → in_progress, mulai paling cepat di tanggal jadwal (WIB)
  action('start', ({ viewer, at }) => {
    providerOnly(viewer, 'memulai');
    return {
      to: 'in_progress',
      decide: (current) => {
        requireStatus(current, ['paid'], 'dimulai');
        if (todayInJakarta(at) < dateOnly(current.scheduled_date)) {
          throw new ApiError(
            400,
            'VALIDATION_ERROR',
            'Pesanan baru bisa dimulai pada tanggal jadwalnya.',
          );
        }
        return {};
      },
    };
  });

  // finish: penyedia menandai pekerjaan selesai (status tetap in_progress, catat batas konfirmasi)
  action('finish', ({ viewer, at }) => {
    providerOnly(viewer, 'menandai selesai');
    return {
      to: 'in_progress',
      decide: (current) => {
        requireStatus(current, ['in_progress'], 'ditandai selesai');
        if (current.provider_done_at) {
          throw new ApiError(409, 'INVALID_TRANSITION', 'Pesanan ini sudah ditandai selesai.');
        }
        const confirmDueAt = new Date(at.getTime() + config.payments.confirmWindowHours * 3600000);
        return {
          changes: { provider_done_at: at, confirm_due_at: confirmDueAt },
        };
      },
    };
  });

  // confirm: pelanggan mengonfirmasi selesai → completed + 2 baris pendapatan (ledger)
  action('confirm', ({ viewer, at }) => {
    if (viewer !== 'customer') {
      throw new ApiError(403, 'FORBIDDEN', 'Hanya pelanggan yang bisa mengonfirmasi pesanan.');
    }
    return {
      to: 'completed',
      decide: (current) => {
        requireStatus(current, ['in_progress'], 'dikonfirmasi selesai');
        if (!current.provider_done_at) {
          throw new ApiError(
            409,
            'INVALID_TRANSITION',
            'Penyedia jasa belum menandai pesanan ini selesai.',
          );
        }
        const availableAt = new Date(at.getTime() + config.payments.holdDays * 86400000);
        return {
          changes: {
            completed_at: at,
            final_total: Number(current.price_total),
            // Per jam: jam aktual = jam yang dipesan & dibayar (estimasi = total final).
            ...(current.pricing_type_snapshot === 'hourly'
              ? { actual_quantity: Number(current.quantity) }
              : {}),
          },
          effects: (connection, cur) =>
            ledger.insertCompletion(connection, {
              providerId: cur.provider_id,
              bookingId: cur.id,
              priceTotal: Number(cur.price_total),
              commissionAmount: Number(cur.commission_amount),
              availableAt,
              createdAt: at,
            }),
        };
      },
    };
  });

  // cancel: pending_payment → cancelled (+ kedaluwarsakan tagihan); paid/in_progress → refunded
  action('cancel', ({ viewer, body, row, at }) => {
    const reason =
      viewer === 'provider'
        ? validate(z.object({ reason: reasonSchema(10) }), body).reason
        : validate(
            z.object({
              reason: reasonSchema(1)
                .optional()
                .or(z.literal('').transform(() => undefined)),
            }),
            body,
          ).reason;

    const to = row.status === 'pending_payment' ? 'cancelled' : 'refunded';

    return {
      to,
      decide: (current) => {
        requireStatus(
          current,
          viewer === 'provider' ? ['paid', 'in_progress'] : ['pending_payment', 'paid'],
          'dibatalkan',
        );
        if (viewer === 'provider' && current.status === 'in_progress' && current.provider_done_at) {
          throw new ApiError(
            409,
            'INVALID_TRANSITION',
            'Pesanan yang sudah ditandai selesai tidak bisa dibatalkan.',
          );
        }

        if (current.status === 'pending_payment') {
          if (to !== 'cancelled') throw invalidTransition(current.status, 'dibatalkan');
          return {
            changes: { cancelled_by: viewer, status_reason: reason ?? null },
            reason: reason ?? null,
            effects: async (connection) => {
              const pendingPayments = await payments.listPendingForUpdate(connection, current.id);
              for (const payment of pendingPayments) {
                await payments.setStatus(connection, payment.id, {
                  from: 'pending',
                  to: 'expired',
                  at,
                });
                await gateway.expireInvoice(payment.gateway_invoice_id);
              }
            },
          };
        }

        if (to !== 'refunded') throw invalidTransition(current.status, 'dibatalkan');
        return {
          changes: { cancelled_by: viewer, status_reason: reason ?? null, refunded_at: at },
          reason: reason ?? null,
          effects: async (connection) => {
            const payment = await payments.findSucceededForUpdate(connection, current.id);
            if (!payment) {
              throw new ApiError(
                409,
                'PAYMENT_NOT_FOUND',
                'Data pembayaran pesanan ini tidak ditemukan.',
              );
            }
            try {
              await gateway.refund({
                invoiceId: payment.gateway_invoice_id,
                amount: Number(payment.amount),
              });
            } catch {
              throw new ApiError(502, 'GATEWAY_ERROR', 'Refund gagal diproses. Silakan coba lagi.');
            }
            await payments.setStatus(connection, payment.id, {
              from: 'succeeded',
              to: 'refunded',
              at,
            });
          },
        };
      },
    };
  });

  return router;
}

module.exports = {
  createBookingsRouter,
  shortName,
  todayInJakarta,
  timeInJakarta,
  contactAccess,
};
