const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;

const BANKS = {
  BCA: 'BCA',
  BNI: 'BNI',
  BRI: 'BRI',
  MANDIRI: 'Bank Mandiri',
  BSI: 'Bank Syariah Indonesia',
  CIMB: 'CIMB Niaga',
  PERMATA: 'Bank Permata',
  BJB: 'Bank BJB',
};

const rupiahFormatter = new Intl.NumberFormat('id-ID', {
  style: 'currency',
  currency: 'IDR',
  maximumFractionDigits: 0,
});

const dateWibFormatter = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta',
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});

const timeWibFormatter = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function formatRupiah(amount) {
  // Intl id-ID memberi spasi tak terputus setelah "Rp"; disamakan dengan tampilan FE (Rp50.000).
  return rupiahFormatter.format(Number(amount)).replace(/\s/g, '');
}

function formatWibDateTime(value) {
  const date = value instanceof Date ? value : new Date(value);
  return `${dateWibFormatter.format(date)} ${timeWibFormatter.format(date)} WIB`;
}

/** Menyamarkan nomor rekening dengan 4 digit terakhir (contoh: ****1234). */
function maskAccount(last4) {
  return `****${last4}`;
}

/**
 * Mengembalikan alasan penolakan pencairan pertama yang berlaku sesuai urutan aturan §7,
 * atau `null` bila pencairan memenuhi semua syarat.
 */
function payoutRejection({ available, account, amount, now, config }) {
  if (!account || (account.status !== undefined && account.status !== 'active')) {
    return { reason: 'NO_BANK_ACCOUNT' };
  }

  const nowMs = (now instanceof Date ? now : new Date(now)).getTime();
  if (account.usable_from) {
    const usableMs = (
      account.usable_from instanceof Date ? account.usable_from : new Date(account.usable_from)
    ).getTime();
    if (usableMs > nowMs) {
      return { reason: 'BANK_ACCOUNT_COOLDOWN', usable_from: account.usable_from };
    }
  }

  const availableNum = Number(available);
  if (availableNum < 0) {
    return { reason: 'NEGATIVE_BALANCE', amount: -availableNum };
  }

  const payoutMin = Number(config.payoutMin);
  const requested = amount === undefined || amount === null ? availableNum : Number(amount);
  if (requested < payoutMin) {
    return { reason: 'BELOW_MINIMUM', minimum: payoutMin };
  }

  if (requested > availableNum) {
    return { reason: 'EXCEEDS_AVAILABLE', available: availableNum };
  }

  return null;
}

/** Mengubah objek penolakan pencairan menjadi pesan berbahasa Indonesia. */
function rejectionMessage(rejection) {
  if (!rejection) return null;
  switch (rejection.reason) {
    case 'NO_BANK_ACCOUNT':
      return 'Tambahkan rekening bank terlebih dahulu.';
    case 'BANK_ACCOUNT_COOLDOWN':
      return `Rekening baru bisa dipakai mulai ${formatWibDateTime(rejection.usable_from)}.`;
    case 'NEGATIVE_BALANCE':
      return `Ada potongan ${formatRupiah(rejection.amount)} dari pendapatan berikutnya.`;
    case 'BELOW_MINIMUM':
      return `Minimal pencairan ${formatRupiah(rejection.minimum)}.`;
    case 'EXCEEDS_AVAILABLE':
      return 'Jumlah melebihi pendapatan yang siap dicairkan.';
    default:
      return 'Pencairan dana tidak dapat diproses.';
  }
}

/**
 * Menghitung jadwal pencairan otomatis berikutnya: Senin pukul 08.00 WIB (= 01.00 UTC)
 * yang ketat lebih besar dari `now`.
 */
function nextScheduledPayoutAt(now) {
  const nowDate = now instanceof Date ? now : new Date(now);
  const wib = new Date(nowDate.getTime() + WIB_OFFSET_MS);
  const daysUntilMonday = (1 - wib.getUTCDay() + 7) % 7;
  const candidate = new Date(
    Date.UTC(wib.getUTCFullYear(), wib.getUTCMonth(), wib.getUTCDate() + daysUntilMonday, 1, 0, 0),
  );
  if (candidate.getTime() > nowDate.getTime()) {
    return candidate;
  }
  return new Date(
    Date.UTC(
      wib.getUTCFullYear(),
      wib.getUTCMonth(),
      wib.getUTCDate() + daysUntilMonday + 7,
      1,
      0,
      0,
    ),
  );
}

/** True bila `now` di zona waktu WIB adalah Senin pukul 08.00 atau sesudahnya. */
function isScheduledPayoutWindow(now) {
  const nowDate = now instanceof Date ? now : new Date(now);
  const wib = new Date(nowDate.getTime() + WIB_OFFSET_MS);
  return wib.getUTCDay() === 1 && wib.getUTCHours() >= 8;
}

/** Kunci idempotensi pencairan terjadwal berdasarkan tanggal WIB (`scheduled-YYYY-MM-DD`). */
function scheduledPayoutKey(now) {
  const nowDate = now instanceof Date ? now : new Date(now);
  const wib = new Date(nowDate.getTime() + WIB_OFFSET_MS);
  return `scheduled-${wib.toISOString().slice(0, 10)}`;
}

module.exports = {
  BANKS,
  maskAccount,
  payoutRejection,
  rejectionMessage,
  nextScheduledPayoutAt,
  isScheduledPayoutWindow,
  scheduledPayoutKey,
};
