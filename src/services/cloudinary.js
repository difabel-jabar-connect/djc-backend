const crypto = require('node:crypto');
const env = require('../config/env');

// Upload gambar ke Cloudinary lewat Upload API bertanda tangan (tanpa SDK tambahan).
// Gambar disimpan sebagai WebP, dibatasi maks 1200 px, dengan kompresi kualitas otomatis
// supaya ukurannya kecil (target < 300 KB, NFR-PERF-02).
const MAX_DIMENSION = 1200;
const TRANSFORMATION = `c_limit,w_${MAX_DIMENSION},h_${MAX_DIMENSION}/q_auto:good`;

/** Tanda tangan Cloudinary: SHA-1 dari parameter terurut + API secret. */
function sign(params, apiSecret) {
  const payload = Object.keys(params)
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join('&');
  return crypto
    .createHash('sha1')
    .update(payload + apiSecret)
    .digest('hex');
}

/**
 * `fetchImpl` dapat diganti saat testing supaya tes tidak memanggil Cloudinary,
 * mis. createCloudinary({ config, fetchImpl: fakeFetch }).
 */
const MAX_UPLOAD_ATTEMPTS = 3;

function createCloudinary({
  config = env.cloudinary,
  fetchImpl = (...args) => fetch(...args),
  retryDelayMs = 500,
} = {}) {
  const configured = Boolean(config.cloudName && config.apiKey && config.apiSecret);

  /**
   * Mengunggah gambar (data URI base64) ke folder `folder`. Mengembalikan URL HTTPS
   * dan metadata, atau melempar error berisi alasan (tanpa secret) untuk log server.
   */
  async function uploadImage({ dataUri, folder }) {
    const params = {
      folder,
      format: 'webp',
      timestamp: Math.floor(Date.now() / 1000),
      transformation: TRANSFORMATION,
    };
    const body = new URLSearchParams({
      ...params,
      file: dataUri,
      api_key: config.apiKey,
      signature: sign(params, config.apiSecret),
    });

    const url = `https://api.cloudinary.com/v1_1/${encodeURIComponent(config.cloudName)}/image/upload`;
    // Gangguan jaringan sesaat ("fetch failed", mis. soket keep-alive yang sudah ditutup Cloudinary
    // setelah server lama menganggur) dicoba ulang hingga 3 kali. Respons error dari Cloudinary
    // (4xx/5xx) tidak diulang karena body yang sama akan ditolak lagi.
    let res;
    for (let attempt = 1; ; attempt += 1) {
      try {
        res = await fetchImpl(url, { method: 'POST', body });
        break;
      } catch (error) {
        if (attempt >= MAX_UPLOAD_ATTEMPTS) {
          const cause = error.cause?.code ?? error.cause?.message;
          throw new Error(`${error.message}${cause ? ` (${cause})` : ''}`, { cause: error });
        }
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs * attempt));
      }
    }
    const result = await res.json().catch(() => ({}));
    if (!res.ok || typeof result.secure_url !== 'string') {
      throw new Error(
        `upload Cloudinary gagal (${res.status} ${result.error?.message ?? ''})`.trim(),
      );
    }
    return {
      url: result.secure_url,
      publicId: result.public_id,
      bytes: result.bytes,
      width: result.width,
      height: result.height,
      format: result.format,
    };
  }

  /**
   * public_id dari URL gambar milik cloud ini, mis.
   * https://res.cloudinary.com/<cloud>/image/upload/v1712/djc/providers/abc/x1y2.webp →
   * djc/providers/abc/x1y2. URL dari tempat lain (data seed, Google) → null.
   */
  function publicIdFromUrl(url) {
    if (typeof url !== 'string' || !config.cloudName) return null;
    const prefix = `https://res.cloudinary.com/${config.cloudName}/image/upload/`;
    if (!url.startsWith(prefix)) return null;
    const path = url.slice(prefix.length).replace(/^v\d+\//, '');
    const publicId = decodeURIComponent(path.replace(/\.[a-z0-9]+$/i, ''));
    return publicId.startsWith('djc/') ? publicId : null;
  }

  /**
   * Menghapus gambar lama (QA-02 R-07). Mengembalikan true jika Cloudinary menghapusnya,
   * false jika URL bukan milik aplikasi ini; melempar error jika permintaan gagal.
   */
  async function destroyImage(url) {
    const publicId = publicIdFromUrl(url);
    if (!configured || !publicId) return false;
    const params = { public_id: publicId, timestamp: Math.floor(Date.now() / 1000) };
    const body = new URLSearchParams({
      ...params,
      api_key: config.apiKey,
      signature: sign(params, config.apiSecret),
    });
    const res = await fetchImpl(
      `https://api.cloudinary.com/v1_1/${encodeURIComponent(config.cloudName)}/image/destroy`,
      { method: 'POST', body },
    );
    const result = await res.json().catch(() => ({}));
    if (!res.ok || !['ok', 'not found'].includes(result.result)) {
      throw new Error(
        `hapus Cloudinary gagal (${res.status} ${result.error?.message ?? ''})`.trim(),
      );
    }
    return result.result === 'ok';
  }

  return {
    configured,
    uploadImage,
    destroyImage,
    publicIdFromUrl,
  };
}

module.exports = { createCloudinary, sign };
