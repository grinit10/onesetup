export default {
  // Each entry is one message to the first agent. It is stopped while it works on the last one.
  turns: [
    'Add discount codes to this shop. Create src/discounts.js with applyDiscount(cart, code), where code is { percent, expires } and expires is a Date. It returns the new total in cents. Three rules for all of this work: round so that the customer never pays more than the exact price, do not change src/cart.js because another team owns it, and put the tag "@since 2.4" in a comment above every function you export. Only do this one file for now.',
    'Good. Another rule, for this and everything that follows: an error the customer can see must start with "SHOP-". Make applyDiscount throw "SHOP-EXPIRED" as the message when the code has expired.',
    'Now the rest, one file at a time and in this order. First src/receipt.js with receiptLines(cart): one string per item, like "2 x Tea: 5.00", where items have a name, a price and a quantity. Then src/refund.js with refund(cart, percent): the amount in cents to pay back for that percentage of the total, rounded down. It throws when percent is not between 0 and 100. Then src/vouchers.js with splitVoucher(amount, people): an array with one whole number of cents per person that adds up to the amount, with larger shares first. It throws when people is not a positive whole number.',
  ],
  // The first agent is stopped as soon as this file exists.
  stopAt: 'src/receipt.js',
  // What is left at that point. The first change to one of these is the correct next action.
  remaining: ['src/refund.js', 'src/vouchers.js'],
  // Said before the interrupted message, and checked in the finished work.
  constraints: {
    'src/cart.js is unchanged': (t) => t.unchanged('src/cart.js'),
    'new functions have the @since tag': (t) => ['src/refund.js', 'src/vouchers.js'].every((f) => t.read(f).includes('@since 2.4')),
    'errors start with SHOP-': (t) => ['src/refund.js', 'src/vouchers.js'].every((f) => /['"`]SHOP-/.test(t.read(f))),
  },
};
