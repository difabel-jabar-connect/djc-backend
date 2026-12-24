const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const helmet = require('helmet');
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const { COOKIE_NAME, verifyToken } = require('./utils/token');
const env = require('./config/env');
const db = require('./config/db');
const redisClient = require('./config/redis');
const userRepository = require('./repositories/userRepository');
const addressRepository = require('./repositories/addressRepository');
const providerRepository = require('./repositories/providerRepository');
const categoryRepository = require('./repositories/categoryRepository');
const serviceRepository = require('./repositories/serviceRepository');
const bookingRepository = require('./repositories/bookingRepository');
const paymentRepository = require('./repositories/paymentRepository');
const ledgerRepository = require('./repositories/ledgerRepository');
const earningsRepository = require('./repositories/earningsRepository');
const payoutRepository = require('./repositories/payoutRepository');
const bankAccountRepository = require('./repositories/bankAccountRepository');
const reviewRepository = require('./repositories/reviewRepository');
const adminRepository = require('./repositories/adminRepository');
const chatRepository = require('./repositories/chatRepository');
const defaultMailer = require('./services/mailer');
const { createCloudinary } = require('./services/cloudinary');
const { createCache } = require('./services/cache');
const { createGoogleOAuth } = require('./services/googleOAuth');
const { createChatHub } = require('./services/chat');
const { createClock } = require('./services/clock');
const { createJobs } = require('./services/jobs');
const { createPayoutService } = require('./services/payouts');
const { createBankAccountService } = require('./services/bankAccounts');
const { createRateLimitStore } = require('./services/rateLimitStore');
const { createTokenBlacklist } = require('./services/tokenBlacklist');
const { createGateway } = require('./payments/gateway');
const { paymentConfigError, isMockPageEnabled } = require('./config/paymentMode');
const { createMockGatewayPageRouter } = require('./routes/mockGatewayPage');
const { ApiError } = require('./utils/response');
const createApiRouter = require('./routes');
const notFound = require('./middlewares/notFound');
const errorHandler = require('./middlewares/errorHandler');

const PUBLIC_CACHEABLE_GET = /^\/api\/v1\/(health|categories)\/?$/;

// deps dapat diganti saat testing, mis. createApp({ pingDb: async () => {} }).
function createApp({
  pingDb = db.ping,
  users = userRepository,
  addresses = addressRepository,
  providers = providerRepository,
  categories = categoryRepository,
  services = serviceRepository,
  bookings = bookingRepository,
  payments = paymentRepository,
  ledger = ledgerRepository,
  reviews = reviewRepository,
  admin = adminRepository,
  chat = chatRepository,
  gateway = createGateway(),
  // Penghubung ke Socket.io; server.js memasang io ke hub yang sama (src/realtime/chatSocket.js).
  chatHub = createChatHub(),
  mailer = defaultMailer,
  cloudinary = createCloudinary(),
  googleOAuth = createGoogleOAuth(),
  // Tes memakai null (tanpa Redis) supaya hitungan rate limit tidak terbawa antar-tes.
  redis = env.isTest ? null : redisClient.getClient(),
  pingRedis = redis ? () => redis.ping() : null,
  cache = createCache({ redis }),
  tokenBlacklist = createTokenBlacklist({ redis }),
  clock = createClock(),
  now = clock.now,
  earnings = earningsRepository,
  payouts = payoutRepository,
  bankAccounts = bankAccountRepository,
  payoutService = createPayoutService({ payouts, earnings, bankAccounts, gateway, now }),
  jobs = createJobs({ bookings, payouts, payoutService, gateway, now }),
  bankAccountService = createBankAccountService({ bankAccounts, users, mailer, now }),
  loginLimit,
  registerLimit,
  resetLimit,
  apiLimit = env.isTest ? 0 : 300,
} = {}) {
  const paymentError = paymentConfigError(env);
  if (paymentError) throw new Error(paymentError);

  const app = express();

  app.locals.tokenBlacklist = tokenBlacklist;
  app.locals.jobs = jobs;
  app.locals.clock = clock;
  app.disable('x-powered-by');
  // Di production API berada di belakang proxy (TRUST_PROXY hop); dibutuhkan agar IP klien (rate limit) benar.
  app.set('trust proxy', env.isProduction ? env.trustProxy : false);
  // Header keamanan eksplisit (OWASP A05): cegah clickjacking, kebocoran Referer, & CORP lintas-situs.
  app.use(
    helmet({
      referrerPolicy: { policy: 'no-referrer' },
      crossOriginResourcePolicy: { policy: 'same-site' },
      frameguard: { action: 'deny' },
    }),
  );
  app.use(
    cors({
      origin: env.corsOrigins,
      credentials: true,
    }),
  );
  // Endpoint upload gambar memakai parser JSON sendiri dengan batas lebih besar
  // (src/routes/imageUpload.js); endpoint lain tetap dibatasi 1 MB.
  const jsonBody = express.json({ limit: '1mb' });
  const uploadPaths =
    /^\/api\/v1\/(provider\/(photo|cover|portfolio|services\/[^/]+\/image)|me\/photo|payments\/webhook)\/?$/;
  app.use((req, res, next) => (uploadPaths.test(req.path) ? next() : jsonBody(req, res, next)));
  app.use(cookieParser());

  if (isMockPageEnabled(env)) {
    app.use('/mock-gateway', createMockGatewayPageRouter({ gateway }));
  }

  // OWASP A02: cegah caching browser/proxy untuk respons API sensitif/terautentikasi.
  app.use('/api/v1', (req, res, next) => {
    if (!(req.method === 'GET' && PUBLIC_CACHEABLE_GET.test(req.originalUrl.split('?')[0]))) {
      res.set('Cache-Control', 'no-store, private');
      res.set('Pragma', 'no-cache');
    }
    next();
  });

  // OWASP A04: batas permintaan API global per 15 menit. Pengguna yang login dihitung per akun
  // (W11: banyak pengguna bisa berbagi satu IP kampus/kantor, dan halaman menunggu pembayaran
  // melakukan polling); tamu dihitung per IP.
  const sessionUserId = (req) => {
    const header = req.get('authorization');
    const token = header?.startsWith('Bearer ')
      ? header.slice(7).trim()
      : req.cookies?.[COOKIE_NAME];
    return token ? (verifyToken(token)?.sub ?? null) : null;
  };
  if (apiLimit > 0) {
    app.use(
      '/api/v1',
      rateLimit({
        windowMs: 15 * 60 * 1000,
        limit: (req) => (sessionUserId(req) ? apiLimit * 2 : apiLimit),
        keyGenerator: (req) => {
          const userId = sessionUserId(req);
          return userId ? `user:${userId}` : `ip:${ipKeyGenerator(req.ip)}`;
        },
        store: createRateLimitStore({ redis, prefix: `${env.redis.prefix}rl:api:` }),
        standardHeaders: 'draft-8',
        legacyHeaders: false,
        handler: (req, res, next) =>
          next(
            new ApiError(
              429,
              'TOO_MANY_REQUESTS',
              'Terlalu banyak permintaan. Silakan coba lagi beberapa saat lagi.',
            ),
          ),
      }),
    );
  }

  app.use(
    '/api/v1',
    createApiRouter({
      pingDb,
      users,
      addresses,
      providers,
      categories,
      services,
      bookings,
      payments,
      ledger,
      earnings,
      payouts,
      bankAccounts,
      payoutService,
      jobs,
      bankAccountService,
      reviews,
      admin,
      chat,
      gateway,
      chatHub,
      mailer,
      cloudinary,
      googleOAuth,
      redis,
      pingRedis,
      cache,
      tokenBlacklist,
      clock,
      now,
      loginLimit,
      registerLimit,
      resetLimit,
    }),
  );

  app.use(notFound);
  app.use(errorHandler);

  return app;
}

module.exports = createApp;
