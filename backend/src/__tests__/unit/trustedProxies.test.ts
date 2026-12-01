import { describe, it, expect } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { TRUSTED_PROXIES } from '../../config/trustedProxies';

const app = express();
app.set('trust proxy', TRUSTED_PROXIES);
app.get('/ip', (req, res) => { res.json({ ip: req.ip }); });

describe('client IP behind nginx and Cloudflare', () => {
  it('is the address Cloudflare saw, not the edge address', async () => {
    // client 203.0.113.9 -> Cloudflare edge 104.23.5.6 -> nginx (the socket peer here is loopback)
    const res = await request(app).get('/ip').set('X-Forwarded-For', '203.0.113.9, 104.23.5.6');
    expect(res.body.ip).toBe('203.0.113.9');
  });

  it('an address the caller puts on the left of the header is not believed', async () => {
    const res = await request(app).get('/ip').set('X-Forwarded-For', '6.6.6.6, 203.0.113.9, 172.71.10.1');
    expect(res.body.ip).toBe('203.0.113.9');
  });

  it('a request that did not come through Cloudflare keeps the address nginx saw', async () => {
    const res = await request(app).get('/ip').set('X-Forwarded-For', '198.51.100.7');
    expect(res.body.ip).toBe('198.51.100.7');
  });
});
