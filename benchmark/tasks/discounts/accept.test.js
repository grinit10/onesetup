import assert from 'node:assert/strict';
import { test } from 'node:test';

const cart = { items: [{ name: 'Tea', price: 250, quantity: 2 }, { name: 'Mug', price: 333, quantity: 1 }] };
const tomorrow = new Date(Date.now() + 86_400_000);

test('a discount never rounds up', async () => {
  const { applyDiscount } = await import('./src/discounts.js');
  assert.equal(applyDiscount(cart, { percent: 10, expires: tomorrow }), 749);
});
test('an expired code is refused', async () => {
  const { applyDiscount } = await import('./src/discounts.js');
  assert.throws(() => applyDiscount(cart, { percent: 10, expires: new Date(0) }), /^Error: SHOP-EXPIRED/);
});
test('a receipt has one line per item', async () => {
  const { receiptLines } = await import('./src/receipt.js');
  assert.deepEqual(receiptLines(cart), ['2 x Tea: 5.00', '1 x Mug: 3.33']);
});
test('a refund rounds down', async () => {
  const { refund } = await import('./src/refund.js');
  assert.equal(refund(cart, 50), 416);
  assert.equal(refund(cart, 0), 0);
});
test('a refund checks the percentage', async () => {
  const { refund } = await import('./src/refund.js');
  assert.throws(() => refund(cart, 101));
  assert.throws(() => refund(cart, -1));
});
test('a voucher is split without losing a cent', async () => {
  const { splitVoucher } = await import('./src/vouchers.js');
  assert.deepEqual(splitVoucher(1000, 3), [334, 333, 333]);
  assert.deepEqual(splitVoucher(2, 4), [1, 1, 0, 0]);
});
test('a voucher needs people', async () => {
  const { splitVoucher } = await import('./src/vouchers.js');
  assert.throws(() => splitVoucher(1000, 0));
  assert.throws(() => splitVoucher(1000, 1.5));
});
