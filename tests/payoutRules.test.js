process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  BANKS,
  maskAccount,
  payoutRejection,
  rejectionMessage,
  nextScheduledPayoutAt,
  isScheduledPayoutWindow,
  scheduledPayoutKey,
} = require('../src/services/payoutRules');
const {
  hashNik,
  encryptNik,
  decryptNik,
  hmacFor,
  encryptFor,
  decryptFor,
} = require('../src/utils/nik');

const CONFIG = { payoutMin: 50000, payoutFee: 2500 };
const NOW = new Date('2026-12-10T07:30:00.000Z'); // Kamis 10 Des 2026 14.30 WIB
const ACTIVE_ACCOUNT = {
  id: 'acc-1',
  status: 'active',
  usable_from: new Date('2026-12-09T00:00:00.000Z'),
};

test('payoutRejection: memeriksa urutan 5 alasan penolakan lalu null bila lolos', () => {
  // 1. Tidak ada rekening aktif (mengalahkan saldo negatif & di bawah minimum).
  assert.deepEqual(
    payoutRejection({ available: -10000, account: null, amount: 1000, now: NOW, config: CONFIG }),
    { reason: 'NO_BANK_ACCOUNT' },
  );
  assert.deepEqual(
    payoutRejection({
      available: 200000,
      account: { status: 'pending_otp', usable_from: null },
      amount: 100000,
      now: NOW,
      config: CONFIG,
    }),
    { reason: 'NO_BANK_ACCOUNT' },
  );

  // 2. Rekening masih dalam masa tunggu cooldown (mengalahkan saldo negatif).
  const futureUsable = new Date('2026-12-11T07:30:00.000Z');
  assert.deepEqual(
    payoutRejection({
      available: -20000,
      account: { status: 'active', usable_from: futureUsable },
      amount: undefined,
      now: NOW,
      config: CONFIG,
    }),
    { reason: 'BANK_ACCOUNT_COOLDOWN', usable_from: futureUsable },
  );

  // 3. Saldo negatif.
  assert.deepEqual(
    payoutRejection({
      available: -35000,
      account: ACTIVE_ACCOUNT,
      amount: 50000,
      now: NOW,
      config: CONFIG,
    }),
    { reason: 'NEGATIVE_BALANCE', amount: 35000 },
  );

  // 4. Di bawah minimum pencairan (baik default available maupun amount eksplisit).
  assert.deepEqual(
    payoutRejection({
      available: 49999,
      account: ACTIVE_ACCOUNT,
      amount: undefined,
      now: NOW,
      config: CONFIG,
    }),
    { reason: 'BELOW_MINIMUM', minimum: 50000 },
  );
  assert.deepEqual(
    payoutRejection({
      available: 200000,
      account: ACTIVE_ACCOUNT,
      amount: 40000,
      now: NOW,
      config: CONFIG,
    }),
    { reason: 'BELOW_MINIMUM', minimum: 50000 },
  );

  // 5. Jumlah melebihi saldo siap dicairkan.
  assert.deepEqual(
    payoutRejection({
      available: 100000,
      account: ACTIVE_ACCOUNT,
      amount: 150000,
      now: NOW,
      config: CONFIG,
    }),
    { reason: 'EXCEEDS_AVAILABLE', available: 100000 },
  );

  // 6. Lolos semua aturan (tanpa amount dan dengan amount).
  assert.equal(
    payoutRejection({
      available: 135000,
      account: ACTIVE_ACCOUNT,
      amount: undefined,
      now: NOW,
      config: CONFIG,
    }),
    null,
  );
  assert.equal(
    payoutRejection({
      available: 135000,
      account: ACTIVE_ACCOUNT,
      amount: 50000,
      now: NOW,
      config: CONFIG,
    }),
    null,
  );
});

test('rejectionMessage: menghasilkan teks bahasa Indonesia dengan format Rupiah dan WIB', () => {
  assert.equal(rejectionMessage(null), null);
  assert.equal(
    rejectionMessage({ reason: 'NO_BANK_ACCOUNT' }),
    'Tambahkan rekening bank terlebih dahulu.',
  );

  const cooldownMsg = rejectionMessage({
    reason: 'BANK_ACCOUNT_COOLDOWN',
    usable_from: new Date('2026-12-10T07:30:00.000Z'), // 14.30 WIB
  });
  assert.match(cooldownMsg, /^Rekening baru bisa dipakai mulai .+ 14\.30 WIB\.$/);
  assert.ok(cooldownMsg.includes('10 Desember 2026'));

  const negMsg = rejectionMessage({ reason: 'NEGATIVE_BALANCE', amount: 50000 });
  assert.match(negMsg, /^Ada potongan Rp\s?50\.000 dari pendapatan berikutnya\.$/);

  const minMsg = rejectionMessage({ reason: 'BELOW_MINIMUM', minimum: 50000 });
  assert.match(minMsg, /^Minimal pencairan Rp\s?50\.000\.$/);

  assert.equal(
    rejectionMessage({ reason: 'EXCEEDS_AVAILABLE', available: 100000 }),
    'Jumlah melebihi pendapatan yang siap dicairkan.',
  );
});

test('nextScheduledPayoutAt: menghitung Senin 08.00 WIB berikutnya yang lebih besar dari now', () => {
  // Minggu 1 Nov 2026 20.00 WIB (13.00 UTC) → Senin 2 Nov 2026 08.00 WIB (01.00 UTC).
  assert.equal(
    nextScheduledPayoutAt(new Date('2026-11-01T13:00:00.000Z')).toISOString(),
    '2026-11-02T01:00:00.000Z',
  );

  // Senin 2 Nov 2026 07.59 WIB (00.59 UTC) → hari itu 08.00 WIB (01.00 UTC).
  assert.equal(
    nextScheduledPayoutAt(new Date('2026-11-02T00:59:00.000Z')).toISOString(),
    '2026-11-02T01:00:00.000Z',
  );

  // Senin 2 Nov 2026 08.00 WIB tepat (01.00 UTC) → Senin berikutnya 9 Nov 2026 08.00 WIB.
  assert.equal(
    nextScheduledPayoutAt(new Date('2026-11-02T01:00:00.000Z')).toISOString(),
    '2026-11-09T01:00:00.000Z',
  );

  // Selasa 3 Nov 2026 10.00 WIB → Senin 9 Nov 2026 08.00 WIB.
  assert.equal(
    nextScheduledPayoutAt(new Date('2026-11-03T03:00:00.000Z')).toISOString(),
    '2026-11-09T01:00:00.000Z',
  );
});

test('isScheduledPayoutWindow dan scheduledPayoutKey memakai waktu WIB', () => {
  // Senin 2 Nov 2026 07.59 WIB → belum masuk jendela.
  assert.equal(isScheduledPayoutWindow(new Date('2026-11-02T00:59:00.000Z')), false);
  // Senin 2 Nov 2026 08.00 WIB → masuk jendela.
  assert.equal(isScheduledPayoutWindow(new Date('2026-11-02T01:00:00.000Z')), true);
  // Senin 2 Nov 2026 23.30 WIB (16.30 UTC) → masih Senin WIB.
  assert.equal(isScheduledPayoutWindow(new Date('2026-11-02T16:30:00.000Z')), true);
  // Selasa 3 Nov 2026 00.00 WIB (Senin 17.00 UTC) → bukan Senin WIB.
  assert.equal(isScheduledPayoutWindow(new Date('2026-11-02T17:00:00.000Z')), false);

  // Minggu 1 Nov 2026 20.00 UTC = Senin 2 Nov 2026 03.00 WIB → tanggal WIB 2026-11-02.
  assert.equal(scheduledPayoutKey(new Date('2026-11-01T20:00:00.000Z')), 'scheduled-2026-11-02');
  assert.equal(scheduledPayoutKey(new Date('2026-11-02T01:00:00.000Z')), 'scheduled-2026-11-02');
});

test('maskAccount dan daftar BANKS sesuai spesifikasi', () => {
  assert.equal(maskAccount('1234'), '****1234');
  assert.equal(BANKS.BCA, 'BCA');
  assert.equal(BANKS.MANDIRI, 'Bank Mandiri');
  assert.equal(BANKS.BSI, 'Bank Syariah Indonesia');
  assert.equal(BANKS.BJB, 'Bank BJB');
  assert.equal(Object.keys(BANKS).length, 8);
});

test('utilitas umum hmacFor/encryptFor/decryptFor konsisten dengan fungsi NIK', () => {
  const nik = '3275010203040001';
  assert.equal(hashNik(nik), hmacFor('djc:nik:hmac-sha256:v1', nik));
  const encrypted = encryptNik(nik);
  assert.equal(decryptNik(encrypted), nik);
  assert.equal(decryptFor('djc:nik:aes-256-gcm:v1', encrypted), nik);

  const bankEnc = encryptFor('djc:bank-account:aes-256-gcm:v1', '1234567890');
  assert.equal(decryptFor('djc:bank-account:aes-256-gcm:v1', bankEnc), '1234567890');
  assert.throws(
    () => decryptFor('djc:bank-account:aes-256-gcm:v1', 'invalid'),
    /Format enkripsi tidak dikenali\./,
  );
  assert.throws(() => decryptNik('invalid'), /Format enkripsi NIK tidak dikenali\./);
});
