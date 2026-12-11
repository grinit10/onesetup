/** All amounts are integer cents. */
export const total = (cart) => cart.items.reduce((sum, item) => sum + item.price * item.quantity, 0);
