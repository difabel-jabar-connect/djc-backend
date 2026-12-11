const express = require('express');
const env = require('../config/env');
const createHealthRouter = require('./health');
const { createPaymentsWebhookRouter } = require('./paymentsWebhook');
const createAuthRouter = require('./auth');
const { createAccountRouter } = require('./account');
const { createProvidersRouter, createProviderSelfRouter } = require('./providers');
const { createProviderEarningsRouter } = require('./providerEarnings');
const { createProviderMediaRouter } = require('./providerMedia');
const { createProviderServicesRouter } = require('./providerServices');
const { createCategoriesRouter, createAdminCategoriesRouter } = require('./categories');
const { createServicesRouter } = require('./services');
const { createBookingsRouter } = require('./bookings');
const { createAdminRouter } = require('./admin');
const { createDevSimulationRouter } = require('./devSimulation');
const { createBookingMessagesRouter, createChatRouter } = require('./chat');
const { createDisputeRefund } = require('../services/disputeRefund');

function createApiRouter(deps) {
  const router = express.Router();
  const disputeRefund = deps.disputeRefund ?? createDisputeRefund(deps);

  router.use('/payments', createPaymentsWebhookRouter(deps));
  router.use('/health', createHealthRouter(deps));
  router.use('/auth', createAuthRouter(deps));
  router.use('/me', createAccountRouter(deps));
  router.use('/categories', createCategoriesRouter(deps));
  router.use('/admin/categories', createAdminCategoriesRouter(deps));
  router.use('/services', createServicesRouter(deps));
  router.use('/providers', createProvidersRouter(deps));
  router.use('/provider/services', createProviderServicesRouter(deps));
  router.use('/provider', createProviderEarningsRouter(deps));
  router.use('/provider', createProviderSelfRouter(deps));
  router.use('/provider', createProviderMediaRouter(deps));
  // Chat dipasang sebelum router booking. Cek akun aktif untuk kirim/tandai dibaca ada di
  // src/services/chat.js, supaya REST dan Socket.io memakai aturan yang sama.
  router.use('/bookings/:id/messages', createBookingMessagesRouter(deps));
  router.use('/chat', createChatRouter(deps));
  router.use('/bookings', createBookingsRouter(deps));
  router.use('/admin', createAdminRouter({ ...deps, disputeRefund }));
  if (env.devSimulation && !env.isProduction) {
    router.use('/dev/sim', createDevSimulationRouter({ ...deps, disputeRefund }));
  }

  return router;
}

module.exports = createApiRouter;
