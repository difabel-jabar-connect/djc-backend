// Event real-time perubahan status pesanan (Socket.io, room `user:<id>`).
//
// `booking_updated` { booking_id, code, status } dikirim ke pelanggan dan penyedia pesanan
// setiap kali statusnya berubah lewat API (aksi pesanan, notifikasi pembayaran). Klien cukup
// memuat ulang daftar/detail pesanan saat menerima event ini.

/** Kirim `booking_updated` ke kedua pihak pesanan. Tidak pernah melempar error. */
function emitBookingUpdated(hub, row) {
  if (!hub || !row?.id) return;
  const payload = { booking_id: row.id, code: row.code ?? null, status: row.status };
  try {
    if (row.customer_id) hub.toUser(row.customer_id, 'booking_updated', payload);
    if (row.provider_user_id) hub.toUser(row.provider_user_id, 'booking_updated', payload);
  } catch (error) {
    console.error(`[realtime] gagal mengirim booking_updated: ${error.message}`);
  }
}

/** Muat pesanan lalu kirim `booking_updated`; kegagalan hanya dicatat. */
async function notifyBookingById(hub, bookings, bookingId) {
  if (!hub || !bookingId || typeof bookings?.findById !== 'function') return;
  try {
    emitBookingUpdated(hub, await bookings.findById(bookingId));
  } catch (error) {
    console.error(`[realtime] gagal memuat pesanan ${bookingId}: ${error.message}`);
  }
}

module.exports = { emitBookingUpdated, notifyBookingById };
