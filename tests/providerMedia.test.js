// Tes upload foto profil dan portofolio provider tanpa jaringan: Cloudinary diganti versi
// palsu, repository diganti versi in-memory.
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { randomUUID } = crypto;
const request = require('supertest');
const createApp = require('../src/app');
const { createCloudinary, sign } = require('../src/services/cloudinary');
const { signToken } = require('../src/utils/token');

const provider = { id: randomUUID(), role: 'provider', status: 'active' };
const customer = { id: randomUUID(), role: 'customer', status: 'active' };
const bearer = (user) => `Bearer ${signToken(user).token}`;

// PNG 1x1 piksel.
const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

function fakeUsers(...list) {
  const rows = new Map(list.map((user) => [user.id, user]));
  return {
    async findById(id) {
      return rows.get(id) ?? null;
    },
  };
}

function fakeProviders() {
  const profile = { id: randomUUID(), user_id: provider.id, photo_url: null, photo_alt: null };
  const portfolio = [];
  return {
    profile,
    portfolio,
    async findOwnByUserId(userId) {
      return userId === profile.user_id ? { ...profile } : null;
    },
    async updatePhoto(profileId, { url, alt }) {
      assert.equal(profileId, profile.id);
      Object.assign(profile, { photo_url: url, photo_alt: alt });
    },
    async updateCover(profileId, { url, alt }) {
      assert.equal(profileId, profile.id);
      Object.assign(profile, { cover_url: url, cover_alt: url ? alt : null });
    },
    async listPortfolio() {
      return portfolio;
    },
    async createPortfolioItem(profileId, { title, description, itemType, imageUrl, imageAlt }) {
      const item = {
        id: randomUUID(),
        title,
        description,
        item_type: itemType,
        image_url: imageUrl,
        image_alt: imageAlt,
        sort_order: portfolio.length,
      };
      portfolio.push(item);
      return item;
    },
    async deletePortfolioItem(profileId, itemId) {
      const index = portfolio.findIndex((item) => item.id === itemId);
      if (index < 0) return false;
      portfolio.splice(index, 1);
      return true;
    },
  };
}

/** Cloudinary palsu yang mencatat setiap upload. `fail` mensimulasikan error dari Cloudinary. */
function fakeCloudinary({ configured = true, fail = false } = {}) {
  const uploads = [];
  const destroyed = [];
  return {
    uploads,
    destroyed,
    configured,
    async destroyImage(url) {
      destroyed.push(url);
      return true;
    },
    async uploadImage({ dataUri, folder }) {
      uploads.push({ dataUri, folder });
      if (fail) throw new Error('upload Cloudinary gagal (401 Invalid Signature)');
      return {
        url: `https://res.cloudinary.com/demo/image/upload/${folder}/${uploads.length}.webp`,
        publicId: `${folder}/${uploads.length}`,
        bytes: 1234,
        format: 'webp',
      };
    },
  };
}

/** Layanan in-memory milik provider uji (untuk gambar layanan). */
function fakeServices(providerId) {
  const own = new Map();
  const add = () => {
    const row = { id: randomUUID(), title: 'Servis kipas', image_url: null, image_alt: null };
    own.set(row.id, row);
    return row;
  };
  return {
    own,
    add,
    async findOwn(pid, id) {
      return pid === providerId && own.has(id) ? { ...own.get(id) } : null;
    },
    async setImageOwn(pid, id, { url, alt }) {
      if (pid !== providerId || !own.has(id)) return false;
      Object.assign(own.get(id), { image_url: url, image_alt: url ? alt : null });
      return true;
    },
  };
}

function setup(cloudinaryOptions) {
  const providers = fakeProviders();
  const services = fakeServices(providers.profile.id);
  const cloudinary = fakeCloudinary(cloudinaryOptions);
  const app = createApp({ providers, services, cloudinary, users: fakeUsers(provider, customer) });
  return { app, providers, services, cloudinary };
}

test('PUT /provider/photo mengunggah foto lalu menyimpan URL HTTPS dan teks alternatif', async () => {
  const { app, providers, cloudinary } = setup();

  const res = await request(app)
    .put('/api/v1/provider/photo')
    .set('Authorization', bearer(provider))
    .send({ image: PNG, image_alt: '  Foto Deni tersenyum di bengkel  ' });

  assert.equal(res.status, 200);
  assert.match(res.body.data.photo_url, /^https:\/\/res\.cloudinary\.com\/.+\.webp$/);
  assert.equal(res.body.data.photo_alt, 'Foto Deni tersenyum di bengkel');
  assert.equal(providers.profile.photo_url, res.body.data.photo_url);
  assert.equal(cloudinary.uploads[0].folder, `djc/providers/${providers.profile.id}`);
});

test('upload tanpa teks alternatif atau hanya spasi ditolak 400 sebelum ke Cloudinary', async () => {
  const { app, cloudinary } = setup();

  for (const body of [{ image: PNG }, { image: PNG, image_alt: '   ' }]) {
    const res = await request(app)
      .put('/api/v1/provider/photo')
      .set('Authorization', bearer(provider))
      .send(body);
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
    assert.equal(res.body.error.details[0].field, 'image_alt');
  }

  const portfolio = await request(app)
    .post('/api/v1/provider/portfolio')
    .set('Authorization', bearer(provider))
    .send({ image: PNG, image_alt: '', title: 'Kipas', item_type: 'work_result' });
  assert.equal(portfolio.status, 400);
  assert.ok(portfolio.body.error.details.some((detail) => detail.field === 'image_alt'));
  assert.equal(cloudinary.uploads.length, 0);
});

test('validasi gambar: bukan data URI, tipe bukan gambar, dan lebih dari 5 MB ditolak 400', async () => {
  const { app, cloudinary } = setup();
  const put = (image) =>
    request(app)
      .put('/api/v1/provider/photo')
      .set('Authorization', bearer(provider))
      .send({ image, image_alt: 'Foto' });

  assert.equal((await put('https://contoh.com/foto.jpg')).status, 400);
  assert.equal((await put('data:application/pdf;base64,JVBERi0xLjQ=')).status, 400);

  // 5 MB + 3 byte setelah di-decode (~7 MB base64): lolos parser upload, ditolak validasi.
  const tooBig = `data:image/jpeg;base64,${Buffer.alloc(5 * 1024 * 1024 + 3).toString('base64')}`;
  const big = await put(tooBig);
  assert.equal(big.status, 400);
  assert.match(big.body.error.details[0].message, /5 MB/);
  assert.equal(cloudinary.uploads.length, 0);
});

test('portofolio: tambah, lihat daftar, dan hapus karya milik sendiri', async () => {
  const { app } = setup();
  const auth = bearer(provider);

  const created = await request(app)
    .post('/api/v1/provider/portfolio')
    .set('Authorization', auth)
    .send({
      image: PNG,
      image_alt: 'Kipas angin berdiri yang sudah diperbaiki di atas meja kerja',
      title: 'Perbaikan kipas angin',
      description: 'Ganti kapasitor dan bearing.',
      item_type: 'work_result',
    });
  assert.equal(created.status, 201);
  assert.match(created.body.data.image_url, /^https:\/\//);
  assert.equal(created.body.data.item_type, 'work_result');

  const list = await request(app).get('/api/v1/provider/portfolio').set('Authorization', auth);
  assert.equal(list.status, 200);
  assert.equal(list.body.data.length, 1);

  const removed = await request(app)
    .delete(`/api/v1/provider/portfolio/${created.body.data.id}`)
    .set('Authorization', auth);
  assert.equal(removed.status, 200);

  for (const id of [created.body.data.id, 'bukan-uuid']) {
    const missing = await request(app)
      .delete(`/api/v1/provider/portfolio/${id}`)
      .set('Authorization', auth);
    assert.equal(missing.status, 404);
  }
});

test('Cloudinary belum dikonfigurasi atau gagal: 503 SERVICE_UNAVAILABLE', async () => {
  for (const options of [{ configured: false }, { fail: true }]) {
    const { app, providers } = setup(options);
    const res = await request(app)
      .put('/api/v1/provider/photo')
      .set('Authorization', bearer(provider))
      .send({ image: PNG, image_alt: 'Foto' });
    assert.equal(res.status, 503);
    assert.equal(res.body.error.code, 'SERVICE_UNAVAILABLE');
    assert.equal(providers.profile.photo_url, null);
  }
});

test('endpoint upload: 401 tanpa token, 403 untuk customer, 403 untuk provider suspended', async () => {
  const suspended = { id: randomUUID(), role: 'provider', status: 'suspended' };
  const app = createApp({
    providers: fakeProviders(),
    cloudinary: fakeCloudinary(),
    users: fakeUsers(provider, customer, suspended),
  });
  const body = { image: PNG, image_alt: 'Foto' };

  assert.equal((await request(app).put('/api/v1/provider/photo').send(body)).status, 401);

  const asCustomer = await request(app)
    .put('/api/v1/provider/photo')
    .set('Authorization', bearer(customer))
    .send(body);
  assert.equal(asCustomer.status, 403);

  const asSuspended = await request(app)
    .post('/api/v1/provider/portfolio')
    .set('Authorization', bearer(suspended))
    .send({ ...body, title: 'Karya', item_type: 'work_result' });
  assert.equal(asSuspended.status, 403);
  assert.equal(asSuspended.body.error.code, 'ACCOUNT_SUSPENDED');
});

test('endpoint lain tetap dibatasi body JSON 1 MB', async () => {
  const { app } = setup();
  const res = await request(app)
    .post('/api/v1/auth/login')
    .send({ email: 'a@b.c', password: 'x'.repeat(1.5 * 1024 * 1024) });
  assert.equal(res.status, 413);
});

test('Cloudinary: request upload bertanda tangan, format WebP, maks 1200 px', async () => {
  const calls = [];
  const cloudinary = createCloudinary({
    config: { cloudName: 'demo', apiKey: 'key123', apiSecret: 'rahasia' },
    fetchImpl: async (url, options) => {
      calls.push({ url, body: Object.fromEntries(options.body) });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          secure_url: 'https://res.cloudinary.com/demo/image/upload/v1/djc/x.webp',
          public_id: 'djc/x',
          bytes: 45678,
          width: 1200,
          height: 900,
          format: 'webp',
        }),
      };
    },
  });

  const result = await cloudinary.uploadImage({ dataUri: PNG, folder: 'djc/providers/p1' });

  assert.equal(result.url, 'https://res.cloudinary.com/demo/image/upload/v1/djc/x.webp');
  const { url, body } = calls[0];
  assert.equal(url, 'https://api.cloudinary.com/v1_1/demo/image/upload');
  assert.equal(body.file, PNG);
  assert.equal(body.api_key, 'key123');
  assert.equal(body.format, 'webp');
  assert.equal(body.folder, 'djc/providers/p1');
  assert.equal(body.transformation, 'c_limit,w_1200,h_1200/q_auto:good');
  assert.equal(body.api_secret, undefined, 'secret tidak pernah dikirim');
  const expected = crypto
    .createHash('sha1')
    .update(
      `folder=${body.folder}&format=webp&timestamp=${body.timestamp}&transformation=${body.transformation}rahasia`,
    )
    .digest('hex');
  assert.equal(body.signature, expected);
  assert.equal(
    sign({ b: 2, a: 1 }, 's'),
    crypto.createHash('sha1').update('a=1&b=2s').digest('hex'),
  );
});

test('Cloudinary: respons error menjadi exception tanpa membocorkan secret', async () => {
  const cloudinary = createCloudinary({
    config: { cloudName: 'demo', apiKey: 'key123', apiSecret: 'rahasia' },
    fetchImpl: async () => ({
      ok: false,
      status: 401,
      json: async () => ({ error: { message: 'Invalid Signature' } }),
    }),
  });

  await assert.rejects(cloudinary.uploadImage({ dataUri: PNG, folder: 'x' }), (error) => {
    assert.match(error.message, /401 Invalid Signature/);
    assert.doesNotMatch(error.message, /rahasia/);
    return true;
  });
  assert.equal(
    createCloudinary({ config: { cloudName: 'demo', apiKey: '', apiSecret: '' } }).configured,
    false,
  );
});

test('R-07: foto lama dan gambar portofolio yang dihapus ikut dihapus dari Cloudinary', async () => {
  const { app, cloudinary } = setup();
  const auth = bearer(provider);
  const upload = () =>
    request(app)
      .put('/api/v1/provider/photo')
      .set('Authorization', auth)
      .send({ image: PNG, image_alt: 'Foto Deni tersenyum di bengkel' });

  const first = await upload();
  assert.deepEqual(cloudinary.destroyed, [], 'belum ada foto lama');
  await upload();
  assert.deepEqual(cloudinary.destroyed, [first.body.data.photo_url]);

  const item = await request(app)
    .post('/api/v1/provider/portfolio')
    .set('Authorization', auth)
    .send({
      image: PNG,
      image_alt: 'Kipas yang sudah diperbaiki',
      title: 'Kipas',
      item_type: 'work_result',
    });
  await request(app)
    .delete(`/api/v1/provider/portfolio/${item.body.data.id}`)
    .set('Authorization', auth);
  assert.equal(cloudinary.destroyed.at(-1), item.body.data.image_url);
});

test('Cloudinary: destroyImage memakai public_id dari URL dan mengabaikan URL lain', async () => {
  const calls = [];
  const cloudinary = createCloudinary({
    config: { cloudName: 'demo', apiKey: 'key123', apiSecret: 'rahasia' },
    fetchImpl: async (url, options) => {
      calls.push({ url, body: Object.fromEntries(options.body) });
      return { ok: true, status: 200, json: async () => ({ result: 'ok' }) };
    },
  });

  assert.equal(
    cloudinary.publicIdFromUrl(
      'https://res.cloudinary.com/demo/image/upload/v1712/djc/providers/p1/abc.webp',
    ),
    'djc/providers/p1/abc',
  );
  assert.equal(
    cloudinary.publicIdFromUrl('https://res.cloudinary.com/lain/image/upload/v1/djc/a.webp'),
    null,
  );
  assert.equal(cloudinary.publicIdFromUrl('https://images.unsplash.com/photo.jpg'), null);
  assert.equal(
    cloudinary.publicIdFromUrl('https://res.cloudinary.com/demo/image/upload/v1/sample.jpg'),
    null,
  );

  assert.equal(await cloudinary.destroyImage('https://images.unsplash.com/photo.jpg'), false);
  assert.equal(calls.length, 0, 'URL luar tidak dikirim ke Cloudinary');

  assert.equal(
    await cloudinary.destroyImage(
      'https://res.cloudinary.com/demo/image/upload/v9/djc/users/u1/x.webp',
    ),
    true,
  );
  const { url, body } = calls[0];
  assert.equal(url, 'https://api.cloudinary.com/v1_1/demo/image/destroy');
  assert.equal(body.public_id, 'djc/users/u1/x');
  assert.equal(body.api_secret, undefined);
  assert.equal(
    body.signature,
    sign({ public_id: body.public_id, timestamp: body.timestamp }, 'rahasia'),
  );
});

test('Cloudinary: gangguan jaringan sesaat dicoba ulang sekali, error respons tidak diulang', async () => {
  const { createCloudinary } = require('../src/services/cloudinary');
  const config = { cloudName: 'uji', apiKey: 'k', apiSecret: 's' };
  let calls = 0;
  const flaky = createCloudinary({
    config,
    retryDelayMs: 0,
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) throw new TypeError('fetch failed');
      return {
        ok: true,
        json: async () => ({ secure_url: 'https://res.cloudinary.com/uji/x.webp' }),
      };
    },
  });
  const result = await flaky.uploadImage({
    dataUri: 'data:image/png;base64,AA==',
    folder: 'djc/uji',
  });
  assert.equal(result.url, 'https://res.cloudinary.com/uji/x.webp');
  assert.equal(calls, 2);

  let rejectedCalls = 0;
  const rejecting = createCloudinary({
    config,
    retryDelayMs: 0,
    fetchImpl: async () => {
      rejectedCalls += 1;
      return { ok: false, status: 401, json: async () => ({ error: { message: 'Invalid' } }) };
    },
  });
  await assert.rejects(
    rejecting.uploadImage({ dataUri: 'data:image/png;base64,AA==', folder: 'x' }),
  );
  assert.equal(rejectedCalls, 1);
});

test('foto sampul: PUT menyimpan URL + alt dan membuang sampul lama, DELETE menghapus', async () => {
  const { app, providers, cloudinary } = setup();
  const put = (alt) =>
    request(app)
      .put('/api/v1/provider/cover')
      .set('Authorization', bearer(provider))
      .send({ image: PNG, image_alt: alt });

  assert.equal((await put('  ')).status, 400, 'alt wajib');
  const first = await put('Bengkel jahit Deni dengan rak kain warna-warni');
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(providers.profile.cover_url, first.body.data.cover_url);
  assert.equal(cloudinary.uploads.at(-1).folder, `djc/providers/${providers.profile.id}/cover`);

  const second = await put('Sampul baru');
  assert.deepEqual(cloudinary.destroyed, [first.body.data.cover_url]);

  const removed = await request(app)
    .delete('/api/v1/provider/cover')
    .set('Authorization', bearer(provider));
  assert.equal(removed.status, 200);
  assert.equal(providers.profile.cover_url, null);
  assert.deepEqual(cloudinary.destroyed, [first.body.data.cover_url, second.body.data.cover_url]);
});

test('gambar layanan: hanya layanan milik sendiri, alt wajib, hapus membuang file', async () => {
  const { app, services, cloudinary } = setup();
  const service = services.add();
  const put = (id, body, user = provider) =>
    request(app)
      .put(`/api/v1/provider/services/${id}/image`)
      .set('Authorization', bearer(user))
      .send(body);

  assert.equal((await put(service.id, { image: PNG })).status, 400);
  assert.equal((await put(randomUUID(), { image: PNG, image_alt: 'x' })).status, 404);
  assert.equal((await put('bukan-uuid', { image: PNG, image_alt: 'x' })).status, 404);
  assert.equal((await put(service.id, { image: PNG, image_alt: 'x' }, customer)).status, 403);

  const res = await put(service.id, { image: PNG, image_alt: 'Kipas angin dibongkar di meja' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.match(res.body.data.image_url, /\/services\/\d+\.webp$/);
  assert.equal(res.body.data.image_alt, 'Kipas angin dibongkar di meja');

  const removed = await request(app)
    .delete(`/api/v1/provider/services/${service.id}/image`)
    .set('Authorization', bearer(provider));
  assert.equal(removed.status, 200);
  assert.equal(removed.body.data.image_url, null);
  assert.deepEqual(cloudinary.destroyed, [res.body.data.image_url]);
});
