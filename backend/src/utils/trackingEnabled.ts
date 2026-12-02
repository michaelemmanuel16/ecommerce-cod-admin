/**
 * Ad tracking (the Facebook pixel in the browser and CAPI from the server) runs only on the real app.
 * Staging builds with NODE_ENV=production, so it sets APP_ENV=staging in docker-compose.staging.yml to turn tracking off.
 * Local development (NODE_ENV=development) is off too. Production sets neither, so nothing changes there.
 * Read at call time, so a test can switch it.
 * NODE_ENV=test counts as on, so CAPI tests run the real send path; every such test must mock fetch.
 */
export function trackingEnabled(): boolean {
  return process.env.APP_ENV !== 'staging' && process.env.NODE_ENV !== 'development';
}
