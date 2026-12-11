const db = require('../config/db');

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

async function insertInvoice({ id, reference, amount, expiresAt, returnUrl }) {
  await db.getPool().query(
    `INSERT INTO mock_gateway_invoices (id, reference, amount, status, expires_at, return_url)
     VALUES (?, ?, ?, 'open', ?, ?)`,
    [id, reference, amount, expiresAt, returnUrl],
  );
}

async function findInvoice(id) {
  const [rows] = await db.getPool().query(
    `SELECT id, reference, amount, status, expires_at, return_url, created_at, updated_at
     FROM mock_gateway_invoices WHERE id = ? LIMIT 1`,
    [id],
  );
  return rows[0] ?? null;
}

async function updateInvoiceStatus(id, { from, to }) {
  const [result] = await db
    .getPool()
    .query('UPDATE mock_gateway_invoices SET status = ? WHERE id = ? AND status = ?', [
      to,
      id,
      from,
    ]);
  return result.affectedRows === 1;
}

async function insertTransfer({ id, reference, amount, bankCode, accountLast4 }) {
  await db.getPool().query(
    `INSERT INTO mock_gateway_transfers
       (id, reference, amount, bank_code, account_last4, status)
     VALUES (?, ?, ?, ?, ?, 'processing')`,
    [id, reference, amount, bankCode, accountLast4],
  );
}

async function findTransfer(id) {
  const [rows] = await db.getPool().query(
    `SELECT id, reference, amount, bank_code, account_last4, status, force_outcome,
            created_at, updated_at
     FROM mock_gateway_transfers WHERE id = ? LIMIT 1`,
    [id],
  );
  return rows[0] ?? null;
}

async function updateTransferStatus(id, { from, to }) {
  const [result] = await db
    .getPool()
    .query('UPDATE mock_gateway_transfers SET status = ? WHERE id = ? AND status = ?', [
      to,
      id,
      from,
    ]);
  return result.affectedRows === 1;
}

async function setTransferForce(id, outcome) {
  await db
    .getPool()
    .query('UPDATE mock_gateway_transfers SET force_outcome = ? WHERE id = ?', [outcome, id]);
}

async function getNextTransferOutcome() {
  const [rows] = await db
    .getPool()
    .query('SELECT next_transfer_outcome FROM mock_gateway_settings WHERE id = 1 LIMIT 1');
  return rows[0]?.next_transfer_outcome ?? null;
}

async function setNextTransferOutcome(outcome) {
  await db
    .getPool()
    .query('UPDATE mock_gateway_settings SET next_transfer_outcome = ? WHERE id = 1', [outcome]);
}

/** Membaca lalu mengosongkan next_transfer_outcome secara atomik. */
async function consumeNextTransferOutcome() {
  return inTransaction(async (connection) => {
    const [rows] = await connection.query(
      'SELECT next_transfer_outcome FROM mock_gateway_settings WHERE id = 1 FOR UPDATE',
    );
    const current = rows[0]?.next_transfer_outcome ?? null;
    if (current !== null) {
      await connection.query(
        'UPDATE mock_gateway_settings SET next_transfer_outcome = NULL WHERE id = 1',
      );
    }
    return current;
  });
}

module.exports = {
  insertInvoice,
  findInvoice,
  updateInvoiceStatus,
  insertTransfer,
  findTransfer,
  updateTransferStatus,
  setTransferForce,
  getNextTransferOutcome,
  setNextTransferOutcome,
  consumeNextTransferOutcome,
};
