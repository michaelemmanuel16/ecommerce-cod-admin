/** The wa.me link of a phone number ("+254 712 345 678" gives https://wa.me/254712345678; stored phones are E.164, so any country works). Null when there are no digits. */
export const whatsappUrl = (number?: string | null): string | null => {
  const digits = (number || '').replace(/\D/g, '');
  return digits ? `https://wa.me/${digits}` : null;
};
