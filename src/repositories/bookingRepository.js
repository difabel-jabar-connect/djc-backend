const crypto = require('node:crypto');
const db = require('../config/db');
const ledgerRepository = require('./ledgerRepository');

const { randomUUID } = crypto;

const EXPIRE_PAYMENT_REASON = 'Batas waktu pembayaran habis.';
const AUTO_CONFIRM_REASON = 'Dikonfirmasi otomatis setelah batas konfirmasi.';
const DAY_MS = 24 * 60 * 60 * 1000;
const RETRYABLE_LOCK_ERRORS = new Set(['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT']);

// Kolom booking beserta data layanan, provider, dan customer untuk serializer di route.
// Kontak dan alamat dibaca di sini, tetapi hanya dikirim ke lawan transaksi saat status
// mengizinkan (aturan buka-tutup di src/routes/bookings.js, BE-07).
const COLUMNS = `b.id, b.code, b.status, b.customer_id, b.provider_id, b.service_id,
  b.scheduled_date, b.start_time, b.service_mode, b.location_area, b.location_address,
  b.location_lat, b.location_lng, b.customer_note, b.pricing_type_snapshot,
  b.unit_price_snapshot, b.quantity, b.estimated_total, b.actual_quantity, b.final_total,
  b.price_total, b.commission_amount, b.payment_due_at, b.paid_at,
  b.provider_done_at, b.confirm_due_at, b.completed_at, b.refunded_at,
  b.cancelled_by, b.status_reason, b.created_at, b.updated_at,
  sv.title AS service_title,
  c.id AS category_id, c.name AS category_name, c.slug AS category_slug,
  p.user_id AS provider_user_id, p.display_name AS provider_display_name,
  p.photo_url AS provider_photo_url, p.photo_alt AS provider_photo_alt,
  p.rating_avg AS provider_rating_avg, p.rating_count AS provider_rating_count,
  p.city AS provider_city, p.district AS provider_district,
  p.address_detail AS provider_address_detail, pu.phone AS provider_phone,
  cu.full_name AS customer_full_name, cu.phone AS customer_phone,
  EXISTS (SELECT 1 FROM booking_status_history h
          WHERE h.booking_id = b.id AND h.to_status = 'paid') AS was_paid,
  EXISTS (SELECT 1 FROM reviews r WHERE r.booking_id = b.id) AS has_review`;

const FROM = `FROM bookings b
  JOIN services sv ON sv.id = b.service_id
  JOIN categories c ON c.id = sv.category_id
  JOIN provider_profiles p ON p.id = b.provider_id
  JOIN users pu ON pu.id = p.user_id
  JOIN users cu ON cu.id = b.customer_id`;

/** Layanan yang boleh dipesan: aktif, kategori aktif, provider verified dengan akun aktif. */
async function findBookableService(serviceId) {
  const [rows] = await db.getPool().query(
    `SELECT sv.id, sv.provider_id, sv.pricing_type, sv.price_amount, sv.min_hours,
            sv.service_mode
     FROM services sv
     JOIN categories c ON c.id = sv.category_id
     JOIN provider_profiles p ON p.id = sv.provider_id
     JOIN users u ON u.id = p.user_id
     WHERE sv.id = ? AND sv.is_active = TRUE AND c.is_active = TRUE
       AND p.verification_status = 'verified' AND u.status = 'active'
     LIMIT 1`,
    [serviceId],
  );
  return rows[0] ?? null;
}

/** Slot jadwal provider di satu hari (0 = Minggu), jam berformat "HH:mm". */
async function listSlotsForDay(providerId, dayOfWeek) {
  const [rows] = await db.getPool().query(
    `SELECT start_time, end_time FROM provider_availability
       WHERE provider_id = ? AND day_of_week = ? ORDER BY start_time`,
    [providerId, dayOfWeek],
  );
  return rows.map((row) => ({
    start_time: String(row.start_time).slice(0, 5),
    end_time: String(row.end_time).slice(0, 5),
  }));
}

/**
 * Rentang jam yang sudah dipegang pesanan lain pada tanggal itu (W6): `paid`, `in_progress`,
 * dan `pending_payment` yang batas bayarnya belum lewat. Tanpa data pelanggan apa pun.
 */
async function listBookedRanges(providerId, date, now) {
  const [rows] = await db.getPool().query(
    `SELECT TIME_FORMAT(start_time, '%H:%i') AS start_time,
            TIME_FORMAT(ADDTIME(start_time, SEC_TO_TIME(ROUND(quantity * 3600))), '%H:%i') AS end_time
     FROM bookings
     WHERE provider_id = ? AND scheduled_date = ?
       AND (status IN ('paid', 'in_progress') OR (status = 'pending_payment' AND payment_due_at > ?))
     ORDER BY start_time`,
    [providerId, date, now],
  );
  return rows.map((row) => ({ start_time: row.start_time, end_time: row.end_time }));
}

async function findProviderProfileId(userId) {
  const [rows] = await db
    .getPool()
    .query('SELECT id FROM provider_profiles WHERE user_id = ? LIMIT 1', [userId]);
  return rows[0]?.id ?? null;
}

// Kode booking yang mudah dibaca, mis. DJC-7K2M9QXA (tanpa huruf mirip 0/O, 1/I).
const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
function generateCode() {
  const bytes = crypto.randomBytes(8);
  return `DJC-${Array.from(bytes, (byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join('')}`;
}

function insertHistory(connection, { bookingId, from, to, changedBy, reason, at }) {
  return connection.query(
    `INSERT INTO booking_status_history
       (id, booking_id, from_status, to_status, changed_by, reason, created_at)
     VALUES (?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP(6)))`,
    [randomUUID(), bookingId, from, to, changedBy, reason, at ?? null],
  );
}

async function inTransaction(fn) {
  const connection = await db.getPool().getConnection();
  try {
    await connection.beginTransaction();
    const result = await fn(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

/**
 * Cek bentrok jadwal di dalam transaksi create: pesanan yang memegang jadwal adalah
 * `paid`, `in_progress`, atau `pending_payment` dengan `payment_due_at > now`.
 */
async function conflictFor(conn, { customerId, providerId, date, startSec, endSec, now }) {
  const [rows] = await conn.query(
    `SELECT customer_id FROM bookings
     WHERE provider_id = ? AND scheduled_date = ?
       AND (
         status IN ('paid', 'in_progress')
         OR (status = 'pending_payment' AND payment_due_at > ?)
       )
       AND TIME_TO_SEC(start_time) < ?
       AND TIME_TO_SEC(start_time) + quantity * 3600 > ?`,
    [providerId, date, now, endSec, startSec],
  );
  if (rows.some((row) => row.customer_id === customerId)) return 'customer';
  if (rows.length > 0) return 'provider';
  return null;
}

/** Membuat booking `pending_payment` setelah mengunci provider dan memeriksa bentrok jadwal. */
async function create(booking, { changedBy, now }) {
  const id = randomUUID();
  const [hours, minutes] = String(booking.startTime).split(':').map(Number);
  const startSec = hours * 3600 + minutes * 60;
  const endSec = startSec + Number(booking.quantity) * 3600;

  await inTransaction(async (connection) => {
    await connection.query('SELECT id FROM provider_profiles WHERE id = ? FOR UPDATE', [
      booking.providerId,
    ]);
    const conflict = await conflictFor(connection, {
      customerId: booking.customerId,
      providerId: booking.providerId,
      date: booking.scheduledDate,
      startSec,
      endSec,
      now,
    });
    if (conflict) {
      throw Object.assign(new Error('Jadwal bentrok.'), { code: 'SLOT_CONFLICT', conflict });
    }

    // Kode unik dibuat acak; bentrok (sangat jarang) dicoba ulang.
    for (let attempt = 0; ; attempt += 1) {
      try {
        await connection.query(
          `INSERT INTO bookings
             (id, code, status, customer_id, provider_id, service_id, scheduled_date, start_time,
              service_mode, location_area, location_address, location_lat, location_lng,
              customer_note, pricing_type_snapshot, unit_price_snapshot, quantity, estimated_total,
              price_total, commission_amount, payment_due_at, created_at)
           VALUES (?, ?, 'pending_payment', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                   COALESCE(?, CURRENT_TIMESTAMP(6)))`,
          [
            id,
            generateCode(),
            booking.customerId,
            booking.providerId,
            booking.serviceId,
            booking.scheduledDate,
            booking.startTime,
            booking.serviceMode,
            booking.locationArea,
            booking.locationAddress,
            booking.locationLat,
            booking.locationLng,
            booking.customerNote,
            booking.pricingType,
            booking.unitPrice,
            booking.quantity,
            booking.estimatedTotal,
            booking.priceTotal,
            booking.commissionAmount,
            booking.paymentDueAt,
            now ?? null,
          ],
        );
        break;
      } catch (error) {
        if (
          error.code !== 'ER_DUP_ENTRY' ||
          !/bookings_code_unique/.test(error.message) ||
          attempt >= 4
        ) {
          throw error;
        }
      }
    }
    await insertHistory(connection, {
      bookingId: id,
      from: null,
      to: 'pending_payment',
      changedBy,
      reason: null,
      at: now,
    });
  });
  return findById(id);
}

async function findById(id) {
  const pool = db.getPool();
  const [rows] = await pool.query(`SELECT ${COLUMNS} ${FROM} WHERE b.id = ? LIMIT 1`, [id]);
  if (!rows[0]) return null;
  const [history] = await pool.query(
    `SELECT h.from_status, h.to_status, h.reason, h.created_at, u.role AS changed_by_role
     FROM booking_status_history h LEFT JOIN users u ON u.id = h.changed_by
     WHERE h.booking_id = ? ORDER BY h.created_at, h.id`,
    [id],
  );
  return { ...rows[0], history };
}

/**
 * Daftar booking milik customer (`customerId`) atau provider (`providerId`), urut jadwal
 * terbaru. Mengembalikan { items, total }.
 */
async function list({ customerId, providerId, statuses, page, limit }) {
  const where = [];
  const params = [];
  if (customerId) {
    where.push('b.customer_id = ?');
    params.push(customerId);
  }
  if (providerId) {
    where.push('b.provider_id = ?');
    params.push(providerId);
  }
  if (statuses?.length) {
    where.push(`b.status IN (${statuses.map(() => '?').join(', ')})`);
    params.push(...statuses);
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const pool = db.getPool();
  const [[{ total }]] = await pool.query(`SELECT COUNT(*) AS total ${FROM} ${clause}`, params);
  const [rows] = await pool.query(
    `SELECT ${COLUMNS} ${FROM} ${clause}
     ORDER BY b.scheduled_date DESC, b.start_time DESC, b.created_at DESC
     LIMIT ? OFFSET ?`,
    [...params, limit, (page - 1) * limit],
  );
  return { items: rows, total: Number(total) };
}

/**
 * Mengubah status booking dalam transaksi: mengunci baris, memanggil
 * `decide(current, { connection })` untuk validasi dan perubahan kolom, memperbarui booking,
 * menulis riwayat bila status berubah, lalu menjalankan `effects` masih di dalam transaksi.
 */
async function transition(id, { to, changedBy, decide, at }) {
  await inTransaction(async (connection) => {
    const [rows] = await connection.query(
      `SELECT id, code, status, customer_id, provider_id, scheduled_date, start_time, quantity,
              pricing_type_snapshot, unit_price_snapshot, estimated_total, price_total,
              commission_amount, payment_due_at, provider_done_at, confirm_due_at
       FROM bookings WHERE id = ? FOR UPDATE`,
      [id],
    );
    const current = rows[0];
    const { changes = {}, reason = null, effects } = await decide(current, { connection });
    const sets = ['status = ?'];
    const values = [to];
    for (const [column, value] of Object.entries(changes)) {
      sets.push(`${column} = ?`);
      values.push(value);
    }
    await connection.query(`UPDATE bookings SET ${sets.join(', ')} WHERE id = ?`, [...values, id]);
    if (to !== current.status) {
      await insertHistory(connection, {
        bookingId: id,
        from: current.status,
        to,
        changedBy,
        reason,
        at,
      });
    }
    if (effects) {
      await effects(connection, current);
    }
  });
  return findById(id);
}

/** Daftar id booking pending_payment yang melewati payment_due_at (tanpa kunci). */
async function listOverduePayments(now, limit = 100) {
  const [rows] = await db.getPool().query(
    `SELECT id FROM bookings
     WHERE status = 'pending_payment' AND payment_due_at <= ?
     ORDER BY payment_due_at
     LIMIT ?`,
    [now, Number(limit)],
  );
  return rows.map((row) => row.id);
}

/**
 * Mengkedaluwarsakan satu booking `pending_payment` yang melewati batas bayar. Pembacaan pertama
 * di transaksi memakai `FOR UPDATE SKIP LOCKED` agar aman terhadap REPEATABLE READ dan persaingan.
 */
async function expireOne(id, now) {
  const nowDate = now instanceof Date ? now : new Date(now);
  try {
    return await inTransaction(async (connection) => {
      const [rows] = await connection.query(
        `SELECT id, status, payment_due_at
         FROM bookings
         WHERE id = ?
         FOR UPDATE SKIP LOCKED`,
        [id],
      );
      const row = rows[0];
      if (
        !row ||
        row.status !== 'pending_payment' ||
        !row.payment_due_at ||
        new Date(row.payment_due_at).getTime() > nowDate.getTime()
      ) {
        return null;
      }

      await connection.query(
        `UPDATE bookings SET status = 'expired', status_reason = ? WHERE id = ?`,
        [EXPIRE_PAYMENT_REASON, id],
      );
      await insertHistory(connection, {
        bookingId: id,
        from: 'pending_payment',
        to: 'expired',
        changedBy: null,
        reason: EXPIRE_PAYMENT_REASON,
        at: nowDate,
      });

      const [pendingPayments] = await connection.query(
        `SELECT id, gateway_invoice_id
         FROM payments
         WHERE booking_id = ? AND status = 'pending'
         FOR UPDATE`,
        [id],
      );
      if (pendingPayments.length > 0) {
        const paymentIds = pendingPayments.map((payment) => payment.id);
        const placeholders = paymentIds.map(() => '?').join(', ');
        await connection.query(
          `UPDATE payments SET status = 'expired' WHERE id IN (${placeholders})`,
          paymentIds,
        );
      }

      return { invoiceIds: pendingPayments.map((payment) => payment.gateway_invoice_id) };
    });
  } catch (error) {
    if (RETRYABLE_LOCK_ERRORS.has(error.code)) return null;
    throw error;
  }
}

/** Daftar id booking in_progress yang sudah ditandai selesai penyedia dan melewati confirm_due_at. */
async function listDueConfirmations(now, limit = 100) {
  const [rows] = await db.getPool().query(
    `SELECT id FROM bookings
     WHERE status = 'in_progress' AND provider_done_at IS NOT NULL AND confirm_due_at <= ?
     ORDER BY confirm_due_at
     LIMIT ?`,
    [now, Number(limit)],
  );
  return rows.map((row) => row.id);
}

/**
 * Mengonfirmasi otomatis satu booking `in_progress` yang melewati batas konfirmasi pelanggan,
 * menandai `completed`, menulis riwayat sistem, dan mencatat 2 baris ledger pendapatan.
 */
async function autoConfirmOne(id, now, holdDays) {
  const nowDate = now instanceof Date ? now : new Date(now);
  try {
    return await inTransaction(async (connection) => {
      const [rows] = await connection.query(
        `SELECT id, status, provider_id, price_total, commission_amount,
                provider_done_at, confirm_due_at
         FROM bookings
         WHERE id = ?
         FOR UPDATE SKIP LOCKED`,
        [id],
      );
      const row = rows[0];
      if (
        !row ||
        row.status !== 'in_progress' ||
        !row.provider_done_at ||
        !row.confirm_due_at ||
        new Date(row.confirm_due_at).getTime() > nowDate.getTime()
      ) {
        return null;
      }

      await connection.query(
        `UPDATE bookings
         SET status = 'completed', completed_at = ?, final_total = price_total,
             actual_quantity = CASE WHEN pricing_type_snapshot = 'hourly' THEN quantity
                                    ELSE actual_quantity END
         WHERE id = ?`,
        [nowDate, id],
      );
      await insertHistory(connection, {
        bookingId: id,
        from: 'in_progress',
        to: 'completed',
        changedBy: null,
        reason: AUTO_CONFIRM_REASON,
        at: nowDate,
      });

      const availableAt = new Date(nowDate.getTime() + Number(holdDays) * DAY_MS);
      await ledgerRepository.insertCompletion(connection, {
        providerId: row.provider_id,
        bookingId: row.id,
        priceTotal: Number(row.price_total),
        commissionAmount: Number(row.commission_amount),
        availableAt,
        createdAt: nowDate,
      });

      return { id: row.id };
    });
  } catch (error) {
    if (RETRYABLE_LOCK_ERRORS.has(error.code)) return null;
    throw error;
  }
}

module.exports = {
  findBookableService,
  listSlotsForDay,
  listBookedRanges,
  findProviderProfileId,
  create,
  findById,
  list,
  transition,
  listOverduePayments,
  expireOne,
  listDueConfirmations,
  autoConfirmOne,
};
