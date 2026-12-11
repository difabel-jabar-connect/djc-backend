const env = require('./config/env');
const db = require('./config/db');
const redis = require('./config/redis');
const createApp = require('./app');
const chatRepository = require('./repositories/chatRepository');
const userRepository = require('./repositories/userRepository');
const { createChatHub } = require('./services/chat');
const { createClock } = require('./services/clock');
const { createTokenBlacklist } = require('./services/tokenBlacklist');
const { attachChatSocket } = require('./realtime/chatSocket');

async function main() {
  const clock = createClock();
  await clock.load();
  const offsetMs = clock.offsetMs();
  if (offsetMs !== 0) {
    const offsetHours = Number((offsetMs / 3600000).toFixed(2));
    console.info(`[clock] offset jam aplikasi: ${offsetHours} jam`);
  }

  // Hub & denylist JWT yang sama dipakai REST dan Socket.io.
  const chatHub = createChatHub();
  const tokenBlacklist = createTokenBlacklist({ redis: redis.getClient() });
  const app = createApp({ chatHub, tokenBlacklist, clock });

  const server = app.listen(env.port, () => {
    console.log(`API berjalan di http://localhost:${env.port}/api/v1 (${env.nodeEnv})`);
  });

  // Chat real-time per booking (BE-10), di port yang sama dengan API (path /socket.io).
  const io = attachChatSocket(server, {
    chatHub,
    chat: chatRepository,
    users: userRepository,
    tokenBlacklist,
  });

  // Job otomatis alur pembayaran (kedaluwarsa, konfirmasi otomatis, pencairan terjadwal/macet).
  if (env.payments.jobsIntervalSeconds > 0) {
    app.locals.jobs.start(env.payments.jobsIntervalSeconds * 1000);
  }

  async function shutdown(signal) {
    console.log(`${signal} diterima, menutup server...`);
    app.locals.jobs.stop();
    // io.close() juga menutup server HTTP-nya.
    io.close(async () => {
      await Promise.all([db.closePool(), redis.close()]);
      process.exit(0);
    });
  }

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((error) => {
  console.error(`[server] gagal memulai server: ${error.message}`);
  process.exit(1);
});
