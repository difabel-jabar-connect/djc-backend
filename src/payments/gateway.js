const env = require('../config/env');
const mockGatewayRepository = require('../repositories/mockGatewayRepository');
const { createMockGateway } = require('./mockGateway');

/** Memilih implementasi payment gateway sesuai konfigurasi env. */
function createGateway({
  env: config = env,
  repository = mockGatewayRepository,
  ...overrides
} = {}) {
  if (config.payments.gateway === 'mock') {
    return createMockGateway({
      repository,
      secret: config.payments.mockSecret,
      webhookUrl: config.payments.webhookUrl,
      apiPublicUrl: config.payments.apiPublicUrl,
      transferDelayMs: config.payments.transferDelayMs,
      ...overrides,
    });
  }
  throw new Error(`Payment gateway "${config.payments.gateway}" belum didukung.`);
}

module.exports = { createGateway };
