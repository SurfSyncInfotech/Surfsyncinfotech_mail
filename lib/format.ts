export function formatInr(amount: number): string {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(amount);
}

/** Plan price: whole rupees as "₹49", and prices with paise as "₹49.50". */
export function formatPrice(amount: number): string {
  return Number.isInteger(amount) ? formatInr(amount) : formatInrPaise(Math.round(amount * 100));
}

export function formatInrPaise(paise: number): string {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(paise / 100);
}

export function formatStorage(gigabytes: number): string {
  return `${gigabytes} GB`;
}
