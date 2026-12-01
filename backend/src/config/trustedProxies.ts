/**
 * Hops whose X-Forwarded-For entry Express believes: our own nginx on the same host or Docker network, and Cloudflare's edge
 * (the ranges Cloudflare publishes at https://www.cloudflare.com/ips/). With only nginx trusted, `req.ip` was the Cloudflare edge
 * address of every request, so Security showed 104.x and 172.71.x addresses and all users of one edge shared one rate-limit budget.
 * Walking the header from the right past these hops lands on the address Cloudflare saw, and an entry a caller invents on the left
 * is never reached.
 *
 * Cloudflare ranges copied from https://www.cloudflare.com/ips/ on 2026-12-01; re-check each quarter.
 */
export const CLOUDFLARE_RANGES = [
  '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18', '190.93.240.0/20',
  '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13',
  '131.0.72.0/22',
  '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32',
];

export const TRUSTED_PROXIES = ['loopback', 'linklocal', 'uniquelocal', ...CLOUDFLARE_RANGES];
